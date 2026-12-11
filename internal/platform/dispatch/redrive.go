package dispatch

import (
	"context"
	"errors"
	"fmt"
	"time"

	"go.idp.xyz/idp-bento-go/application"
	"go.idp.xyz/idp-bento-go/eventing"
)

// ParkedDelivery 是一份到点要重投的停放投递，由 ParkedDeliveries.ClaimDue 认领交出。
type ParkedDelivery struct {
	Envelope        eventing.Envelope
	RedriveAttempts uint32
	HardFailures    uint32
	HorizonFrom     time.Time
	// LeaseUntil 是认领时写下的租约：定稿只落在租约还是它的那一行上。认领之后有人在页面上请求了重新投递，那一行的
	// 时刻已变，这一次的结果不覆盖人的请求。
	LeaseUntil time.Time
}

// RedriveOutcome 是一次重投的结果，各格都是写回后的值。
type RedriveOutcome struct {
	Source     string
	EventID    eventing.EventID
	LeaseUntil time.Time
	At         time.Time
	Delivered  bool
	Code       eventing.FailureCode
	Cause      string
	// NextAttemptAt 非零表示到点再试；零值且没送到表示不再自动重投，改记 ABANDONED 等人。
	NextAttemptAt   time.Time
	RedriveAttempts uint32
	HardFailures    uint32
}

// ParkedDeliveries 是停放表的重投半边。两口都只在调用方的事务里写：Redriver 让认领与定稿各自成一笔，发布在两笔之间，
// 不把一次跨上下文投递包进停放表的锁里。
type ParkedDeliveries interface {
	ClaimDue(ctx context.Context, now, leaseUntil time.Time, limit int) ([]ParkedDelivery, error)
	RecordRedrive(ctx context.Context, outcome RedriveOutcome) error
}

// Redriver 把到点的停放投递经同一个发布通道再送一次。它与派发一拍并排跑在同一个进程里，用同一只发布通道：消费方收到的
// 是同一份信封，inbox 恰一次门认得已经处理过的那几路。
type Redriver struct {
	parked     ParkedDeliveries
	transactor application.Transactor
	publisher  eventing.Publisher
	clock      Clock
	policy     RedrivePolicy
	limit      int
	leaseFor   time.Duration
	observe    DeliveryFailureObserver
}

// NewRedriver 装重投一拍。transactor 与停放表同库（与 WithAbandonmentLedger 的同一个）；limit 与 leaseFor 取派发一拍的同名两格；options 收派发一拍的同一组选项，只取其中的失败观察口
// （WithDeliveryFailureObserver）：重投失败与派发失败走同一个出声口，原始错误里写着消费方停在哪一站。
func NewRedriver(
	parked ParkedDeliveries,
	transactor application.Transactor,
	publisher eventing.Publisher,
	clock Clock,
	policy RedrivePolicy,
	limit int,
	leaseFor time.Duration,
	options ...Option,
) (*Redriver, error) {
	if parked == nil || transactor == nil || publisher == nil || clock == nil {
		return nil, errors.New("dispatch: redriver dependencies are required")
	}
	if err := policy.validate(); err != nil {
		return nil, err
	}
	if limit <= 0 || leaseFor <= 0 {
		return nil, errors.New("dispatch: redriver limit and lease must be positive")
	}
	picked := &Dispatcher{}
	for _, option := range options {
		option(picked)
	}
	return &Redriver{
		parked: parked, transactor: transactor, publisher: publisher, clock: clock, policy: policy, limit: limit, leaseFor: leaseFor,
		observe: picked.observeFailure,
	}, nil
}

// RedriveOnce 认领一批到点的停放投递、逐份发布、逐份写回。交回本拍送到的份数。
func (redriver *Redriver) RedriveOnce(ctx context.Context) (int, error) {
	now := redriver.clock.Now().UTC()
	var due []ParkedDelivery
	err := redriver.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		var claimErr error
		due, claimErr = redriver.parked.ClaimDue(txCtx, now, now.Add(redriver.leaseFor), redriver.limit)
		return claimErr
	})
	if err != nil {
		return 0, fmt.Errorf("dispatch: claim parked deliveries: %w", err)
	}
	delivered := 0
	for _, parked := range due {
		publishErr := redriver.publisher.Publish(ctx, parked.Envelope)
		outcome := redriver.policy.outcome(parked, publishErr, redriver.clock.Now().UTC())
		if err := redriver.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
			return redriver.parked.RecordRedrive(txCtx, outcome)
		}); err != nil {
			// 没写回：租约过期后它会被再认领一次，重复送到由 inbox 恰一次门接住。
			return delivered, fmt.Errorf("dispatch: record redrive: %w", errors.Join(err, publishErr))
		}
		if publishErr == nil {
			delivered++
			continue
		}
		if redriver.observe != nil {
			redriver.observe(eventing.Delivery{Envelope: parked.Envelope, Attempt: parked.RedriveAttempts + parked.HardFailures + 1}, outcome.Code, publishErr)
		}
	}
	return delivered, nil
}

// outcome 定一次重投之后这一份怎么办。
//
// 未决照旧是「等消费方的那个依赖」：按退避再试，直到期限；期限从停放（或人请求重新投递）那一刻起算，过了改等人——不让一份
// 永远等不到依赖的信封无人看见地转下去。硬失败的预算与派发一拍相同：同一份停放连续硬失败到 MaxHardFailures 就等人，
// 不因为它曾经未决就多给几次。
func (policy RedrivePolicy) outcome(parked ParkedDelivery, publishErr error, at time.Time) RedriveOutcome {
	outcome := RedriveOutcome{
		Source:          parked.Envelope.Source,
		EventID:         parked.Envelope.ID,
		LeaseUntil:      parked.LeaseUntil,
		At:              at,
		RedriveAttempts: parked.RedriveAttempts,
		HardFailures:    parked.HardFailures,
	}
	if publishErr == nil {
		outcome.Delivered = true
		return outcome
	}
	outcome.Code = failureCodeFor(publishErr)
	outcome.Cause = publishErr.Error()
	if outcome.Code == failureConsumerUndecided {
		outcome.RedriveAttempts++
		if at.Sub(parked.HorizonFrom) < policy.Horizon {
			outcome.NextAttemptAt = at.Add(policy.backoff(outcome.RedriveAttempts))
		}
		return outcome
	}
	outcome.HardFailures++
	if outcome.HardFailures < policy.MaxHardFailures {
		outcome.NextAttemptAt = at.Add(policy.RetryAfter)
	}
	return outcome
}
