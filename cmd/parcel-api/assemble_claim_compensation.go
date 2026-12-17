package main

import (
	"context"
	"fmt"

	bentoapp "go.idp.xyz/idp-bento-go/application"
	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	pppostgres "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/postgres"
	pspostgres "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	pcpostgres "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
	pcapplication "go.idp.xyz/idp-parcel/internal/partycommercial/application"
	settlementhttp "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/http"
	sanodeops "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/nodeoperations"
	sapricing "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/parcelpricing"
	saparcelshipment "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/parcelshipment"
	sapartycommercial "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/partycommercial"
	sapostgres "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	savisibility "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/visibilityexception"
	saapplication "go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	saports "go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
	vepostgres "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/postgres"
)

// claimCompensationWiring 是赔付核定三个口的装配结果：看全貌与核定走同一只编排，查册直接读库。
type claimCompensationWiring struct {
	standing  settlementhttp.ClaimCompensationStandingReader
	decisions settlementhttp.ClaimCompensationDecider
	catalogue saports.ClaimCompensationCatalogue
}

type transactionalClaimCompensations struct {
	handler    *saapplication.ClaimCompensationHandler
	transactor bentoapp.Transactor
}

// DecideClaimCompensation 包一笔事务：核定、被取代的旧核定、客户余额与「赔付已核定」同生死。
func (compensations transactionalClaimCompensations) DecideClaimCompensation(
	ctx context.Context,
	command saapplication.DecideClaimCompensationCommand,
) (saapplication.ClaimCompensationResult, error) {
	var result saapplication.ClaimCompensationResult
	err := compensations.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		decided, decideErr := compensations.handler.Decide(txCtx, command)
		result = decided
		return decideErr
	})
	if err != nil {
		return saapplication.ClaimCompensationResult{}, err
	}
	return result, nil
}

func buildClaimCompensations(db *bentopg.DB) (claimCompensationWiring, error) {
	fail := func(what string, err error) (claimCompensationWiring, error) {
		return claimCompensationWiring{}, fmt.Errorf("parcel-api: claim compensation %s: %w", what, err)
	}
	claims, err := vepostgres.NewClaims(db)
	if err != nil {
		return fail("claims", err)
	}
	claimView, err := savisibility.NewClaimsForCompensation(claims)
	if err != nil {
		return fail("claim view", err)
	}
	shipments, err := pspostgres.NewShipmentRequests(db)
	if err != nil {
		return fail("shipment requests", err)
	}
	resolutions, err := saparcelshipment.NewParcelCommercialResolutions(shipments)
	if err != nil {
		return fail("commercial resolutions", err)
	}
	closures, err := pcpostgres.NewCommercialResolutions(db)
	if err != nil {
		return fail("commercial closures", err)
	}
	settlementTerms, err := sapartycommercial.NewAdoptedSettlementTerms(closures)
	if err != nil {
		return fail("settlement terms", err)
	}
	contents, err := pcpostgres.NewCustomerServiceRuleContents(db)
	if err != nil {
		return fail("customer service rule contents", err)
	}
	publications, err := pcpostgres.NewCommercialPublications(db)
	if err != nil {
		return fail("commercial publications", err)
	}
	authority, err := pcpostgres.NewCommercialAuthority(publications)
	if err != nil {
		return fail("commercial authority", err)
	}
	layers, err := pcapplication.NewCustomerServiceRuleLayerReader(authority, contents)
	if err != nil {
		return fail("customer service rule layers", err)
	}
	rules, err := sapartycommercial.NewClaimCompensationTerms(sapartycommercial.ClaimCompensationTermsDeps{
		Resolutions: resolutions, Closures: closures, Contents: contents, Layers: layers,
	})
	if err != nil {
		return fail("terms", err)
	}
	reviews, err := pppostgres.NewReferenceSeriesReviews(db)
	if err != nil {
		return fail("reference series reviews", err)
	}
	versions, err := pppostgres.NewReferenceSeriesVersions(db)
	if err != nil {
		return fail("reference series versions", err)
	}
	rates, err := sapricing.NewOperatingRateAdapter(reviews, versions)
	if err != nil {
		return fail("rates", err)
	}
	conversions, err := sapostgres.NewOperatingConversions(db)
	if err != nil {
		return fail("conversions", err)
	}
	declaredValues, err := saparcelshipment.NewParcelDeclaredValues(shipments, rates)
	if err != nil {
		return fail("declared values", err)
	}
	measurements, err := currentParcelMeasurementQuery(db)
	if err != nil {
		return claimCompensationWiring{}, err
	}
	measured, err := sanodeops.NewCurrentParcelWeights(measurements)
	if err != nil {
		return fail("measured weights", err)
	}
	weights, err := saparcelshipment.NewCompensationWeights(measured, shipments)
	if err != nil {
		return fail("weights", err)
	}
	freight, err := sapostgres.NewParcelFreight(db)
	if err != nil {
		return fail("freight", err)
	}
	accounts, err := sapostgres.NewSettlementAccounts(db)
	if err != nil {
		return fail("settlement accounts", err)
	}
	compensations, err := sapostgres.NewClaimCompensations(db)
	if err != nil {
		return fail("store", err)
	}
	postings, err := sapostgres.NewCustomerReceiptPostings(db)
	if err != nil {
		return fail("customer receipt postings", err)
	}
	raised, err := operationalPositionRaisedHandoff(db)
	if err != nil {
		return claimCompensationWiring{}, err
	}
	store, err := outbox.NewStore(db)
	if err != nil {
		return fail("outbox store", err)
	}
	handoff, err := sapostgres.NewOutboxClaimCompensationHandoff(db, store)
	if err != nil {
		return fail("handoff", err)
	}
	handler, err := saapplication.NewClaimCompensationHandler(saapplication.ClaimCompensationDeps{
		Claims: claimView, Resolutions: resolutions, Terms: settlementTerms, Accounts: accounts, Rules: rules,
		DeclaredValues: declaredValues, Weights: weights, Freight: freight, Conversions: conversions, Rates: rates,
		Compensations: compensations, Balances: postings, Books: postings, PositionRaised: raised, Downstream: handoff,
		Clock: systemClock{},
	})
	if err != nil {
		return fail("handler", err)
	}
	return claimCompensationWiring{
		standing:  handler,
		decisions: transactionalClaimCompensations{handler: handler, transactor: db.Transactor()},
		catalogue: compensations,
	}, nil
}
