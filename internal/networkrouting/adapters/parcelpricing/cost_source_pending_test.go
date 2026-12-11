package parcelpricing_test

import (
	"context"
	"testing"

	nrdomain "go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	nrports "go.idp.xyz/idp-parcel/internal/networkrouting/ports"
	ppdomain "go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
)

// 本文件钉待判断候选的头一处缺口：成本事实只有三态，说不出缺的是什么；取数侧逐条待判断候选交回哪一段、哪一种缺、哪张卡，
// 「没定出路线」册据此说该去登什么。各格对应不同的登记，一格一例。

// onlyPending 取恰一条缺口，且它指的正是唯一那条候选。
func onlyPending(t *testing.T, costs nrports.RouteCandidateCosts) nrports.CandidateLegCostPending {
	t.Helper()
	if len(costs.Facts) != 1 || costs.Facts[0].State() != nrdomain.CandidateCostPending {
		t.Fatalf("成本事实 = %+v，want 恰一条待判断", costs.Facts)
	}
	if len(costs.Pending) != 1 || costs.Pending[0].Candidate != costs.Facts[0].Candidate() {
		t.Fatalf("缺口 = %+v，want 恰一条、指那条候选", costs.Pending)
	}
	return costs.Pending[0]
}

func TestAPendingCandidateNamesItsFirstGap(t *testing.T) {
	for name, tc := range map[string]struct {
		arrange   func(t *testing.T) *testSource
		path      func(t *testing.T) nrports.InitialRouteEvidence
		ordinal   int
		cause     nrports.CandidateCostPendingCause
		plan      string
		hasIssues bool
	}{
		"段上没挂依据": {
			arrange: func(t *testing.T) *testSource {
				return newAdapter(t, map[string][]nrports.LineSegmentCostBasis{}, nil)
			},
			path: func(t *testing.T) nrports.InitialRouteEvidence {
				return evidenceWithComparison(t, "USD", pathOf(t, "line-x", 2))
			},
			ordinal: 1, cause: nrports.CostPendingLegBasisMissing,
		},
		"依据指名的方案不在册": {
			arrange: func(t *testing.T) *testSource {
				return newAdapter(t, map[string][]nrports.LineSegmentCostBasis{
					"line-x": {{SegmentIndex: 0, Kind: nrports.SupplierBuyPlanBasis, Reference: "plan-missing/v1"}},
				}, nil)
			},
			path: func(t *testing.T) nrports.InitialRouteEvidence {
				return evidenceWithComparison(t, "USD", pathOf(t, "line-x", 1))
			},
			ordinal: 1, cause: nrports.CostPendingPlanNotRegistered, plan: "plan-missing/v1",
		},
		"内部政策没登正文": {
			arrange: func(t *testing.T) *testSource {
				return newAdapter(t, map[string][]nrports.LineSegmentCostBasis{
					"line-x": {{SegmentIndex: 0, Kind: nrports.InternalPolicyBasis, Reference: "policy-internal/v1"}},
				}, nil)
			},
			path: func(t *testing.T) nrports.InitialRouteEvidence {
				return evidenceWithComparison(t, "USD", pathOf(t, "line-x", 1))
			},
			ordinal: 1, cause: nrports.CostPendingPolicyTextMissing, plan: "policy-internal/v1",
		},
		"没有包裹事实": {
			arrange: func(t *testing.T) *testSource {
				source := newAdapter(t, map[string][]nrports.LineSegmentCostBasis{
					"line-x": {{SegmentIndex: 0, Kind: nrports.SupplierBuyPlanBasis, Reference: "plan-x/v1"}},
				}, map[string]ppdomain.PricingPlanVersion{"plan-x/v1": syntheticBuyPlan(t, "plan-x", "v1", "5")})
				source.hasFacts = false
				source.facts.Basis = nrdomain.ParcelFactsNone
				return source
			},
			path: func(t *testing.T) nrports.InitialRouteEvidence {
				return evidenceWithComparison(t, "USD", pathOf(t, "line-x", 1))
			},
			ordinal: 1, cause: nrports.CostPendingParcelFactsMissing, plan: "plan-x/v1",
		},
		"段 2 没登计价区": {
			arrange: func(t *testing.T) *testSource {
				source := newAdapter(t, map[string][]nrports.LineSegmentCostBasis{
					"line-x": {
						{SegmentIndex: 0, Kind: nrports.SupplierBuyPlanBasis, Reference: "plan-x/v1"},
						{SegmentIndex: 1, Kind: nrports.SupplierBuyPlanBasis, Reference: "plan-x/v1"},
					},
				}, map[string]ppdomain.PricingPlanVersion{"plan-x/v1": syntheticBuyPlan(t, "plan-x", "v1", "5")})
				source.unzonedOrdinals = map[int]bool{2: true}
				return source
			},
			path: func(t *testing.T) nrports.InitialRouteEvidence {
				return evidenceWithComparison(t, "USD", pathOf(t, "line-x", 2))
			},
			ordinal: 2, cause: nrports.CostPendingLegInputIncomplete, plan: "plan-x/v1",
		},
		"计价侧答待判断": {
			arrange: func(t *testing.T) *testSource {
				return newAdapter(t, map[string][]nrports.LineSegmentCostBasis{
					"line-x": {{SegmentIndex: 0, Kind: nrports.SupplierBuyPlanBasis, Reference: "plan-cny/v1"}},
				}, map[string]ppdomain.PricingPlanVersion{"plan-cny/v1": syntheticBuyPlanWithRate(t, "plan-cny", "v1", "10")})
			},
			path: func(t *testing.T) nrports.InitialRouteEvidence {
				return evidenceWithComparison(t, "CNY", pathOf(t, "line-x", 1))
			},
			ordinal: 1, cause: nrports.CostPendingEvaluationPending, plan: "plan-cny/v1", hasIssues: true,
		},
		"各段币种不齐又没登比较币种": {
			arrange: func(t *testing.T) *testSource {
				return newAdapter(t, map[string][]nrports.LineSegmentCostBasis{
					"line-x": {
						{SegmentIndex: 0, Kind: nrports.SupplierBuyPlanBasis, Reference: "plan-usd/v1"},
						{SegmentIndex: 1, Kind: nrports.SupplierBuyPlanBasis, Reference: "plan-eur/v1"},
					},
				}, map[string]ppdomain.PricingPlanVersion{
					"plan-usd/v1": syntheticBuyPlanIn(t, "plan-usd", "v1", "5", "USD"),
					"plan-eur/v1": syntheticBuyPlanIn(t, "plan-eur", "v1", "4", "EUR"),
				})
			},
			path: func(t *testing.T) nrports.InitialRouteEvidence {
				return evidenceWithComparison(t, "", pathOf(t, "line-x", 2))
			},
			ordinal: 2, cause: nrports.CostPendingLegCurrenciesDiffer, plan: "plan-eur/v1",
		},
	} {
		t.Run(name, func(t *testing.T) {
			costs, err := tc.arrange(t).LoadCandidateCosts(context.Background(), judgmentKey(t), tc.path(t))
			if err != nil {
				t.Fatalf("取候选成本：%v", err)
			}
			pending := onlyPending(t, costs)
			if pending.Ordinal != tc.ordinal || pending.Cause != tc.cause || pending.Plan != tc.plan ||
				(len(pending.Issues) > 0) != tc.hasIssues {
				t.Fatalf("缺口 = %+v，want 段 %d · %s · %q · 带问题码=%v", pending, tc.ordinal, tc.cause, tc.plan, tc.hasIssues)
			}
		})
	}
}

// Covers: 出了价的候选不带缺口，缺口只跟待判断走。
func TestAPricedCandidateCarriesNoGap(t *testing.T) {
	source := newAdapter(t, map[string][]nrports.LineSegmentCostBasis{
		"line-x": {{SegmentIndex: 0, Kind: nrports.SupplierBuyPlanBasis, Reference: "plan-x/v1"}},
	}, map[string]ppdomain.PricingPlanVersion{"plan-x/v1": syntheticBuyPlan(t, "plan-x", "v1", "5")})
	costs, err := source.LoadCandidateCosts(context.Background(), judgmentKey(t), evidenceWithComparison(t, "USD", pathOf(t, "line-x", 1)))
	if err != nil {
		t.Fatalf("取候选成本：%v", err)
	}
	if len(costs.Pending) != 0 || costs.Facts[0].State() != nrdomain.CandidateCostPriced {
		t.Fatalf("成本 = %+v，缺口 = %+v，want 出价、不带缺口", costs.Facts, costs.Pending)
	}
}
