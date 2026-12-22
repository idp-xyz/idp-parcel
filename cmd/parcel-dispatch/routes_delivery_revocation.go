package main

import (
	"fmt"

	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/inbox"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	psidentity "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/identity"
	psinbox "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/inbox"
	pspostgres "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	pstf "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/transportfulfillment"
	psapplication "go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	"go.idp.xyz/idp-parcel/internal/platform/dispatch"
	tfpostgres "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/postgres"
	veinbox "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/inbox"
	veps "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/parcelshipment"
	vetf "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/transportfulfillment"
)

// 签收撤销 → 先 VE 投影（妥投退出当前有效集），再 PS 令依据它的终局失效；终局失效 → VE 投影（对客退回未终局），再 SA 冲回费用。
// 两封信分别与各自的形成信封同一条队，失效不会赶在形成前面。
func init() {
	registerRoutes(func(sources dispatchSources) ([]routeLeg, error) {
		projection, err := deriveDeliveryRevocationConsumer(sources.db, sources.inbox, sources.projectionDerive)
		if err != nil {
			return nil, err
		}
		finals, err := revokeFinalOnDeliveryRevocationConsumer(sources.db, sources.outbox, sources.inbox, sources.clock)
		if err != nil {
			return nil, err
		}
		finalProjection, err := deriveFinalOutcomeRevocationConsumer(sources.db, sources.inbox, sources.projectionDerive)
		if err != nil {
			return nil, err
		}
		charges, err := chargesOnFinalOutcomeRevocationConsumer(sources.db, sources.outbox, sources.inbox, sources.clock)
		if err != nil {
			return nil, err
		}
		return []routeLeg{
			{
				event: psinbox.EffectiveDeliveryRevokedEventType, position: positionProjection, consumer: projection,
				sentinels: veDeliveryUndecidedSentinels, label: "delivery revocation projection",
			},
			{
				event: psinbox.EffectiveDeliveryRevokedEventType, position: positionPrimary, consumer: finals,
				sentinels: []error{pstf.ErrDeliveryNotVisible, psapplication.ErrRevokeDeliveryFinalUnsettled},
				label:     "final revocation on delivery revocation",
			},
			{
				event: veinbox.FinalOutcomeRevokedEventType, position: positionProjection, consumer: finalProjection,
				sentinels: veFinalOutcomeUndecidedSentinels, label: "final outcome revocation projection",
			},
			{
				event: veinbox.FinalOutcomeRevokedEventType, position: positionBilling, consumer: charges,
				sentinels: confirmationBasisOnFinalOutcomeUndecidedSentinels, label: "charges on final outcome revocation",
			},
		}, nil
	})
}

func deriveDeliveryRevocationConsumer(db *bentopg.DB, inboxStore *inbox.Store, derive *tenantBoundProjectionDerive) (dispatch.Consumer, error) {
	deliveries, err := tfpostgres.NewEffectiveDeliveries(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: revoked deliveries: %w", err)
	}
	members, err := projectionConsolidationMembers(db)
	if err != nil {
		return nil, err
	}
	processing, err := vetf.NewDeriveOnEffectiveDeliveryAdapter(deliveries, members, derive)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: derive on delivery revocation: %w", err)
	}
	consumer, err := veinbox.NewEffectiveDeliveryRevocationConsumer(db.Transactor(), inboxStore, processing)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: derive delivery revocation consumer: %w", err)
	}
	return consumer, nil
}

func revokeFinalOnDeliveryRevocationConsumer(db *bentopg.DB, outboxStore *outbox.Store, inboxStore *inbox.Store, clock systemClock) (dispatch.Consumer, error) {
	deliveries, err := tfpostgres.NewEffectiveDeliveries(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: revoked deliveries: %w", err)
	}
	finals, err := pspostgres.NewFinalOutcomes(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: final outcomes: %w", err)
	}
	downstream, err := pspostgres.NewOutboxFinalOutcomeHandoff(db, outboxStore, clock)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: final outcome revocation handoff: %w", err)
	}
	boundaryLocks, err := pspostgres.NewCancellationBoundaryLocks(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: cancellation boundary locks: %w", err)
	}
	identities, err := psidentity.NewFinalOutcomeVersions()
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: final outcome versions: %w", err)
	}
	revoke, err := psapplication.NewRevokeDeliveryFinalHandler(psapplication.RevokeDeliveryFinalDeps{
		Finals: finals, Revocations: finals, Downstream: downstream, Identities: identities, Restored: downstream,
		BoundaryLock: boundaryLocks, Clock: clock,
	})
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: %w", err)
	}
	processing, err := pstf.NewRevokeOnDeliveryRevocationAdapter(deliveries, revoke)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: %w", err)
	}
	consumer, err := psinbox.NewEffectiveDeliveryRevocationConsumer(db.Transactor(), inboxStore, processing)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: delivery revocation consumer: %w", err)
	}
	return consumer, nil
}

func deriveFinalOutcomeRevocationConsumer(db *bentopg.DB, inboxStore *inbox.Store, derive *tenantBoundProjectionDerive) (dispatch.Consumer, error) {
	finals, err := pspostgres.NewFinalOutcomes(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: revoked final outcomes: %w", err)
	}
	processing, err := veps.NewDeriveOnFinalOutcomeRevocationAdapter(finals, derive)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: %w", err)
	}
	consumer, err := veinbox.NewFinalOutcomeRevocationConsumer(db.Transactor(), inboxStore, processing)
	if err != nil {
		return nil, fmt.Errorf("parcel-dispatch: final outcome revocation consumer: %w", err)
	}
	return consumer, nil
}
