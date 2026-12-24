package main

import (
	"context"
	"fmt"

	bentoapp "go.idp.xyz/idp-bento-go/application"
	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	shipmenthttp "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/http"
	psidentity "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/identity"
	psparty "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/partycommercial"
	pspostgres "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	pssettlement "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/settlementaccounting"
	shipmentapp "go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	psports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	pcpostgres "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
	pcapplication "go.idp.xyz/idp-parcel/internal/partycommercial/application"
	sapostgres "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	saapplication "go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
)

// transactionalDisposition 把授权处置编排包进一笔事务，理由随 transactionalRejection：PS 的写口无事务
// 即拒，事务边界归装配点；处置落库与随附的占用释放同一事务，释放失败交回补偿续办而不回滚处置
// （编排自己分的格）。两个去向都在这一笔里收口，不发续办信封（ADR-0132 决定二）：`拒绝`当场形成
// 决定，`交客户补充`转到`等待受控补充`、之后由既有的「新提交版本已形成」信封续办。
type transactionalDisposition struct {
	transactor bentoapp.Transactor
	inner      *shipmentapp.DisposeShipmentRequestHandler
}

var _ shipmenthttp.AuthorizedDispositionHandler = transactionalDisposition{}

func (disposition transactionalDisposition) Handle(
	ctx context.Context,
	command shipmentapp.DisposeShipmentRequestCommand,
) (shipmentapp.DisposeShipmentRequestResult, error) {
	var result shipmentapp.DisposeShipmentRequestResult
	err := disposition.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		handled, handleErr := disposition.inner.Handle(txCtx, command)
		if handleErr != nil {
			return handleErr
		}
		result = handled
		return nil
	})
	if err != nil {
		return shipmentapp.DisposeShipmentRequestResult{}, err
	}
	return result, nil
}

// buildDispositionOrchestration 装配 `/shipment-requests/authorized-dispositions` 的真编排
// （票 sa-preacceptance-policy-view/04；ADR-0132）。
//
// 机制半边接真：委托仓储、判断读口与决定标识走 PS 真库口，占用释放经 settlementaccounting 适配器接 SA
// 释放编排与真两账本；处置授权经 AuthorizedDispositionAuthorizationAdapter 接 PC 裁定编排与真授权册，请求映射的取法同
// buildManualReviewOrchestration：这个范围一条授权规则都没有时答`授权规则未配置`，有规则而没有
// `AUTHORIZED_DISPOSITION` × psparty.OperationDecisionHolderLevel 的授予时答
// `未获授权`，都不落库。释放照主动拒绝那一路不接作用域源，按施加时随控制结果存下的那一份作用域认领
// （ADR-0282 决定四）。
func buildDispositionOrchestration(db *bentopg.DB) (shipmenthttp.AuthorizedDispositionHandler, error) {
	keys, err := pspostgres.NewCommercialResolutionKeyStore(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: resolution key store: %w", err)
	}
	requests, err := pspostgres.NewShipmentRequests(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: shipment requests: %w", err)
	}
	grants, err := pcpostgres.NewAuthorityGrants(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: authority grants: %w", err)
	}
	asked, err := psparty.NewOperatorAuthorizedDispositionRequestSource(requests, keys, systemClock{})
	if err != nil {
		return nil, fmt.Errorf("parcel-api: authorized disposition request source: %w", err)
	}
	return dispositionOrchestrationWith(db, psparty.NewAuthorizedDispositionAuthorizationAdapter(
		pcapplication.NewAdjudicateCommercialAuthorizationHandler(grants), asked))
}

// dispositionOrchestrationWith 是 buildDispositionOrchestration 的全部实现，处置授权器作入参：只证已授权之后那一段的装配
// 测试从这一格递进合成授权器，不必先把授权册与接单依据登齐。
func dispositionOrchestrationWith(
	db *bentopg.DB,
	authorizer psports.AuthorizedDispositionAuthorizer,
) (shipmenthttp.AuthorizedDispositionHandler, error) {
	requests, err := pspostgres.NewShipmentRequests(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: shipment requests: %w", err)
	}
	judgments, err := pspostgres.NewAcceptanceJudgments(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: acceptance judgments: %w", err)
	}
	freezes, err := sapostgres.NewFreezeLedgers(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: freeze ledgers: %w", err)
	}
	exposures, err := sapostgres.NewCreditExposureLedgers(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: credit exposure ledgers: %w", err)
	}
	scopeLocks, err := sapostgres.NewPreAcceptanceControlScopeLocks(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: pre-acceptance control scope locks: %w", err)
	}
	refusals, err := pspostgres.NewControlReleaseRefusals(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: control release refusals: %w", err)
	}
	identities, err := psidentity.NewAcceptanceDecisions()
	if err != nil {
		return nil, fmt.Errorf("parcel-api: acceptance decision identities: %w", err)
	}
	clock := systemClock{}
	outboxStore, err := outbox.NewStore(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: disposition outbox: %w", err)
	}
	supplement, err := pspostgres.NewOutboxCustomerSupplementHandoff(db, outboxStore, clock)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: customer supplement handoff: %w", err)
	}

	release := pssettlement.NewPreAcceptanceControlAdapter(pssettlement.PreAcceptanceControlAdapterDeps{
		Release: saapplication.NewReleasePreAcceptanceControlHandler(freezes, exposures, scopeLocks, clock),
		// Apply 留空：处置只消费释放半边；Scopes 留空：释放用不到它，见 buildDispositionOrchestration 的注释。
	})

	handler := shipmentapp.NewDisposeShipmentRequestHandler(shipmentapp.DisposeShipmentRequestDeps{
		Requests:   requests,
		Authorizer: authorizer,
		Judgments:  judgments,
		Release:    pspostgres.NewSavepointedControlRelease(db, release),
		Refusals:   refusals,
		ScopeLock:  pssettlement.NewControlScopeLocks(scopeLocks),
		Identities: identities,
		Clock:      clock,
		Supplement: supplement,
	})
	return transactionalDisposition{transactor: db.Transactor(), inner: handler}, nil
}
