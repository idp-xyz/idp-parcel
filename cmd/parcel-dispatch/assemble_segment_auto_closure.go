package main

import (
	"context"
	"errors"
	"fmt"

	bentoapp "go.idp.xyz/idp-bento-go/application"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	sapostgres "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	tfpostgres "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/postgres"
	tfapp "go.idp.xyz/idp-parcel/internal/transportfulfillment/application"
	tfdomain "go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
)

// segmentAutoClosureBeat 每一拍照各租户登记的自动关段规则关段，交回这一拍关了几段。一段一笔事务，关上的那一笔里同时记下按段重算
// 直接成本毛利——与人工关段那一口同一件事：成本到没到齐要看段关没关。一段关不上记进这一拍的错误，别的段、别的租户照关。
type segmentAutoClosureBeat struct {
	closer     *tfapp.AutoCloseFulfillmentSegmentsHandler
	transactor bentoapp.Transactor
	rederive   *sapostgres.DirectOperatingRederives
	clock      systemClock
}

func (beat segmentAutoClosureBeat) DispatchOnce(ctx context.Context) (int, error) {
	rules, err := beat.closer.Rules(ctx)
	if err != nil {
		return 0, fmt.Errorf("parcel-dispatch: %w", err)
	}
	var failures []error
	count := 0
	for _, rule := range rules {
		segments, err := beat.closer.Due(ctx, rule)
		if err != nil {
			failures = append(failures, fmt.Errorf("parcel-dispatch: %w", err))
			continue
		}
		for _, segment := range segments {
			closed, err := beat.closeOne(ctx, rule, segment)
			if err != nil {
				failures = append(failures, fmt.Errorf("parcel-dispatch: %w", err))
				continue
			}
			if closed {
				count++
			}
		}
	}
	return count, errors.Join(failures...)
}

func (beat segmentAutoClosureBeat) closeOne(
	ctx context.Context,
	rule tfdomain.SegmentAutoClosureRule,
	segment tfdomain.FulfillmentSegmentReference,
) (bool, error) {
	closed := false
	err := beat.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		var err error
		if closed, err = beat.closer.Close(txCtx, rule, segment); err != nil || !closed {
			return err
		}
		tenant, err := sadomain.NewTenantID(rule.TenantID().String())
		if err != nil {
			return fmt.Errorf("segment rederive tenant: %w", err)
		}
		return beat.rederive.RequestSegmentRederive(txCtx, tenant, segment.String(), beat.clock.Now())
	})
	return closed && err == nil, err
}

// closeSegmentsOnBeat 装自动关段那一拍。
func closeSegmentsOnBeat(db *bentopg.DB, clock systemClock) (segmentAutoClosureBeat, error) {
	closures, err := tfpostgres.NewSegmentAutoClosures(db)
	if err != nil {
		return segmentAutoClosureBeat{}, fmt.Errorf("parcel-dispatch: segment auto closures: %w", err)
	}
	segments, err := tfpostgres.NewFulfillmentSegments(db)
	if err != nil {
		return segmentAutoClosureBeat{}, fmt.Errorf("parcel-dispatch: fulfillment segments for auto closure: %w", err)
	}
	rederive, err := sapostgres.NewDirectOperatingRederives(db)
	if err != nil {
		return segmentAutoClosureBeat{}, fmt.Errorf("parcel-dispatch: rederives on auto closure: %w", err)
	}
	return segmentAutoClosureBeat{
		closer: tfapp.NewAutoCloseFulfillmentSegmentsHandler(tfapp.AutoCloseFulfillmentSegmentsDeps{
			Rules: closures, Quiet: closures, Segments: segments, Clock: clock,
		}),
		transactor: db.Transactor(),
		rederive:   rederive,
		clock:      clock,
	}, nil
}
