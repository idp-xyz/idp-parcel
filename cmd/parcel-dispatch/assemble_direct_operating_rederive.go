package main

import (
	"context"
	"fmt"

	bentoapp "go.idp.xyz/idp-bento-go/application"
	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	"go.idp.xyz/idp-parcel/cmd/internal/directoperating"
	sapostgres "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	saapplication "go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
)

// directOperatingRederiveBeat 每一拍先重算按段记下的请求（段的采用、解除、关段或发生项变了），再把一份还没走完的整户重算请求
// 推进一批（登了换算、分摊规则或分法之后由登记口记下）。认领、这一批的派生与游标在同一笔事务里：一批没做完就回滚，游标停在上一批，下一拍原样再来。它在旁拍里跑——
// 一批要派生几百件，挂在派发那一拍后面，各上下文的事件派发都得陪它等。
type directOperatingRederiveBeat struct {
	advance    *saapplication.AdvanceDirectOperatingRederiveHandler
	transactor bentoapp.Transactor
}

func (beat directOperatingRederiveBeat) DispatchOnce(ctx context.Context) (int, error) {
	var rederived int
	err := beat.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		count, err := beat.advance.AdvanceOnce(txCtx)
		rederived = count
		return err
	})
	if err != nil {
		return 0, fmt.Errorf("parcel-dispatch: direct operating rederive: %w", err)
	}
	return rederived, nil
}

// rederiveDirectOperatingOnBeat 装推进重算请求的那一拍：派生用的是事实到来时同一只编排（cmd/internal/directoperating）。
func rederiveDirectOperatingOnBeat(db *bentopg.DB, outboxStore *outbox.Store, clock systemClock) (directOperatingRederiveBeat, error) {
	derive, err := directoperating.Build(db, outboxStore, clock)
	if err != nil {
		return directOperatingRederiveBeat{}, fmt.Errorf("parcel-dispatch: %w", err)
	}
	requests, err := sapostgres.NewDirectOperatingRederives(db)
	if err != nil {
		return directOperatingRederiveBeat{}, fmt.Errorf("parcel-dispatch: rederive requests: %w", err)
	}
	// 与派生同一只读口：按发生项找包裹时要把集运单元展开成它那一刻装着的包裹，不装展开，单元本身会被当成一票去派生。
	source, err := directoperating.ParcelFacts(db)
	if err != nil {
		return directOperatingRederiveBeat{}, fmt.Errorf("parcel-dispatch: rederive source: %w", err)
	}
	advance, err := saapplication.NewAdvanceDirectOperatingRederiveHandler(requests, source, derive, clock,
		saapplication.DirectOperatingRederiveBatch)
	if err != nil {
		return directOperatingRederiveBeat{}, fmt.Errorf("parcel-dispatch: %w", err)
	}
	segments, err := directoperating.ParcelSegments(db)
	if err != nil {
		return directOperatingRederiveBeat{}, fmt.Errorf("parcel-dispatch: rederive segments: %w", err)
	}
	advance.WithSegments(requests, segments)
	return directOperatingRederiveBeat{advance: advance, transactor: db.Transactor()}, nil
}
