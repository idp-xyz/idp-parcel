package application_test

import (
	"context"
	"testing"

	"go.idp.xyz/idp-parcel/internal/networkrouting/application"
	"go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	"go.idp.xyz/idp-parcel/internal/networkrouting/ports"
)

// costsWithPending 交回待判断的事实与取数侧说出的头一处缺口。
type costsWithPending struct {
	facts   []domain.CandidateCostFact
	pending []ports.CandidateLegCostPending
}

func (costs costsWithPending) LoadCandidateCosts(
	context.Context, domain.InitialRouteJudgmentKey, domain.ParcelFactsPoint, ports.InitialRouteEvidence, ports.RequestCarriedContent,
) (ports.RouteCandidateCosts, error) {
	return ports.RouteCandidateCosts{Facts: costs.facts, Pending: costs.pending}, nil
}

// Covers: 停在候选成本待判断时，取数侧说出的头一处缺口原样随未形成登记落库——「没定出路线」册据它说该去登什么。
func TestACostsPendingStopRecordsTheGapsTheCostSideNamed(t *testing.T) {
	fixture := newRouteFixture(t)
	fixture.evidence.byParcel["parcel-1"] = routableEvidence(t)
	gap := ports.CandidateLegCostPending{
		Candidate: value(t, domain.NewCandidateID, "candidate-1"),
		Ordinal:   1,
		Cause:     ports.CostPendingPlanNotRegistered,
		Plan:      "SYN-PLAN-CN-SG-COST/1",
	}
	withCosts(fixture, costsWithPending{
		facts:   []domain.CandidateCostFact{pendingCandidateCost(t, "candidate-1")},
		pending: []ports.CandidateLegCostPending{gap},
	})

	result, err := fixture.handler.Handle(context.Background(), routeCommand(t, "parcel-1"))
	if err != nil {
		t.Fatalf("handle: %v", err)
	}
	if parcels := result.Parcels(); len(parcels) != 1 || parcels[0].Outcome() != application.ParcelRouteNotFormed ||
		parcels[0].NotFormedReason() != ports.NotFormedCandidateCostsPending {
		t.Fatalf("包裹 = %+v, want 一件 NOT_FORMED/CANDIDATE_COSTS_PENDING", parcels)
	}
	record := fixture.notFormed.only(t)
	if len(record.PendingCosts) != 1 || record.PendingCosts[0].Candidate != gap.Candidate ||
		record.PendingCosts[0].Cause != gap.Cause || record.PendingCosts[0].Plan != gap.Plan {
		t.Fatalf("未形成登记的缺口 = %+v, want 原样那一条 %+v", record.PendingCosts, gap)
	}
}
