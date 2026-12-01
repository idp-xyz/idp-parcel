package parcelpricing_test

import (
	"context"
	"testing"
	"time"

	nrdomain "go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	nrports "go.idp.xyz/idp-parcel/internal/networkrouting/ports"
	ppdomain "go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
)

// 本文件钉交付段的计价：它排在全部节点间段之后，依据位是段链长度；没挂依据时有节点间段的候选照旧只比节点间段，
// 候选只有交付段（单节点线路）时没挂依据就是待判断。

func deliveryOnlyPath(t *testing.T, line string, nodeLegs int) nrports.CandidatePath {
	t.Helper()
	path := pathOf(t, line, nodeLegs)
	at := planPeriod.Add(24 * time.Hour)
	window, err := nrdomain.NewPlannedTimeWindow(at, at.Add(2*time.Hour), value(t, nrdomain.NewWindowBasisReference, "NODE/SYN-NODE-LM@1"))
	if err != nil {
		t.Fatal(err)
	}
	leg, err := nrdomain.NewDeliveryLeg(nrdomain.DeliveryLegSpec{
		From:        value(t, nrdomain.NewPlanNodeReference, "SYN-NODE-LM"),
		Scope:       value(t, nrdomain.NewServiceAreaVersionReference, "SYN-AREA-SG@1"),
		Responsible: value(t, nrdomain.NewResponsiblePartyReference, "SYN-AREA-SG@1"),
		Window:      window,
	})
	if err != nil {
		t.Fatal(err)
	}
	path.Delivery, path.HasDelivery = leg, true
	return path
}

// Covers: 单节点候选只有交付段，依据挂在段号 0 即出价，出处序位为 1；两段线路的交付段依据挂在段号 2，三段合计。
func TestADeliveryLegIsPricedFromTheBasisAfterTheNodeLegs(t *testing.T) {
	source := newAdapter(t,
		map[string][]nrports.LineSegmentCostBasis{
			"line-lm": {{SegmentIndex: 0, Kind: nrports.SupplierBuyPlanBasis, Reference: "plan-lm/v1"}},
			"line-two": {
				{SegmentIndex: 0, Kind: nrports.SupplierBuyPlanBasis, Reference: "plan-leg/v1"},
				{SegmentIndex: 1, Kind: nrports.SupplierBuyPlanBasis, Reference: "plan-leg/v1"},
				{SegmentIndex: 2, Kind: nrports.SupplierBuyPlanBasis, Reference: "plan-lm/v1"},
			},
		},
		map[string]ppdomain.PricingPlanVersion{
			"plan-lm/v1":  syntheticBuyPlan(t, "plan-lm", "v1", "3"),
			"plan-leg/v1": syntheticBuyPlan(t, "plan-leg", "v1", "5"),
		},
	)

	costs, err := source.LoadCandidateCosts(context.Background(), judgmentKey(t), evidenceWithComparison(t, "USD",
		deliveryOnlyPath(t, "line-lm", 0), deliveryOnlyPath(t, "line-two", 2)))
	if err != nil {
		t.Fatalf("取候选成本：%v", err)
	}
	lm := factOf(t, costs.Facts, "line-lm")
	if lm.State().String() != "PRICED" || lm.AmountMinor() != 300 {
		t.Fatalf("单节点候选 = %s %d minor，want PRICED 300", lm.State(), lm.AmountMinor())
	}
	citations := costs.CitationsOf(lineCandidate(t, "line-lm"))
	if len(citations) != 1 || citations[0].Ordinal() != 1 || citations[0].PlanReference() != "plan-lm/v1" {
		t.Fatalf("单节点候选的出处 = %+v，want 序位 1 出自 plan-lm/v1", citations)
	}
	two := factOf(t, costs.Facts, "line-two")
	if two.State().String() != "PRICED" || two.AmountMinor() != 1300 {
		t.Fatalf("两段加交付段 = %s %d minor，want PRICED 1300", two.State(), two.AmountMinor())
	}
	if citations := costs.CitationsOf(lineCandidate(t, "line-two")); len(citations) != 3 || citations[2].Ordinal() != 3 {
		t.Fatalf("两段加交付段的出处 = %+v，want 三条、末条序位 3", citations)
	}
	// 交付段问区时的序位同样排在节点间段之后。
	for _, query := range source.zoneQueries {
		if query.Leg.Kind() == nrdomain.DeliveryLeg && query.Candidate == lineCandidate(t, "line-two") && query.Ordinal != 3 {
			t.Fatalf("交付段问区的序位 = %d，want 3", query.Ordinal)
		}
	}
}

// Covers: 交付段没挂依据——有节点间段的候选照旧按节点间段出价（派送那一截此前从不计价，不因多了可挂的一格而变成
// 待判断）；只有交付段的候选没有任何一段可比，待判断。
func TestAnUnbasedDeliveryLegIsSkippedUnlessItIsTheOnlyLeg(t *testing.T) {
	source := newAdapter(t,
		map[string][]nrports.LineSegmentCostBasis{
			"line-two": {
				{SegmentIndex: 0, Kind: nrports.SupplierBuyPlanBasis, Reference: "plan-leg/v1"},
				{SegmentIndex: 1, Kind: nrports.SupplierBuyPlanBasis, Reference: "plan-leg/v1"},
			},
		},
		map[string]ppdomain.PricingPlanVersion{
			"plan-leg/v1": syntheticBuyPlan(t, "plan-leg", "v1", "5"),
		},
	)

	costs, err := source.LoadCandidateCosts(context.Background(), judgmentKey(t), evidenceWithComparison(t, "USD",
		deliveryOnlyPath(t, "line-two", 2), deliveryOnlyPath(t, "line-lm", 0)))
	if err != nil {
		t.Fatalf("取候选成本：%v", err)
	}
	two := factOf(t, costs.Facts, "line-two")
	if two.State().String() != "PRICED" || two.AmountMinor() != 1000 {
		t.Fatalf("两段候选 = %s %d minor，want PRICED 1000（交付段没挂依据不计）", two.State(), two.AmountMinor())
	}
	if citations := costs.CitationsOf(lineCandidate(t, "line-two")); len(citations) != 2 {
		t.Fatalf("两段候选的出处 = %+v，want 两条", citations)
	}
	if lm := factOf(t, costs.Facts, "line-lm"); lm.State().String() != "PENDING" {
		t.Fatalf("单节点候选 = %s，want PENDING", lm.State())
	}
}
