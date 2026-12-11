package parcelpricing_test

import (
	"context"
	"errors"
	"testing"
	"time"

	ppdomain "go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	ppports "go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
	adapter "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/parcelpricing"
	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	psports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// 本文件证择优的计价输入与各候选的采购价卡两问照渠道择优取数登记与委托申报答。

type pricingSourcings struct {
	record psports.ChannelSelectionSourcingRecord
	found  bool
}

func (stub pricingSourcings) Register(context.Context, psdomain.ChannelSelectionSourcing, time.Time, string) (int64, error) {
	return 0, errors.New("not used")
}

func (stub pricingSourcings) FindCurrent(context.Context, psdomain.TenantID, psdomain.CommercialScopeReference) (psports.ChannelSelectionSourcingRecord, bool, error) {
	return stub.record, stub.found, nil
}

func (stub pricingSourcings) ListCurrent(context.Context, psdomain.TenantID) ([]psports.ChannelSelectionSourcingRecord, error) {
	return nil, errors.New("not used")
}

type parcelFacts struct {
	facts psports.ChannelSelectionParcelFacts
	found bool
}

func (stub parcelFacts) LoadChannelSelectionParcelFacts(context.Context, psdomain.TenantID, psdomain.DeclaredParcelID) (psports.ChannelSelectionParcelFacts, bool, error) {
	return stub.facts, stub.found, nil
}

// planResolver 按「方案@版本」交回那一刻选得中的那一版，并记下被问过哪一格、问的是哪一刻。版本空即随价卡调价那一问；
// conflicts 里的键答同一方案两版同时选得中。
type planResolver struct {
	plans     map[string]ppdomain.PricingPlanVersion
	conflicts map[string]bool
	asked     *[]string
	at        *time.Time
}

func (stub planResolver) ResolvePlanAt(_ context.Context, _ ppdomain.TenantID, plan, version string, at time.Time) (ppports.PriceCardInForceResolution, error) {
	key := plan + "@" + version
	*stub.asked = append(*stub.asked, key)
	*stub.at = at
	if stub.conflicts[key] {
		return ppports.PriceCardInForceResolution{Outcome: ppports.PriceCardApplicabilityConflict}, nil
	}
	found, ok := stub.plans[key]
	if !ok {
		return ppports.PriceCardInForceResolution{Outcome: ppports.PriceCardNotConfigured}, nil
	}
	return ppports.PriceCardInForceResolution{Outcome: ppports.PriceCardVersionInForce, Plan: found}, nil
}

func pricingSourcing(t testing.TB) pricingSourcings {
	t.Helper()
	return pricingSourcingWith(t, "v1")
}

func pricingSourcingWith(t testing.TB, buyPlanVersion string) pricingSourcings {
	t.Helper()
	sourcing, err := psdomain.NewChannelSelectionSourcing(psdomain.ChannelSelectionSourcingSpec{
		Tenant:       mustValue(t, psdomain.NewTenantID, "tenant-1"),
		Scope:        mustValue(t, psdomain.NewCommercialScopeReference, "scope-a"),
		Constraint:   psdomain.ChannelsUnconstrained,
		PricingScope: "scope-1",
		Candidates: []psdomain.ChannelCandidateSourcing{{
			Candidate:     candidate(t, "cand-a"),
			Authorization: "SYN-AUTH-A", Agreement: "SYN-AGREEMENT-A", AgreementVersion: "v1",
			BuyPlan: "plan-a", BuyPlanVersion: buyPlanVersion,
		}},
	})
	if err != nil {
		t.Fatalf("造取数登记：%v", err)
	}
	return pricingSourcings{record: psports.ChannelSelectionSourcingRecord{Sourcing: sourcing, Revision: 1}, found: true}
}

func declaredFacts() psports.ChannelSelectionParcelFacts {
	return psports.ChannelSelectionParcelFacts{
		OriginPostalCode: "10001", DestinationPostalCode: "94105",
		WeightValue: "1.5", WeightUnit: "KG", Length: "30", Width: "20", Height: "10", DimensionUnit: "CM",
	}
}

func parcelQuery(t testing.TB) psports.ChannelSelectionQuery {
	t.Helper()
	query := costSelectionQuery(t)
	query.Parcel = mustValue(t, psdomain.NewDeclaredParcelID, "SYN-PARCEL-1")
	return query
}

func registeredPricing(t testing.TB, sourcings pricingSourcings, facts parcelFacts, plans map[string]ppdomain.PricingPlanVersion) (*adapter.RegisteredChannelPricing, *[]string) {
	t.Helper()
	asked := &[]string{}
	source, err := adapter.NewRegisteredChannelPricing(sourcings, facts, planResolver{plans: plans, asked: asked, at: &time.Time{}})
	if err != nil {
		t.Fatalf("装配：%v", err)
	}
	return source, asked
}

// Covers: dox/contexts/parcel-shipment.md「渠道择优取数登记」——择优的计价输入取登记的采购计价范围，加这一件在委托上申报
// 的重量、尺寸与两端邮编，业务时点是择优对准的时点；尺寸没报照样成立。范围没登答未配置；包裹不在已接受委托上、没报
// 重量、重量单位不在计价的单位表里、尺寸报了却译不成、没有收件邮编，都答申报不够，不拿默认值顶。
func TestTheSelectionPricingInputComesFromTheRegisteredScopeAndTheDeclaredParcel(t *testing.T) {
	query := parcelQuery(t)
	source, _ := registeredPricing(t, pricingSourcing(t), parcelFacts{facts: declaredFacts(), found: true}, nil)

	input, configured, err := source.PricingInputFor(context.Background(), query)
	if err != nil || !configured {
		t.Fatalf("计价输入：configured = %v %v", configured, err)
	}
	route, routed := input.PostalRoute()
	parcel, subjected := input.PackageID()
	sides, sized := input.Dimensions()
	if input.Scope().String() != "scope-1" || input.TenantID().String() != "tenant-1" || !routed || route.Origin() != "10001" || route.Destination() != "94105" ||
		!subjected || parcel.String() != "SYN-PARCEL-1" || input.ActualWeight().Unit() != ppdomain.WeightUnitKilogram || input.ActualWeight().Value().String() != "1.5" ||
		!sized || sides.Unit() != ppdomain.LengthUnitCentimeter || !input.BusinessAt().Equal(query.At) || input.Zone() != "" {
		t.Fatalf("计价输入 = %+v", input)
	}

	unsized := declaredFacts()
	unsized.Length, unsized.Width, unsized.Height, unsized.DimensionUnit = "", "", "", ""
	weightOnly, _ := registeredPricing(t, pricingSourcing(t), parcelFacts{facts: unsized, found: true}, nil)
	if input, configured, err := weightOnly.PricingInputFor(context.Background(), query); err != nil || !configured {
		t.Fatalf("没报尺寸：configured = %v %v", configured, err)
	} else if _, sized := input.Dimensions(); sized {
		t.Fatal("没报尺寸却带了外廓")
	}

	unregistered, _ := registeredPricing(t, pricingSourcings{}, parcelFacts{facts: declaredFacts(), found: true}, nil)
	if _, configured, err := unregistered.PricingInputFor(context.Background(), query); err != nil || configured {
		t.Fatalf("范围没登：configured = %v %v", configured, err)
	}
	for name, facts := range map[string]parcelFacts{
		"parcel not on an accepted request": {},
		"no declared weight":                {facts: func() psports.ChannelSelectionParcelFacts { f := declaredFacts(); f.WeightValue = ""; return f }(), found: true},
		"weight unit outside the table":     {facts: func() psports.ChannelSelectionParcelFacts { f := declaredFacts(); f.WeightUnit = "STONE"; return f }(), found: true},
		"no destination postal code": {facts: func() psports.ChannelSelectionParcelFacts {
			f := declaredFacts()
			f.DestinationPostalCode = ""
			return f
		}(), found: true},
		"dimension unit outside the table": {facts: func() psports.ChannelSelectionParcelFacts {
			f := declaredFacts()
			f.DimensionUnit = "HAND"
			return f
		}(), found: true},
		"one side of the dimensions absent": {facts: func() psports.ChannelSelectionParcelFacts {
			f := declaredFacts()
			f.Height = ""
			return f
		}(), found: true},
	} {
		source, _ := registeredPricing(t, pricingSourcing(t), facts, nil)
		if _, configured, err := source.PricingInputFor(context.Background(), query); !errors.Is(err, adapter.ErrChannelPricingInputUnavailable) || configured {
			t.Errorf("%s: configured = %v err = %v, want ErrChannelPricingInputUnavailable", name, configured, err)
		}
	}
	if _, err := adapter.NewRegisteredChannelPricing(nil, nil, nil); err == nil {
		t.Fatal("缺件的装配没被拒")
	}
}

// Covers: 各候选的采购价卡照登记答——锁定了版本的候选只认那一版，且它在择优那一刻还得选得中；评价标识由包裹、候选与择优
// 时点定，同一次择优重问得到同一个标识；范围没登、候选没登、锁定的那一版此刻选不中（不在册或已收尾），都答没有登记报价表，
// 那个候选经成本口带着`待判断`参选而不是消失。
func TestTheBuyPlanOfACandidateIsTheRegisteredVersionFromThePriceCardRegister(t *testing.T) {
	query := parcelQuery(t)
	plan := buyPlan(t, "a", "8.00", nil, ppdomain.PricingPlanStructures{})
	source, asked := registeredPricing(t, pricingSourcing(t), parcelFacts{facts: declaredFacts(), found: true}, map[string]ppdomain.PricingPlanVersion{"plan-a@v1": plan})

	first, err := source.BuyPlanFor(context.Background(), query, candidate(t, "cand-a"))
	if err != nil || first.Standing != adapter.BuyPlanFound || len(*asked) != 1 || (*asked)[0] != "plan-a@v1" {
		t.Fatalf("登了的候选：standing = %v %v，问过 %v", first.Standing, err, *asked)
	}
	target := first.Target
	again, _ := source.BuyPlanFor(context.Background(), query, candidate(t, "cand-a"))
	later := query
	later.At = query.At.Add(time.Second)
	next, _ := source.BuyPlanFor(context.Background(), later, candidate(t, "cand-a"))
	if target.ID() != again.Target.ID() || target.ID() == next.Target.ID() || target.Plan().Reference() != plan.Reference() {
		t.Fatalf("评价标识：%s / %s / %s", target.ID(), again.Target.ID(), next.Target.ID())
	}

	if answer, err := source.BuyPlanFor(context.Background(), query, candidate(t, "cand-z")); err != nil || answer.Standing != adapter.BuyPlanUnsourced {
		t.Fatalf("没登的候选：standing = %v %v", answer.Standing, err)
	}
	missing, _ := registeredPricing(t, pricingSourcing(t), parcelFacts{facts: declaredFacts(), found: true}, nil)
	if answer, err := missing.BuyPlanFor(context.Background(), query, candidate(t, "cand-a")); err != nil || answer.Standing != adapter.BuyPlanUnsourced {
		t.Fatalf("登的那一版不在价卡册上：standing = %v %v", answer.Standing, err)
	}
	unregistered, _ := registeredPricing(t, pricingSourcings{}, parcelFacts{}, nil)
	if answer, err := unregistered.BuyPlanFor(context.Background(), query, candidate(t, "cand-a")); err != nil || answer.Standing != adapter.BuyPlanUnsourced {
		t.Fatalf("范围没登：standing = %v %v", answer.Standing, err)
	}

	// 接上真成本口：登了卡的候选被评价、没登的带着待判断回来，两格都在。
	costs, err := adapter.NewChannelCandidateCostAdapter(adapter.ChannelCandidateCostDeps{Input: source, Plans: source}).
		ChannelCandidateCosts(context.Background(), query, []psdomain.ChannelCandidateID{candidate(t, "cand-a"), candidate(t, "cand-z")})
	if err != nil || len(costs) != 2 {
		t.Fatalf("经成本口：%d 格 %v", len(costs), err)
	}
	if grade, unavailable := costs[1].Unavailability(); !unavailable || grade != psdomain.ChannelCostPendingEvidence {
		t.Fatalf("没登卡的候选 = %v（unavailable = %v），want 待判断", grade, unavailable)
	}
	if _, evaluated := costs[0].Evaluation(); !evaluated {
		t.Fatal("登了卡的候选没有经过评价")
	}
}

// Covers: 收件地址性质随这一件的委托带进择优的计价输入——报了就带，住宅附加费那类规则按它判；没报不带，计价那头答待判断，
// 不在这里补默认。
func TestTheSelectionPricingInputCarriesTheDeclaredAddressNature(t *testing.T) {
	query := parcelQuery(t)
	residential := declaredFacts()
	residential.DestinationAddressNature = "RESIDENTIAL"
	source, _ := registeredPricing(t, pricingSourcing(t), parcelFacts{facts: residential, found: true}, nil)
	input, configured, err := source.PricingInputFor(context.Background(), query)
	if err != nil || !configured {
		t.Fatalf("计价输入：configured = %v %v", configured, err)
	}
	if nature, declared := input.AddressNature(); !declared || nature != ppdomain.AddressNatureResidential {
		t.Fatalf("地址性质 = %q/%v，想要 RESIDENTIAL", nature, declared)
	}

	undeclared, _ := registeredPricing(t, pricingSourcing(t), parcelFacts{facts: declaredFacts(), found: true}, nil)
	input, _, err = undeclared.PricingInputFor(context.Background(), query)
	if err != nil {
		t.Fatalf("没报地址性质：%v", err)
	}
	if _, declared := input.AddressNature(); declared {
		t.Fatal("没报地址性质却带了一个")
	}
}

// Covers: dox/contexts/parcel-shipment.md「渠道择优取数登记」——价卡版本不登即随价卡调价：择优那一刻问该方案选得中的那一版，
// 卡换版收尾后自然认后继，不回去改取数；同一方案两版同时选得中不挑新的那一版，那个候选答适用冲突、经成本口带着`冲突`参选，
// 不混进待判断——续办是到价卡页收尾旧版，不是补登。
func TestAnUnpinnedBuyPlanFollowsTheCardInForceAtTheSelectionTime(t *testing.T) {
	query := parcelQuery(t)
	successor := buyPlan(t, "a", "9.00", nil, ppdomain.PricingPlanStructures{})
	asked, at := &[]string{}, &time.Time{}
	source, err := adapter.NewRegisteredChannelPricing(pricingSourcingWith(t, ""), parcelFacts{facts: declaredFacts(), found: true},
		planResolver{plans: map[string]ppdomain.PricingPlanVersion{"plan-a@": successor}, asked: asked, at: at})
	if err != nil {
		t.Fatalf("装配：%v", err)
	}
	answer, err := source.BuyPlanFor(context.Background(), query, candidate(t, "cand-a"))
	if err != nil || answer.Standing != adapter.BuyPlanFound || len(*asked) != 1 || (*asked)[0] != "plan-a@" || !at.Equal(query.At) {
		t.Fatalf("随价卡调价：standing = %v %v，问过 %v 于 %v", answer.Standing, err, *asked, *at)
	}
	if answer.Target.Plan().Reference() != successor.Reference() {
		t.Fatalf("评的卡 = %v，想要此刻选得中的那一版", answer.Target.Plan().Reference())
	}

	overlapping, err := adapter.NewRegisteredChannelPricing(pricingSourcingWith(t, ""), parcelFacts{facts: declaredFacts(), found: true},
		planResolver{conflicts: map[string]bool{"plan-a@": true}, asked: &[]string{}, at: &time.Time{}})
	if err != nil {
		t.Fatalf("装配：%v", err)
	}
	if answer, err := overlapping.BuyPlanFor(context.Background(), query, candidate(t, "cand-a")); err != nil || answer.Standing != adapter.BuyPlanApplicabilityConflict {
		t.Fatalf("两版同时选得中：standing = %v %v，想要适用冲突", answer.Standing, err)
	}
	costs, err := adapter.NewChannelCandidateCostAdapter(adapter.ChannelCandidateCostDeps{Input: overlapping, Plans: overlapping}).
		ChannelCandidateCosts(context.Background(), query, []psdomain.ChannelCandidateID{candidate(t, "cand-a")})
	if err != nil || len(costs) != 1 {
		t.Fatalf("经成本口：%d 格 %v", len(costs), err)
	}
	if grade, unavailable := costs[0].Unavailability(); !unavailable || grade != psdomain.ChannelCostConflict {
		t.Fatalf("两版同时选得中的候选 = %v（unavailable = %v），want 冲突", grade, unavailable)
	}
}
