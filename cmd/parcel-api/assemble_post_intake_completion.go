package main

import (
	"context"
	"fmt"

	bentoapp "go.idp.xyz/idp-bento-go/application"
	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	shipmenthttp "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/http"
	psidentity "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/identity"
	pspartycommercial "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/partycommercial"
	pspostgres "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	shipmentapp "go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	pcpostgres "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
)

// transactionalPostIntakeCompletion 把收尾登记包进一笔事务：终局、登记留痕与终局信封同生共死。编排返回错误即整笔回滚；规则未配置、处置已变等
// 是形成了的答案，事务照常提交（那几格什么都没写）。
type transactionalPostIntakeCompletion struct {
	transactor bentoapp.Transactor
	inner      *shipmentapp.CompletePostIntakeDispositionHandler
}

var _ shipmenthttp.PostIntakeCompletionHandler = transactionalPostIntakeCompletion{}

func (completion transactionalPostIntakeCompletion) Handle(
	ctx context.Context,
	command shipmentapp.CompletePostIntakeDispositionCommand,
) (shipmentapp.CompletePostIntakeDispositionResult, error) {
	var result shipmentapp.CompletePostIntakeDispositionResult
	err := completion.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		var handleErr error
		result, handleErr = completion.inner.Handle(txCtx, command)
		return handleErr
	})
	if err != nil {
		return shipmentapp.CompletePostIntakeDispositionResult{}, err
	}
	return result, nil
}

// buildPostIntakeCompletion 装配 `/post-intake-disposition-completions`。终局采用编排与 parcel-dispatch 从有效交付形成终局的是同一条、
// 同一把取消边界锁、同一张终局采用账；终局规则取接受时采用的规则包声明。
func buildPostIntakeCompletion(db *bentopg.DB) (shipmenthttp.PostIntakeCompletionHandler, error) {
	fail := func(what string, err error) (shipmenthttp.PostIntakeCompletionHandler, error) {
		return nil, fmt.Errorf("parcel-api: post-intake completion: %s: %w", what, err)
	}
	clock := systemClock{}
	requests, err := pspostgres.NewShipmentRequests(db)
	if err != nil {
		return fail("shipment requests", err)
	}
	finals, err := pspostgres.NewFinalOutcomes(db)
	if err != nil {
		return fail("final outcomes", err)
	}
	cancellations, err := pspostgres.NewParcelCancellations(db)
	if err != nil {
		return fail("parcel cancellations", err)
	}
	identities, err := psidentity.NewFinalOutcomeVersions()
	if err != nil {
		return fail("final outcome versions", err)
	}
	store, err := outbox.NewStore(db)
	if err != nil {
		return fail("outbox store", err)
	}
	downstream, err := pspostgres.NewOutboxFinalOutcomeHandoff(db, store, clock)
	if err != nil {
		return fail("final outcome handoff", err)
	}
	boundaryLocks, err := pspostgres.NewCancellationBoundaryLocks(db)
	if err != nil {
		return fail("cancellation boundary locks", err)
	}
	stageContent, err := pcpostgres.NewStageContentDeclarations(db)
	if err != nil {
		return fail("stage content declarations", err)
	}
	resolutions, err := pcpostgres.NewCommercialResolutions(db)
	if err != nil {
		return fail("commercial resolutions", err)
	}
	owners, err := pspartycommercial.NewResolvedAdoptedStageOwner(requests, resolutions)
	if err != nil {
		return fail("adopted stage owner", err)
	}
	declared := pspartycommercial.NewDeclaredStageContent(stageContent, stageContent, stageContent, owners)
	dispositions, err := pspostgres.NewPostIntakeDispositions(db)
	if err != nil {
		return fail("dispositions", err)
	}
	completions, err := pspostgres.NewPostIntakeCompletions(db)
	if err != nil {
		return fail("completions", err)
	}
	handler, err := shipmentapp.NewCompletePostIntakeDispositionHandler(shipmentapp.CompletePostIntakeDispositionDeps{
		Dispositions: dispositions,
		Targets:      requests,
		Finals:       finals,
		Form: shipmentapp.NewFormParcelFinalHandler(shipmentapp.FormParcelFinalDeps{
			Requests: requests,
			// 终局采用只问终局规则一口；取消请求方映射与收寄硬资格不归它，按未配置交入。
			Rules: pspartycommercial.NewServiceStageRulesAdapter(declared, declared, declared, nil,
				pspartycommercial.UnconfiguredIntakeQualificationEvidence{}),
			Finals:        finals,
			Cancellations: cancellations,
			Identities:    identities,
			Downstream:    downstream,
			Clock:         clock,
			BoundaryLock:  boundaryLocks,
		}),
		Completions:  completions,
		Revocations:  finals,
		Downstream:   downstream,
		BoundaryLock: boundaryLocks,
		Clock:        clock,
	})
	if err != nil {
		return fail("handler", err)
	}
	return transactionalPostIntakeCompletion{transactor: db.Transactor(), inner: handler}, nil
}
