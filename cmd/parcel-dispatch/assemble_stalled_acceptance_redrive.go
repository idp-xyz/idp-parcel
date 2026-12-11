package main

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"time"

	bentoapp "go.idp.xyz/idp-bento-go/application"

	psapplication "go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// stalledAcceptanceRedrivePageSize 是每一拍取多少份到期的停住委托再驱。它不是业务阈值：一份一笔事务、各自跑完整条接受判断链，页小
// 一点，一拍不会因为积了一批停住的委托而拖住信封派发；处理不完的下一拍接着来。
const stalledAcceptanceRedrivePageSize = 20

// stalledAcceptanceAdvancer 是拍子用的接受判断链处理方，与提交消费门是同一只（psapplication.AdvanceAcceptanceChainHandler）。
type stalledAcceptanceAdvancer interface {
	Handle(ctx context.Context, command psapplication.AdvanceAcceptanceChainCommand) (psapplication.AdvanceAcceptanceChainResult, error)
}

// stalledAcceptanceRedriveBeat 在每一拍派发之后，把受理没有跑起来的委托拿同一只链处理方再驱一次（dox/contexts/parcel-shipment.md
// 「受理没有跑起来」）。到期由读口答：运营在待受理复核页请求过重新受理的立即到期，其余静默满 quiet 才到期。
//
// 恢复放在这里而不是信封上，理由与 caseNumberingRedriveBeat 同：派发框架每认领一次就记一次尝试，到 MaxAttempts 落 ABANDONED，
// 没有让信封不耗预算地重投、也没有把 ABANDONED 的信封重新入队的口。内部续办那一停本意是「依赖到位就自愈」，靠信封重投时预算按秒
// 耗尽，自愈就落了空。
//
// 每一份的结局都入账，停在内部续办的那一轮也入账（不像消费门那样回滚）：这里没有信封可重投，回滚只会把这一轮停在哪、为什么连同
// 处理尝试一起丢掉，页面上就永远答不出原因；入账留下的那条处理尝试也正是下一次到期在 quiet 之后的依据。
//
// 一份硬错误（依赖读不动、装配缺件、集合外结局）回滚、记下交给循环记日志，并在本进程里压后 quiet，免得读不动的几份每拍占满页首。
// 运营重按一次（请求时刻变了）不受这道压后约束。
type stalledAcceptanceRedriveBeat struct {
	inner      Beat
	due        ports.StalledAcceptanceRedriveQueue
	chain      stalledAcceptanceAdvancer
	transactor bentoapp.Transactor
	clock      interface{ Now() time.Time }
	quiet      time.Duration

	mu   sync.Mutex
	held map[string]stalledAcceptanceHold
}

type stalledAcceptanceHold struct {
	until   time.Time
	rerunAt time.Time
}

// stalledAcceptanceQuiet 取 psapplication.AcceptanceStallGrace 与本进程认领预算（重试间隔 × 次数）中较长的那个：短于预算，拍子会与
// 仍在重投的信封抢同一份委托。
func stalledAcceptanceQuiet(settings dispatchSettings) time.Duration {
	budget := settings.config.RetryAfter * time.Duration(settings.config.MaxAttempts)
	if budget > psapplication.AcceptanceStallGrace {
		return budget
	}
	return psapplication.AcceptanceStallGrace
}

func (beat *stalledAcceptanceRedriveBeat) DispatchOnce(ctx context.Context) (int, error) {
	published, err := beat.inner.DispatchOnce(ctx)
	return published, errors.Join(err, beat.redriveDue(ctx))
}

func (beat *stalledAcceptanceRedriveBeat) redriveDue(ctx context.Context) error {
	now := beat.clock.Now()
	due, err := beat.due.DueStalledAcceptances(ctx, now.Add(-psapplication.AcceptanceStallGrace), beat.quiet, stalledAcceptanceRedrivePageSize)
	if err != nil {
		return fmt.Errorf("stalled acceptance redrive: %w", err)
	}
	beat.mu.Lock()
	defer beat.mu.Unlock()
	if beat.held == nil {
		beat.held = map[string]stalledAcceptanceHold{}
	}
	var failures []error
	for _, item := range due {
		key := item.Identity.TenantID().String() + "/" + item.ShipmentRequestID.String() + "/" + item.SubmissionVersion.String()
		if hold, held := beat.held[key]; held && now.Before(hold.until) &&
			!(item.RerunRequested && item.RerunRequestedAt.After(hold.rerunAt)) {
			continue
		}
		err := beat.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
			_, handleErr := beat.chain.Handle(txCtx, psapplication.AdvanceAcceptanceChainCommand{
				Identity:          item.Identity,
				ShipmentRequestID: item.ShipmentRequestID,
				SubmissionVersion: item.SubmissionVersion,
				DeclaredParcelIDs: item.DeclaredParcelIDs,
			})
			return handleErr
		})
		// 结局不论是什么都压后一次：正常情况下处理尝试或委托落库已让它在库里静默 quiet 之后才再到期，这一道只防「这一轮什么都没
		// 留下」时每拍再驱同一份。
		beat.held[key] = stalledAcceptanceHold{until: now.Add(beat.quiet), rerunAt: item.RerunRequestedAt}
		if err != nil {
			failures = append(failures, fmt.Errorf("stalled acceptance redrive %s/%s: %w",
				item.Identity.TenantID(), item.ShipmentRequestID, err))
		}
	}
	for key, hold := range beat.held {
		if !now.Before(hold.until) {
			delete(beat.held, key)
		}
	}
	return errors.Join(failures...)
}
