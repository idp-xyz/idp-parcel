package transportfulfillment_test

import (
	"context"
	"testing"

	adapter "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/transportfulfillment"
	ppdomain "go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	ppports "go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	tfdomain "go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	tfports "go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

const bagRef = "SYN-CU-01"

// unitMeasurementDouble 对任何集运单元都答同一份实测；零值即袋子没称过。
type unitMeasurementDouble struct {
	load adapter.ActualMeasurementLoad
	err  error
}

func (double unitMeasurementDouble) LoadUnitMeasurement(context.Context, ppdomain.TenantID, string) (adapter.ActualMeasurementLoad, error) {
	return double.load, double.err
}

// bagWeighed 是节点给袋子本身称的一条实测，外廓 60×40×40 CM。
func bagWeighed(t *testing.T, raw string) adapter.ActualMeasurementLoad {
	t.Helper()
	weight, err := ppdomain.NewWeightFromString(raw, ppdomain.WeightUnitKilogram)
	if err != nil {
		t.Fatal(err)
	}
	sides, err := ppdomain.NewDimensions(mustDecimal(t, "60"), mustDecimal(t, "40"), mustDecimal(t, "40"), ppdomain.LengthUnitCentimeter)
	if err != nil {
		t.Fatal(err)
	}
	return adapter.ActualMeasurementLoad{Found: true, Weight: weight, Dimensions: sides, Fact: factOf(t, ppdomain.ArtifactActualMeasurement, bagRef, "SYN-MEASURE-BAG")}
}

// bagScene 是一只袋子装着几件包裹：各件都申报了 2 KG，邮编由用例给。
type bagScene struct {
	members  tfports.ChargeOccurrenceMembers
	units    scUnits
	measured adapter.ActualMeasurementLoad
	postals  map[string]string
}

func (scene bagScene) resolver(t *testing.T) *adapter.Resolver {
	t.Helper()
	declared := map[string]psdomain.DeclaredMeasurementResolution{}
	addresses := map[string]psdomain.ShipmentAddressElements{}
	for parcel, postal := range scene.postals {
		declared[parcel] = declaredKGWithDimensions(t, "2", "20", "15", "10")
		addresses[parcel] = destinationPostal(t, postal)
	}
	resolver, err := adapter.NewResolver(adapter.ResolverDeps{
		Members:      &memberDouble{members: scene.members, found: true},
		Declared:     declaredByParcel{by: declared},
		Addresses:    addressByParcel{by: addresses},
		Units:        scene.units,
		UnitMeasured: unitMeasurementDouble{load: scene.measured},
	})
	if err != nil {
		t.Fatal(err)
	}
	return resolver
}

// answer 照实交回解析结果，不可得也不当测试失败：resolve 只收解析成功的那几条。
func answer(t *testing.T, resolver *adapter.Resolver) ppports.PricingInputResolution {
	t.Helper()
	resolved, err := resolver.ResolvePricingInput(context.Background(), inputQuery(t, ppdomain.PricingPurposeSupplierCost))
	if err != nil {
		t.Fatal(err)
	}
	return resolved
}

func bagOf(parcels ...string) scUnits {
	return scUnits{parcels: map[string][]string{bagRef: parcels}}
}

func occurrenceCarrying(t *testing.T, objects ...string) tfports.ChargeOccurrenceMembers {
	t.Helper()
	members := tfports.ChargeOccurrenceMembers{OccurredAt: inputAt}
	for _, object := range objects {
		reference, err := tfdomain.NewCarriedObjectReference(object)
		if err != nil {
			t.Fatal(err)
		}
		members.Members = append(members.Members, reference)
	}
	return members
}

// Covers: dox/decisions.md「袋子按一件计」——发生项恰为一只集运单元时，主体是那只单元，重量与外廓取节点给袋子本身称的
// 实测（不是内件申报之和 4 KG），邮编路线取袋里各件一致的那一套，事实带袋子的实测与各件的地址；业务时点是发生时刻。
func TestABagIsPricedAsOnePieceOnItsOwnWeighing(t *testing.T) {
	scene := bagScene{
		members:  membersOf(t, bagRef),
		units:    bagOf("SYN-PKG-01", "SYN-PKG-02"),
		measured: bagWeighed(t, "12.4"),
		postals:  map[string]string{"SYN-PKG-01": "018956", "SYN-PKG-02": "018956"},
	}
	resolved := resolve(t, scene.resolver(t), ppdomain.PricingPurposeSupplierCost)
	if resolved.Outcome != ppports.PricingInputResolved {
		t.Fatalf("outcome=%s missing=%v", resolved.Outcome, resolved.Missing)
	}
	input := resolved.Input
	if subject, _ := input.Subject(); subject.Kind() != ppdomain.SubjectConsolidationUnit || subject.Reference() != bagRef {
		t.Fatalf("主体 = %s %s，want 那只集运单元", subject.Kind(), subject.Reference())
	}
	if input.ActualWeight().Value().String() != "12.4" {
		t.Fatalf("实重 = %s，want 袋子自己称的 12.4", input.ActualWeight().Value())
	}
	if sides, present := input.Dimensions(); !present || sides.LongestSide().Value().String() != "60" {
		t.Fatalf("外廓 = %+v %v，want 袋子的 60×40×40", sides, present)
	}
	if route, present := input.PostalRoute(); !present || route.Destination() != "018956" {
		t.Fatalf("路线 = %+v %v", route, present)
	}
	assertFactVersion(t, input, ppdomain.ArtifactActualMeasurement, "SYN-MEASURE-BAG")
	addresses := 0
	for _, fact := range input.FactReferences() {
		if fact.Reference().Kind() == ppdomain.ArtifactAddressElements {
			addresses++
		}
	}
	if addresses != 2 || !input.BusinessAt().Equal(inputAt) {
		t.Fatalf("地址事实 %d 条、业务时点 %s，want 两件各一条、发生时刻", addresses, input.BusinessAt())
	}
}

// Covers: 袋子没称就不计——输入不可得并写明袋子还没称重量方，不拿袋里各件的申报凑一个重量；实测定不下照样不可得。
func TestABagThatWasNotWeighedIsUnavailableAndDoesNotSumItsParcels(t *testing.T) {
	scene := bagScene{
		members: membersOf(t, bagRef),
		units:   bagOf("SYN-PKG-01", "SYN-PKG-02"),
		postals: map[string]string{"SYN-PKG-01": "018956", "SYN-PKG-02": "018956"},
	}
	resolved := answer(t, scene.resolver(t))
	if resolved.Outcome != ppports.PricingInputUnavailable || !names(resolved.Missing, "has not been weighed") {
		t.Fatalf("outcome=%s missing=%v", resolved.Outcome, resolved.Missing)
	}
	scene.measured = adapter.ActualMeasurementLoad{Undetermined: "输入不可得：实测多于一条"}
	resolved = answer(t, scene.resolver(t))
	if resolved.Outcome != ppports.PricingInputUnavailable || !names(resolved.Missing, "实测多于一条") {
		t.Fatalf("outcome=%s missing=%v", resolved.Outcome, resolved.Missing)
	}
}

// Covers: 袋里各件去向不一时不挑一件——输入照样成立，不写路线也不写分区，各条路线如实带上，分区由补齐读数逐条解。
func TestABagWhoseParcelsGoDifferentWaysCarriesEachRoute(t *testing.T) {
	scene := bagScene{
		members:  membersOf(t, bagRef),
		units:    bagOf("SYN-PKG-01", "SYN-PKG-02"),
		measured: bagWeighed(t, "12.4"),
		postals:  map[string]string{"SYN-PKG-01": "018956", "SYN-PKG-02": "238001"},
	}
	resolved := resolve(t, scene.resolver(t), ppdomain.PricingPurposeSupplierCost)
	if resolved.Outcome != ppports.PricingInputResolved {
		t.Fatalf("outcome=%s missing=%v", resolved.Outcome, resolved.Missing)
	}
	if _, present := resolved.Input.PostalRoute(); present || resolved.Input.Zone() != "" {
		t.Fatal("袋里邮编不一致却挑了一条路线或写了分区")
	}
	routes := resolved.Input.MemberRoutes()
	if len(routes) != 2 || routes[0].Destination() != "018956" || routes[1].Destination() != "238001" {
		t.Fatalf("各件路线 = %#v，要两条都带上", routes)
	}
}

// Covers: 袋里有认不出是哪件包裹的实物时，谁也不知道还有哪条路线，输入不可得；发生那一刻袋子是空的同样不可得。
func TestABagWithAnUnidentifiedItemOrNoParcelIsUnavailable(t *testing.T) {
	unresolved := bagOf("SYN-PKG-01")
	unresolved.unresolved = map[string]bool{bagRef: true}
	scene := bagScene{
		members:  membersOf(t, bagRef),
		units:    unresolved,
		measured: bagWeighed(t, "12.4"),
		postals:  map[string]string{"SYN-PKG-01": "018956"},
	}
	resolved := answer(t, scene.resolver(t))
	if resolved.Outcome != ppports.PricingInputUnavailable || !names(resolved.Missing, "not yet identified") {
		t.Fatalf("outcome=%s missing=%v", resolved.Outcome, resolved.Missing)
	}
	scene.units = bagOf()
	resolved = answer(t, scene.resolver(t))
	if resolved.Outcome != ppports.PricingInputUnavailable || !names(resolved.Missing, "held no parcel") {
		t.Fatalf("outcome=%s missing=%v", resolved.Outcome, resolved.Missing)
	}
}

// Covers: 逐委托的采购卡上，一笔发生项拉着一只袋子和一件散件时，袋子在聚合清单上也按一件计：清单两件，合计实重是袋子的
// 实测加散件的申报；各件路线一致才写进快照。逐包裹的卡遇到这样的多件仍答输入不可得。
func TestABagAmongMembersOfAPerShipmentCardCountsAsOnePiece(t *testing.T) {
	scene := bagScene{
		members:  occurrenceCarrying(t, bagRef, "SYN-PKG-03"),
		units:    bagOf("SYN-PKG-01", "SYN-PKG-02"),
		measured: bagWeighed(t, "12.4"),
		postals:  map[string]string{"SYN-PKG-01": "018956", "SYN-PKG-02": "018956", "SYN-PKG-03": "018956"},
	}
	resolved := resolveAt(t, scene.resolver(t), ppdomain.AggregationPerShipment, inputAt)
	members, ok := resolved.Input.Members()
	if !ok || members.Count() != 2 || resolved.Input.ActualWeight().Value().String() != "14.4" {
		t.Fatalf("清单 %v 件 %d、合计实重 %s，want 两件 14.4", ok, members.Count(), resolved.Input.ActualWeight().Value())
	}
	if subject, _ := resolved.Input.Subject(); subject.Kind() != ppdomain.SubjectTransportChargeOccurrence {
		t.Fatalf("主体 = %s", subject.Kind())
	}
	if _, present := resolved.Input.PostalRoute(); !present {
		t.Fatal("各件路线一致却没写进快照")
	}
	perPackage, err := scene.resolver(t).ResolvePricingInput(context.Background(), queryWith(t, ppdomain.AggregationPerPackage, inputAt))
	if err != nil {
		t.Fatal(err)
	}
	if perPackage.Outcome != ppports.PricingInputUnavailable {
		t.Fatalf("逐包裹的卡遇到多件 outcome=%s", perPackage.Outcome)
	}
}
