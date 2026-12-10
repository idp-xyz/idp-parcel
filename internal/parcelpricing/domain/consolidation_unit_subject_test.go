package domain_test

import (
	"errors"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
)

func consolidationUnitSubject(t testing.TB, id string) domain.EvaluationSubject {
	t.Helper()
	subject, err := domain.NewConsolidationUnitSubject(id)
	if err != nil {
		t.Fatalf("consolidation unit subject %s: %v", id, err)
	}
	return subject
}

// Covers: dox/decisions.md「袋子按一件计」——逐包裹的卡把集运单元当一件收，逐委托的卡不收；集运单元不是已受理包裹，
// 要把评价变成钱的调用方问 PackageID 答没有，不冒充包裹。
func TestAConsolidationUnitIsOnePieceOnAPerPackagePlan(t *testing.T) {
	bag := syntheticInputForSubject(t, consolidationUnitSubject(t, "SYN-CU-1"), "5", "Z1")
	packagePlan := mustAggregatePlan(t, domain.AggregationPerPackage, domain.PricingWeightActualOnly)
	if evaluation := evaluate(t, "eval-bag-1", packagePlan, bag); evaluation.Status() != domain.EvaluationCompleted {
		t.Fatalf("bag on a per-package plan: %s %v", evaluation.Status(), issueCodes(evaluation))
	}
	shipmentPlan := mustAggregatePlan(t, domain.AggregationPerShipment, domain.PricingWeightActualOnly)
	onShipment := evaluate(t, "eval-bag-2", shipmentPlan, bag)
	if onShipment.Status() != domain.EvaluationConflict || issueCodes(onShipment)[0] != "AGGREGATION_SUBJECT_MISMATCH" {
		t.Fatalf("bag on a per-shipment plan: %s %v", onShipment.Status(), issueCodes(onShipment))
	}
	if _, ok := bag.PackageID(); ok {
		t.Fatal("a consolidation unit answered as an accepted package")
	}
	if _, err := domain.NewConsolidationUnitSubject(" SYN-CU-1"); !errors.Is(err, domain.ErrPricingInputInvalid) {
		t.Fatalf("untrimmed unit reference accepted: %v", err)
	}
}

// Covers: 袋里各件邮编路线不一致时不挑一件——集运单元的输入可以分区与路线都没有，评价待判断而不是输入不成立；
// 这条构造只收集运单元主体，包裹主体照旧要分区或路线。快照往返保留主体种类。
func TestAConsolidationUnitInputMayLackARouteAndThenWaitsForJudgment(t *testing.T) {
	at := time.Date(2026, 8, 7, 10, 0, 0, 0, time.UTC)
	tenant := mustValue(t, domain.NewTenantID, "tenant-1")
	scope := mustValue(t, domain.NewPricingScopeID, "scope-1")
	sides := dimensions(t, "60", "40", "40", domain.LengthUnitCentimeter)
	unrouted, err := domain.NewConsolidationUnitPricingInputSnapshot(tenant, scope, consolidationUnitSubject(t, "SYN-CU-2"),
		weight(t, "12", domain.WeightUnitKilogram), &sides, at)
	if err != nil {
		t.Fatalf("unrouted bag input: %v", err)
	}
	if _, err := domain.NewConsolidationUnitPricingInputSnapshot(tenant, scope, packageSubject(t, "pkg-1"),
		weight(t, "12", domain.WeightUnitKilogram), &sides, at); !errors.Is(err, domain.ErrPricingInputInvalid) {
		t.Fatalf("a package subject took the unit constructor: %v", err)
	}
	plan := mustAggregatePlan(t, domain.AggregationPerPackage, domain.PricingWeightActualOnly)
	evaluation := evaluate(t, "eval-bag-3", plan, unrouted)
	if evaluation.Status() != domain.EvaluationPending {
		t.Fatalf("unrouted bag: %s %v", evaluation.Status(), issueCodes(evaluation))
	}
	raw, err := domain.MarshalEvaluationSnapshot(evaluation)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	restored, err := domain.RehydrateEvaluationSnapshot(raw)
	if err != nil {
		t.Fatalf("rehydrate: %v", err)
	}
	if subject, ok := restored.Input().Subject(); !ok || subject.Kind() != domain.SubjectConsolidationUnit || subject.Reference() != "SYN-CU-2" {
		t.Fatalf("subject lost across the snapshot: %#v %v", subject, ok)
	}
}

// Covers: dox/decisions.md「袋子按一件计」——各件路线不重合时如实带上各条：去重排好，同一组路线不论各件先后都落成
// 同一份；只剩一条、已带一条路线、主体不是集运单元与发生项都不收；随后写一条路线就取代各条。各条随快照往返，且进摘要。
func TestMemberRoutesAreCarriedOnlyWhenTheyDoNotAgree(t *testing.T) {
	at := time.Date(2026, 8, 7, 10, 0, 0, 0, time.UTC)
	tenant := mustValue(t, domain.NewTenantID, "tenant-1")
	scope := mustValue(t, domain.NewPricingScopeID, "scope-1")
	bag, err := domain.NewConsolidationUnitPricingInputSnapshot(tenant, scope, consolidationUnitSubject(t, "SYN-CU-3"),
		weight(t, "3.2", domain.WeightUnitKilogram), nil, at)
	if err != nil {
		t.Fatalf("bag input: %v", err)
	}
	east, west := postalRoute(t, "200120", "018989"), postalRoute(t, "200000", "018989")
	carried, err := bag.WithMemberRoutes(east, west, east)
	if err != nil {
		t.Fatalf("member routes: %v", err)
	}
	if routes := carried.MemberRoutes(); len(routes) != 2 || routes[0] != west || routes[1] != east {
		t.Fatalf("member routes = %#v, want the two distinct routes in order", routes)
	}
	if _, err := bag.WithMemberRoutes(east, east); !errors.Is(err, domain.ErrPricingInputInvalid) {
		t.Fatalf("one distinct route taken as member routes: %v", err)
	}
	routed, err := bag.WithPostalRoute(east)
	if err != nil {
		t.Fatalf("route: %v", err)
	}
	if _, err := routed.WithMemberRoutes(east, west); !errors.Is(err, domain.ErrPricingInputInvalid) {
		t.Fatalf("member routes taken beside a route: %v", err)
	}
	if replaced, err := carried.WithPostalRoute(east); err != nil || len(replaced.MemberRoutes()) != 0 {
		t.Fatalf("a route did not replace the member routes: %v %#v", err, replaced.MemberRoutes())
	}
	parcel := syntheticInputForSubject(t, packageSubject(t, "pkg-1"), "5", "Z1")
	if _, err := parcel.WithMemberRoutes(east, west); !errors.Is(err, domain.ErrPricingInputInvalid) {
		t.Fatalf("a package input took member routes: %v", err)
	}

	plan := mustAggregatePlan(t, domain.AggregationPerPackage, domain.PricingWeightActualOnly)
	withRoutes := evaluate(t, "eval-bag-4", plan, carried)
	without := evaluate(t, "eval-bag-4", plan, bag)
	if withRoutes.SemanticDigest() == without.SemanticDigest() {
		t.Fatal("member routes left the semantic digest unchanged")
	}
	raw, err := domain.MarshalEvaluationSnapshot(withRoutes)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	restored, err := domain.RehydrateEvaluationSnapshot(raw)
	if err != nil {
		t.Fatalf("rehydrate: %v", err)
	}
	if routes := restored.Input().MemberRoutes(); len(routes) != 2 || routes[0] != west || routes[1] != east {
		t.Fatalf("member routes lost across the snapshot: %#v", routes)
	}
}
