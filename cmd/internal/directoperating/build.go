// Package directoperating 是直接成本毛利派生编排在组合根一侧的共享装配。
//
// 这只编排在 parcel-dispatch（事实到来时，以及分批推进重算请求）与 parcel-api（登记之后）各装一只。它要接的册与读口不少：
// 口径采用、事实、答案册、经营结果与分摊、本位币换算、共享金额的分摊规则与计价重量、集运单元按时刻展开。各写一遍，就是
// 几份会各自漏装的装配；漏装的那一处会把外币包裹答成币种不同、把一车拉多票答成没登分摊规则，而别处答得出。
package directoperating

import (
	"fmt"

	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	nopostgres "go.idp.xyz/idp-parcel/internal/nodeoperations/adapters/postgres"
	pppostgres "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/postgres"
	sanodeoperations "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/nodeoperations"
	saparcelpricing "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/parcelpricing"
	sapostgres "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	satransport "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/transportfulfillment"
	saapplication "go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	saports "go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
	tfpostgres "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/postgres"
)

// ParcelFacts 装「哪几次服务、哪几笔成本载有这件包裹」的读口，认得出集包单元里装了谁。经营结果与追偿读的是同一只：同一件包裹由谁承运，
// 两处不能答得不一样。
func ParcelFacts(db *bentopg.DB) (*sapostgres.ParcelDirectFacts, error) {
	facts, err := sapostgres.NewParcelDirectFacts(db)
	if err != nil {
		return nil, fmt.Errorf("direct operating facts: %w", err)
	}
	memberships, err := nopostgres.NewConsolidationMembershipsAt(db)
	if err != nil {
		return nil, fmt.Errorf("direct operating consolidation memberships: %w", err)
	}
	identities, err := nopostgres.NewIntakeIdentities(db)
	if err != nil {
		return nil, fmt.Errorf("direct operating intake identities: %w", err)
	}
	units, err := sanodeoperations.NewUnitParcels(memberships, identities)
	if err != nil {
		return nil, fmt.Errorf("direct operating unit parcels: %w", err)
	}
	return facts.WithUnits(units), nil
}

// Build 在 db 上装一只直接成本毛利派生编排。outboxStore 给经营结果与分摊结果的交接信封用；时钟由各进程交入。
func Build(db *bentopg.DB, outboxStore *outbox.Store, clock saports.Clock) (*saapplication.DeriveDirectOperatingResultsHandler, error) {
	fail := func(what string, err error) (*saapplication.DeriveDirectOperatingResultsHandler, error) {
		return nil, fmt.Errorf("direct operating %s: %w", what, err)
	}
	adoptions, err := sapostgres.NewOperatingBasisAdoptions(db)
	if err != nil {
		return fail("basis adoptions", err)
	}
	facts, err := ParcelFacts(db)
	if err != nil {
		return nil, err
	}
	dispositions, err := sapostgres.NewDirectOperatingDispositions(db)
	if err != nil {
		return fail("dispositions", err)
	}
	results, err := sapostgres.NewOperatingResults(db)
	if err != nil {
		return fail("operating results", err)
	}
	allocations, err := sapostgres.NewCostAllocations(db)
	if err != nil {
		return fail("cost allocations", err)
	}
	rules, err := sapostgres.NewAllocationRuleApplicability(db)
	if err != nil {
		return fail("allocation rules", err)
	}
	handoff, err := sapostgres.NewOutboxOperatingHandoff(db, outboxStore, clock)
	if err != nil {
		return fail("operating handoff", err)
	}
	handler, err := saapplication.NewDeriveDirectOperatingResultsHandler(saapplication.DeriveDirectOperatingResultsDeps{
		Adoptions: adoptions, Facts: facts, Dispositions: dispositions, Results: results,
		Allocate: saapplication.NewAllocateCostsHandler(saapplication.AllocateCostsDeps{
			Allocations: allocations, Results: results, Rules: rules, Downstream: handoff, Clock: clock,
		}),
		Clock: clock,
	})
	if err != nil {
		return fail("handler", err)
	}

	conversions, err := sapostgres.NewOperatingConversions(db)
	if err != nil {
		return fail("conversions", err)
	}
	reviews, err := pppostgres.NewReferenceSeriesReviews(db)
	if err != nil {
		return fail("reference series reviews", err)
	}
	versions, err := pppostgres.NewReferenceSeriesVersions(db)
	if err != nil {
		return fail("reference series versions", err)
	}
	rates, err := saparcelpricing.NewOperatingRateAdapter(reviews, versions)
	if err != nil {
		return fail("rates", err)
	}
	handler.WithConversion(conversions, rates)

	feeItemRules, err := sapostgres.NewAllocationFeeItemRules(db)
	if err != nil {
		return fail("fee item allocation rules", err)
	}
	evaluations, err := pppostgres.NewEvaluations(db)
	if err != nil {
		return fail("pricing evaluations", err)
	}
	origins, err := saparcelpricing.NewPricedWeightsAndOrigins(evaluations)
	if err != nil {
		return fail("priced weights", err)
	}
	weights, err := saparcelpricing.NewParcelPricedWeights(facts, origins)
	if err != nil {
		return fail("parcel priced weights", err)
	}
	handler.WithSharedAllocation(feeItemRules, weights)
	segments, err := ParcelSegments(db)
	if err != nil {
		return fail("parcel segments", err)
	}
	handler.WithSegments(segments)
	return handler, nil
}

// ParcelSegments 装按包裹读它走过的各段的读口：派生判成本到没到齐、分批重算按段展开包裹，用的是同一只。
func ParcelSegments(db *bentopg.DB) (*satransport.ParcelSegments, error) {
	standings, err := tfpostgres.NewSegmentCostStandings(db)
	if err != nil {
		return nil, fmt.Errorf("segment cost standings: %w", err)
	}
	facts, err := sapostgres.NewParcelDirectFacts(db)
	if err != nil {
		return nil, fmt.Errorf("facts: %w", err)
	}
	memberships, err := nopostgres.NewConsolidationMembershipsAt(db)
	if err != nil {
		return nil, fmt.Errorf("consolidation memberships: %w", err)
	}
	identities, err := nopostgres.NewIntakeIdentities(db)
	if err != nil {
		return nil, fmt.Errorf("intake identities: %w", err)
	}
	units, err := sanodeoperations.NewUnitParcels(memberships, identities)
	if err != nil {
		return nil, fmt.Errorf("unit parcels: %w", err)
	}
	return satransport.NewParcelSegments(standings, facts, units)
}
