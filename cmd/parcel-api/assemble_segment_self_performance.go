package main

import (
	"context"
	"errors"
	"fmt"

	bentoapp "go.idp.xyz/idp-bento-go/application"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	sapostgres "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	tfhttp "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/http"
	tfpostgres "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/postgres"
	tfapp "go.idp.xyz/idp-parcel/internal/transportfulfillment/application"
)

// errSegmentSelfPerformanceNotRecorded 只在本文件的两只壳里流转：编排答成立以外的格时逼事务回滚，回滚之后交回编排那一份答复。
var errSegmentSelfPerformanceNotRecorded = errors.New("parcel-api: segment self-performance not recorded; transaction rolled back")

// transactionalSegmentSelfPerformanceDeclarer 把一次自营声明包进一笔事务：段锁与声明册的写口无事务即拒。答`声明成立`以外的任一格整笔
// 回滚；成立时同一笔记下按段重算直接成本毛利——这一段从成本不全变成已齐，走过它的签收包裹的毛利要重算。
type transactionalSegmentSelfPerformanceDeclarer struct {
	transactor bentoapp.Transactor
	inner      *tfapp.DeclareSegmentSelfPerformanceHandler
	rederive   segmentRederiveRequester
}

var _ tfhttp.SegmentSelfPerformanceDeclarer = transactionalSegmentSelfPerformanceDeclarer{}

func (declarer transactionalSegmentSelfPerformanceDeclarer) Declare(
	ctx context.Context,
	command tfapp.DeclareSegmentSelfPerformanceCommand,
) (tfapp.SelfPerformanceDeclarationResult, error) {
	var result tfapp.SelfPerformanceDeclarationResult
	err := declarer.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		handled, handleErr := declarer.inner.Declare(txCtx, command)
		if handleErr != nil {
			return handleErr
		}
		result = handled
		if handled.Outcome() != tfapp.SelfPerformanceDeclared {
			return errSegmentSelfPerformanceNotRecorded
		}
		return requestSegmentRederive(txCtx, declarer.rederive, command.TenantID, command.Segment)
	})
	if errors.Is(err, errSegmentSelfPerformanceNotRecorded) {
		return result, nil
	}
	if err != nil {
		return tfapp.SelfPerformanceDeclarationResult{}, err
	}
	return result, nil
}

// transactionalSegmentSelfPerformanceWithdrawer 同上，包一次解除：解除之后那一段又回到成本不全，同样要重算。
type transactionalSegmentSelfPerformanceWithdrawer struct {
	transactor bentoapp.Transactor
	inner      *tfapp.WithdrawSegmentSelfPerformanceHandler
	rederive   segmentRederiveRequester
}

var _ tfhttp.SegmentSelfPerformanceWithdrawer = transactionalSegmentSelfPerformanceWithdrawer{}

func (withdrawer transactionalSegmentSelfPerformanceWithdrawer) Withdraw(
	ctx context.Context,
	command tfapp.WithdrawSegmentSelfPerformanceCommand,
) (tfapp.SelfPerformanceWithdrawalResult, error) {
	var result tfapp.SelfPerformanceWithdrawalResult
	err := withdrawer.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		handled, handleErr := withdrawer.inner.Withdraw(txCtx, command)
		if handleErr != nil {
			return handleErr
		}
		result = handled
		if handled.Outcome() != tfapp.SelfPerformanceWithdrawn {
			return errSegmentSelfPerformanceNotRecorded
		}
		return requestSegmentRederive(txCtx, withdrawer.rederive, command.TenantID, command.Segment)
	})
	if errors.Is(err, errSegmentSelfPerformanceNotRecorded) {
		return result, nil
	}
	if err != nil {
		return tfapp.SelfPerformanceWithdrawalResult{}, err
	}
	return result, nil
}

// buildSegmentSelfPerformance 装配 `/transport-fulfillment-segment-self-performance-declarations` 与 `-withdrawals` 背后的两份编排。
// 缝全接真：自营声明册、采用册（只读当前采用）、段登记册（只读）、发生项登记册（只取段锁）、按段重算请求册与时钟。不发事件：声明与解除
// 没有订阅方，结算经重算请求册得知。
func buildSegmentSelfPerformance(db *bentopg.DB) (transactionalSegmentSelfPerformanceDeclarer, transactionalSegmentSelfPerformanceWithdrawer, error) {
	fail := func(what string, err error) (transactionalSegmentSelfPerformanceDeclarer, transactionalSegmentSelfPerformanceWithdrawer, error) {
		return transactionalSegmentSelfPerformanceDeclarer{}, transactionalSegmentSelfPerformanceWithdrawer{}, fmt.Errorf("parcel-api: %s for segment self-performance: %w", what, err)
	}
	selfPerformances, err := tfpostgres.NewSegmentSelfPerformances(db)
	if err != nil {
		return fail("self-performance register", err)
	}
	adoptions, err := tfpostgres.NewSegmentCommissionAdoptions(db)
	if err != nil {
		return fail("segment commission adoptions", err)
	}
	segments, err := tfpostgres.NewFulfillmentSegments(db)
	if err != nil {
		return fail("fulfillment segments", err)
	}
	occurrences, err := tfpostgres.NewChargeOccurrences(db)
	if err != nil {
		return fail("charge occurrences", err)
	}
	rederive, err := sapostgres.NewDirectOperatingRederives(db)
	if err != nil {
		return fail("direct operating rederives", err)
	}
	declarer := tfapp.NewDeclareSegmentSelfPerformanceHandler(tfapp.DeclareSegmentSelfPerformanceDeps{
		SelfPerformances: selfPerformances,
		Adoptions:        adoptions,
		Segments:         segments,
		SegmentLock:      occurrences,
		Clock:            systemClock{},
	})
	withdrawer := tfapp.NewWithdrawSegmentSelfPerformanceHandler(tfapp.WithdrawSegmentSelfPerformanceDeps{
		SelfPerformances: selfPerformances,
		SegmentLock:      occurrences,
		Clock:            systemClock{},
	})
	return transactionalSegmentSelfPerformanceDeclarer{transactor: db.Transactor(), inner: declarer, rederive: rederive},
		transactionalSegmentSelfPerformanceWithdrawer{transactor: db.Transactor(), inner: withdrawer, rederive: rederive},
		nil
}
