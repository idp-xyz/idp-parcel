package application_test

import (
	"context"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

var sharedAt = time.Date(2026, 11, 20, 8, 0, 0, 0, time.UTC)

type sharedRuleBook map[string]ports.SharedAllocationRule

func (book sharedRuleBook) SharedAllocationRule(_ context.Context, _ domain.TenantID, feeItem string) (ports.SharedAllocationRule, bool, error) {
	rule, found := book[feeItem]
	return rule, found, nil
}

type pricedWeightBook map[string]ports.AllocationWeight

func (book pricedWeightBook) PricedWeights(_ context.Context, _ domain.TenantID, parcels []string, _ bool) (map[string]ports.AllocationWeight, error) {
	answered := map[string]ports.AllocationWeight{}
	for _, parcel := range parcels {
		if weight, has := book[parcel]; has {
			answered[parcel] = weight
		}
	}
	return answered, nil
}

func sharedRule(t *testing.T, form domain.AllocationForm) ports.SharedAllocationRule {
	t.Helper()
	rule, err := domain.NewAllocationRuleVersionReference("SYN-RULE-FREIGHT/v1")
	if err != nil {
		t.Fatal(err)
	}
	return ports.SharedAllocationRule{Rule: rule, Form: form}
}

// sharedTrunk 是一车拉三件的干线：每件各有自己的收入与末端成本，干线 300.00 落在三件上。
func sharedTrunk(members ...string) *directFacts {
	facts := &directFacts{byParcel: map[string]ports.ParcelDirectFacts{}}
	revenue := map[string]int64{"SYN-P1": 10000, "SYN-P2": 20000, "SYN-P3": 30000}
	for _, member := range members {
		facts.byParcel[member] = ports.ParcelDirectFacts{
			ServiceForm:   ports.ServiceFormLabelChannel,
			Estimates:     []ports.DirectAmount{{Source: "charge-" + member, Currency: "CNY", AmountMinor: revenue[member], At: sharedAt}},
			ExpectedCosts: []ports.DirectAmount{{Source: "last-mile-" + member, Currency: "CNY", AmountMinor: 1000, At: sharedAt}},
			Shared: []ports.SharedAmount{{
				Side: ports.SharedExpectedCost, Source: "trunk-v1", Currency: "CNY", AmountMinor: 30000, At: sharedAt,
				FeeItem: "SYN-FEE-FREIGHT", Members: members,
			}},
		}
	}
	return facts
}

func sharedHandler(t *testing.T, facts *directFacts, rules sharedRuleBook, weights pricedWeightBook) (*application.DeriveDirectOperatingResultsHandler, *resultStoreDouble, *rememberingDispositions, *allocationStoreDouble) {
	t.Helper()
	results := newResultStore()
	dispositions := &rememberingDispositions{}
	allocations := newAllocationStore()
	handler, err := application.NewDeriveDirectOperatingResultsHandler(application.DeriveDirectOperatingResultsDeps{
		Adoptions: directAdoptionOf(t, true, false), Facts: facts, Dispositions: dispositions, Results: results,
		Allocate: application.NewAllocateCostsHandler(application.AllocateCostsDeps{
			Allocations: allocations, Results: results, Downstream: &operatingHandoffDouble{}, Clock: directClock{at: operatingAsOf},
		}),
		Clock: directClock{at: operatingAsOf},
	})
	if err != nil {
		t.Fatal(err)
	}
	handler.WithSharedAllocation(rules, weights)
	return handler, results, dispositions, allocations
}

func trunkPortion(t *testing.T, results *resultStoreDouble, parcel string) (domain.ResultComponent, int64) {
	t.Helper()
	record := directStored(t, results, directTenant(t), parcel, domain.EstimatedBasis)
	_, margin := record.Result.Margin()
	for _, component := range record.Result.Components() {
		if component.Source.String() == "trunk-v1" {
			return component, margin
		}
	}
	t.Fatalf("%s 的组成里没有干线那一份：%+v", parcel, record.Result.Components())
	return domain.ResultComponent{}, 0
}

func TestSharedTrunkIsApportionedByPricedWeight(t *testing.T) {
	facts := sharedTrunk("SYN-P1", "SYN-P2", "SYN-P3")
	handler, results, dispositions, allocations := sharedHandler(t, facts,
		sharedRuleBook{"SYN-FEE-FREIGHT": sharedRule(t, domain.AllocationByWeight)},
		pricedWeightBook{"SYN-P1": {Value: "1.0", Unit: "KG"}, "SYN-P2": {Value: "2.0", Unit: "KG"}, "SYN-P3": {Value: "3.0", Unit: "KG"}})
	// 只派生第一件：同摊的另两件跟着派生，三件读的是同一份分摊。
	if err := handler.AfterParcel(context.Background(), directTenant(t), directParcel(t, "SYN-P1")); err != nil {
		t.Fatal(err)
	}
	for parcel, want := range map[string]int64{"SYN-P1": 5000, "SYN-P2": 10000, "SYN-P3": 15000} {
		component, margin := trunkPortion(t, results, parcel)
		trail := component.Allocation
		if component.AmountMinor != want || trail == nil || trail.Form != "BY_WEIGHT" || trail.Unit != "KG" ||
			trail.TotalWeight != "6.0" || trail.SourceMinor != 30000 || trail.Rule != "SYN-RULE-FREIGHT/v1" {
			t.Fatalf("%s 应按重分到 %d：%+v trail=%+v reasons=%v", parcel, want, component, trail, dispositions.reasons)
		}
		revenue := facts.byParcel[parcel].Estimates[0].AmountMinor
		if margin != revenue-1000-want {
			t.Fatalf("%s 的毛利应扣掉它那一份干线：%d", parcel, margin)
		}
	}
	if len(allocations.records) != 1 {
		t.Fatalf("一笔干线只落一份分摊，got %d", len(allocations.records))
	}
}

func TestSharedTrunkReallocatesWhenAWeightChanges(t *testing.T) {
	facts := sharedTrunk("SYN-P1", "SYN-P2")
	weights := pricedWeightBook{"SYN-P1": {Value: "1", Unit: "KG"}, "SYN-P2": {Value: "1", Unit: "KG"}}
	handler, results, _, allocations := sharedHandler(t, facts,
		sharedRuleBook{"SYN-FEE-FREIGHT": sharedRule(t, domain.AllocationByWeight)}, weights)
	tenant := directTenant(t)
	if err := handler.AfterParcel(context.Background(), tenant, directParcel(t, "SYN-P1")); err != nil {
		t.Fatal(err)
	}
	var first domain.AllocationVersion
	for _, record := range allocations.records {
		first = record.Allocation.Version()
	}
	weights["SYN-P2"] = ports.AllocationWeight{Value: "2", Unit: "KG"}
	if err := handler.AfterParcel(context.Background(), tenant, directParcel(t, "SYN-P2")); err != nil {
		t.Fatal(err)
	}
	for _, record := range allocations.records {
		corrects, has := record.Allocation.Corrects()
		if record.Allocation.Version() == first || !has || corrects != first {
			t.Fatalf("重量变了应换版本重分摊并回指前版：%s corrects %s", record.Allocation.Version(), corrects)
		}
	}
	if component, _ := trunkPortion(t, results, "SYN-P1"); component.AmountMinor != 10000 {
		t.Fatalf("第一件跟着重分到 100.00，got %d", component.AmountMinor)
	}
	if component, _ := trunkPortion(t, results, "SYN-P2"); component.AmountMinor != 20000 {
		t.Fatalf("第二件重分到 200.00，got %d", component.AmountMinor)
	}
}

func TestSharedTrunkByPieceAndByRevenue(t *testing.T) {
	for _, tc := range []struct {
		form domain.AllocationForm
		want map[string]int64
	}{
		{form: domain.AllocationByPiece, want: map[string]int64{"SYN-P1": 10000, "SYN-P2": 10000, "SYN-P3": 10000}},
		// 收入 100、200、300：干线按 1:2:3 分。
		{form: domain.AllocationByRevenue, want: map[string]int64{"SYN-P1": 5000, "SYN-P2": 10000, "SYN-P3": 15000}},
	} {
		t.Run(tc.form.String(), func(t *testing.T) {
			handler, results, _, _ := sharedHandler(t, sharedTrunk("SYN-P1", "SYN-P2", "SYN-P3"),
				sharedRuleBook{"SYN-FEE-FREIGHT": sharedRule(t, tc.form)}, nil)
			if err := handler.AfterParcel(context.Background(), directTenant(t), directParcel(t, "SYN-P2")); err != nil {
				t.Fatal(err)
			}
			for parcel, want := range tc.want {
				if component, _ := trunkPortion(t, results, parcel); component.AmountMinor != want {
					t.Fatalf("%s 应分到 %d，got %d", parcel, want, component.AmountMinor)
				}
			}
		})
	}
}

func TestShipmentChargeIsApportionedToItsMembers(t *testing.T) {
	facts := &directFacts{byParcel: map[string]ports.ParcelDirectFacts{}}
	for _, member := range []string{"SYN-P1", "SYN-P2"} {
		facts.byParcel[member] = ports.ParcelDirectFacts{
			ServiceForm:   ports.ServiceFormLabelChannel,
			ExpectedCosts: []ports.DirectAmount{{Source: "cost-" + member, Currency: "CNY", AmountMinor: 2000, At: sharedAt}},
			Shared: []ports.SharedAmount{{
				Side: ports.SharedEstimate, Source: "shipment-charge", Currency: "CNY", AmountMinor: 9001, At: sharedAt,
				FeeItem: "SYN-FEE-HANDLING", Members: []string{"SYN-P1", "SYN-P2"},
			}},
		}
	}
	handler, results, _, _ := sharedHandler(t, facts, sharedRuleBook{"SYN-FEE-HANDLING": sharedRule(t, domain.AllocationByPiece)}, nil)
	if err := handler.AfterParcel(context.Background(), directTenant(t), directParcel(t, "SYN-P1")); err != nil {
		t.Fatal(err)
	}
	total := int64(0)
	for _, member := range []string{"SYN-P1", "SYN-P2"} {
		_, margin := directStored(t, results, directTenant(t), member, domain.EstimatedBasis).Result.Margin()
		total += margin + 2000
	}
	if total != 9001 {
		t.Fatalf("按票费用分到两件，两份加起来应等于原额 90.01，got %d", total)
	}
}

func TestSharedAmountThatCannotBeApportionedIsIncompleteCost(t *testing.T) {
	for _, tc := range []struct {
		name    string
		rules   sharedRuleBook
		weights pricedWeightBook
		alter   func(*directFacts)
		want    application.DirectOperatingReason
	}{
		{name: "费用项目没登规则", rules: sharedRuleBook{}, want: application.DirectReasonSharedCostUnconfigured},
		{name: "费用项目登为不分摊", rules: sharedRuleBook{"SYN-FEE-FREIGHT": sharedRule(t, domain.AllocationNotApplicable)},
			want: application.DirectReasonSharedCostNotAllocated},
		{name: "同摊的一件没有计价重量", rules: sharedRuleBook{"SYN-FEE-FREIGHT": sharedRule(t, domain.AllocationByWeight)},
			weights: pricedWeightBook{"SYN-P1": {Value: "1", Unit: "KG"}}, want: application.DirectReasonAllocationBasisMissing},
		{name: "两件计价重量单位不同", rules: sharedRuleBook{"SYN-FEE-FREIGHT": sharedRule(t, domain.AllocationByWeight)},
			weights: pricedWeightBook{"SYN-P1": {Value: "1", Unit: "KG"}, "SYN-P2": {Value: "1", Unit: "LB"}},
			want:    application.DirectReasonAllocationBasisMissing},
		{name: "集运单元里有认不出的实物", rules: sharedRuleBook{"SYN-FEE-FREIGHT": sharedRule(t, domain.AllocationByPiece)},
			alter: func(facts *directFacts) {
				for parcel, row := range facts.byParcel {
					row.Shared[0].UnresolvedMembers = true
					facts.byParcel[parcel] = row
				}
			},
			want: application.DirectReasonAllocationMembersUnresolved},
	} {
		t.Run(tc.name, func(t *testing.T) {
			facts := sharedTrunk("SYN-P1", "SYN-P2")
			if tc.alter != nil {
				tc.alter(facts)
			}
			handler, results, dispositions, allocations := sharedHandler(t, facts, tc.rules, tc.weights)
			if err := handler.AfterParcel(context.Background(), directTenant(t), directParcel(t, "SYN-P1")); err != nil {
				t.Fatal(err)
			}
			if results.saves != 0 || len(allocations.records) != 0 || dispositions.saved != application.DirectOperatingIncompleteCost.String() ||
				dispositions.reasons[domain.EstimatedBasis] != string(tc.want) {
				t.Fatalf("应答成本不全 %s 且不分摊：saves=%d allocations=%d disposition=%s reasons=%v",
					tc.want, results.saves, len(allocations.records), dispositions.saved, dispositions.reasons)
			}
		})
	}
}
