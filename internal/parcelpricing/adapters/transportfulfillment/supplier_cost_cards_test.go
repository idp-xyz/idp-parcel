package transportfulfillment_test

import (
	"context"
	"reflect"
	"testing"
	"time"

	nrdomain "go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	nrports "go.idp.xyz/idp-parcel/internal/networkrouting/ports"
	adapter "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/transportfulfillment"
	ppdomain "go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	ppports "go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	tfdomain "go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	tfports "go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// 本文件证 BUY 选卡依据：请求上钉的协议卡只有一张就是它；约定几张时末端段认面单交易译出的约定卡、干线段认路由上段内那几腿
// 挂的约定卡；几件成员各指各的就不收窄。夹具全是合成串，证据只记 S。

const (
	scSupplier  = "SYN-SUPPLIER-01"
	scAgreement = "SYN-AGREEMENT-01/v2"
	scSegment   = "SYN-SEG-01"
)

var scAt = time.Date(2026, 12, 8, 10, 0, 0, 0, time.UTC)

type scMembers struct {
	members []string
	asked   *int
}

func (double scMembers) LoadMembers(_ context.Context, _ tfports.ChargeOccurrenceKey) (tfports.ChargeOccurrenceMembers, bool, error) {
	if double.asked != nil {
		*double.asked++
	}
	scope, _ := tfdomain.NewOccurrenceScopeReference(scSegment)
	result := tfports.ChargeOccurrenceMembers{Scope: scope, OccurredAt: scAt}
	for _, text := range double.members {
		member, _ := tfdomain.NewCarriedObjectReference(text)
		result.Members = append(result.Members, member)
	}
	return result, true, nil
}

// scActions 答段声明的服务动作；零值即段没声明。
type scActions struct{ action tfdomain.SegmentServiceAction }

func (double scActions) SegmentServiceAction(
	_ context.Context, _ tfdomain.TenantID, _ tfdomain.FulfillmentSegmentReference,
) (tfdomain.SegmentServiceAction, bool, error) {
	return double.action, double.action.Declared(), nil
}

type scEntries struct{ releasing, onward string }

func (double scEntries) LoadSegmentEntry(
	_ context.Context, _ tfdomain.TenantID, _ tfdomain.FulfillmentSegmentReference, _ tfdomain.CarriedObjectReference,
) (tfports.SegmentEntry, bool, error) {
	if double.releasing == "" {
		return tfports.SegmentEntry{}, false, nil
	}
	entry := tfports.SegmentEntry{HasReleasing: true}
	entry.Releasing, _ = tfdomain.NewNetworkNodeReference(double.releasing)
	if double.onward != "" {
		entry.Onward, _ = tfdomain.NewNetworkNodeReference(double.onward)
		entry.HasOnward = true
	}
	return entry, true, nil
}

type scLabels map[string][]psdomain.LabelTransaction

func (double scLabels) ListByCoveredParcel(_ context.Context, _ psdomain.TenantID, parcel psdomain.DeclaredParcelID) ([]psdomain.LabelTransaction, error) {
	return double[parcel.String()], nil
}

// scUnits 按对象答袋里装着哪几件；不在表里的对象不是集运单元。unresolved 里的袋答有认不出的实物。
type scUnits struct {
	parcels    map[string][]string
	unresolved map[string]bool
}

func (double scUnits) ParcelsInUnitAt(_ context.Context, _ string, object string, _ time.Time) (bool, []string, bool, error) {
	parcels, unit := double.parcels[object]
	return unit, parcels, double.unresolved[object], nil
}

// scEntryOf 只对进段的那件对象答交接节点，问别的对象答没有——证进段节点按袋子自己的交接取，不按袋里的包裹。
type scEntryOf struct{ object, releasing, onward string }

func (double scEntryOf) LoadSegmentEntry(
	ctx context.Context, tenant tfdomain.TenantID, segment tfdomain.FulfillmentSegmentReference, object tfdomain.CarriedObjectReference,
) (tfports.SegmentEntry, bool, error) {
	if object.String() != double.object {
		return tfports.SegmentEntry{}, false, nil
	}
	return scEntries{releasing: double.releasing, onward: double.onward}.LoadSegmentEntry(ctx, tenant, segment, object)
}

// scRoutesByParcel 按包裹答各自路由的腿。
type scRoutesByParcel map[string][]nrports.RouteLegCostCard

func (double scRoutesByParcel) LoadRouteLegCostCards(_ context.Context, _ nrdomain.TenantID, parcel nrdomain.DeclaredParcelID) ([]nrports.RouteLegCostCard, bool, error) {
	legs := double[parcel.String()]
	return legs, len(legs) > 0, nil
}

type scRoutes []nrports.RouteLegCostCard

func (double scRoutes) LoadRouteLegCostCards(_ context.Context, _ nrdomain.TenantID, _ nrdomain.DeclaredParcelID) ([]nrports.RouteLegCostCard, bool, error) {
	return double, len(double) > 0, nil
}

func scValue[T any](t *testing.T, build func(string) (T, error), raw string) T {
	t.Helper()
	value, err := build(raw)
	if err != nil {
		t.Fatalf("fixture %q: %v", raw, err)
	}
	return value
}

// scLabel 造一笔面单交易：provider 名下、译出 rate，accepted=false 时渠道答失败。
func scLabel(t *testing.T, id, parcel, provider, rate string, accepted bool) psdomain.LabelTransaction {
	t.Helper()
	declared := scValue(t, psdomain.NewDeclaredParcelID, parcel)
	transaction, err := psdomain.EstablishLabelTransaction(psdomain.EstablishLabelTransactionSpec{
		Tenant:                 scValue(t, psdomain.NewTenantID, "SYN-TENANT-01"),
		ID:                     scValue(t, psdomain.NewLabelTransactionID, id),
		CoveredParcels:         []psdomain.DeclaredParcelID{declared},
		ChannelAccount:         scValue(t, psdomain.NewChannelAccountReference, "SYN-ACCOUNT-01"),
		AccountHolder:          scValue(t, psdomain.NewChannelAccountHolderReference, provider),
		ServiceProvider:        scValue(t, psdomain.NewChannelServiceProviderReference, provider),
		SettlementCounterparty: scValue(t, psdomain.NewSettlementCounterpartyReference, provider),
		Contract:               scValue(t, psdomain.NewChannelContractReference, scAgreement),
		Rate:                   scValue(t, psdomain.NewChannelRateReference, rate),
		ResponsibilityBasis:    scValue(t, psdomain.NewResponsibilityBasisSnapshotReference, "SYN-BASIS-01"),
		EstablishedAt:          scAt,
	})
	if err != nil {
		t.Fatalf("establish %s: %v", id, err)
	}
	if transaction, err = transaction.SubmitToChannel(scAt.Add(time.Minute)); err != nil {
		t.Fatalf("submit %s: %v", id, err)
	}
	result := psdomain.LabelTransactionParcelResultSpec{Parcel: declared}
	outcome := psdomain.LabelTransactionFailed
	if accepted {
		result.Accepted = true
		result.Identifier = scValue(t, psdomain.NewChannelParcelIdentifier, "SYN-TRACK-"+id)
		outcome = psdomain.LabelTransactionSucceeded
	} else {
		result.Reason = scValue(t, psdomain.NewChannelResultReasonReference, "ADDRESS_REJECTED")
	}
	transaction, err = transaction.RecordChannelResult(psdomain.RecordChannelResultSpec{
		Outcome:       outcome,
		ParcelResults: []psdomain.LabelTransactionParcelResultSpec{result},
		ObservedAt:    scAt.Add(2 * time.Minute),
	})
	if err != nil {
		t.Fatalf("record result on %s: %v", id, err)
	}
	return transaction
}

func scLoad(t *testing.T, agreed []string, deps adapter.SupplierCostCardDeps) ppports.SupplierCostCards {
	t.Helper()
	view, err := adapter.NewSupplierCostCards(deps)
	if err != nil {
		t.Fatalf("new supplier cost cards: %v", err)
	}
	tenant := scValue(t, ppdomain.NewTenantID, "SYN-TENANT-01")
	cards, err := view.LoadSupplierCostCards(context.Background(), tenant, ppports.EligibleSourceReferences{
		Occurrence:        "SYN-OCC-01",
		OccurrenceVersion: "1",
		FeeItem:           "SYN-FEE-01",
		SupplierAgreement: scAgreement,
	}, agreed)
	if err != nil {
		t.Fatalf("load supplier cost cards: %v", err)
	}
	return cards
}

func TestASingleAgreedCardNeedsNoSegmentFacts(t *testing.T) {
	asked := 0
	cards := scLoad(t, []string{"SYN-PLAN-LH-01@v1"}, adapter.SupplierCostCardDeps{
		Members:  scMembers{members: []string{"SYN-PARCEL-01"}, asked: &asked},
		Segments: scActions{},
		Entries:  scEntries{},
		Labels:   scLabels{},
		Routes:   scRoutes{},
		Units:    scUnits{},
	})
	if !reflect.DeepEqual(cards.Among(), []string{"SYN-PLAN-LH-01@v1"}) || asked != 0 {
		t.Fatalf("among %v, members asked %d times; want the one agreed card and no member read", cards.Among(), asked)
	}
}

func TestALastMileSegmentTakesTheCardItsLabelTransactionTranslated(t *testing.T) {
	cards := scLoad(t, []string{"SYN-PLAN-LM-A@v1", "SYN-PLAN-LM-B@v1", "SYN-PLAN-LM-C@v1"}, adapter.SupplierCostCardDeps{
		Members:  scMembers{members: []string{"SYN-PARCEL-01"}},
		Segments: scActions{},
		Entries:  scEntries{},
		Labels: scLabels{"SYN-PARCEL-01": {
			scLabel(t, "SYN-LT-01", "SYN-PARCEL-01", scSupplier, "SYN-PLAN-LM-C/v1", false),
			scLabel(t, "SYN-LT-02", "SYN-PARCEL-01", "SYN-OTHER-PROVIDER", "SYN-PLAN-OTHER/v1", true),
			scLabel(t, "SYN-LT-03", "SYN-PARCEL-01", scSupplier, "SYN-PLAN-LM-B/v1", true),
		}},
		Routes: scRoutes{},
		Units:  scUnits{},
	})
	if cards.SegmentBasis != ppports.SegmentCardFromLabelTransaction || !reflect.DeepEqual(cards.Among(), []string{"SYN-PLAN-LM-B@v1"}) {
		t.Fatalf("basis %q among %v; want the agreed card of the label transaction that did not fail", cards.SegmentBasis, cards.Among())
	}
}

func TestATrunkSegmentTakesTheCardItsRouteLegsCarry(t *testing.T) {
	cards := scLoad(t, []string{"SYN-PLAN-TRUNK@v1", "SYN-PLAN-DELIVERY@v1"}, adapter.SupplierCostCardDeps{
		Members:  scMembers{members: []string{"SYN-PARCEL-01"}},
		Segments: scActions{},
		Entries:  scEntries{releasing: "SYN-NODE-A", onward: "SYN-NODE-C"},
		Labels:   scLabels{},
		Routes: scRoutes{
			{From: "SYN-NODE-A", To: "SYN-NODE-B", Plan: "SYN-PLAN-FEEDER/v1"},
			{From: "SYN-NODE-B", To: "SYN-NODE-C", Plan: "SYN-PLAN-TRUNK/v2"},
			{From: "SYN-NODE-C", To: "SYN-NODE-D", Plan: "SYN-PLAN-DELIVERY/v1"},
		},
		Units: scUnits{},
	})
	// 路由判断时挂的是干线卡 v2，协议钉的是 v1：段上的事实只回答是哪张卡，版本照协议。
	if cards.SegmentBasis != ppports.SegmentCardFromRouteLeg || !reflect.DeepEqual(cards.Among(), []string{"SYN-PLAN-TRUNK@v1"}) {
		t.Fatalf("basis %q among %v; want the agreed trunk card, the delivery leg lying past the segment", cards.SegmentBasis, cards.Among())
	}
}

// 同一家既跑干线又出这件包裹的末端面单，两张卡约定在同一份协议里：声明为节点间运输的段不看面单交易，按段内的腿收到干线卡；
// 同一件包裹在声明为末端派送、或没声明的段上，照旧认面单交易译出的那张。
func TestADeclaredLinehaulSegmentIgnoresTheParcelsLastMileLabel(t *testing.T) {
	agreed := []string{"SYN-PLAN-TRUNK@v1", "SYN-PLAN-DELIVERY@v1"}
	deps := func(action tfdomain.SegmentServiceAction) adapter.SupplierCostCardDeps {
		return adapter.SupplierCostCardDeps{
			Members:  scMembers{members: []string{"SYN-PARCEL-01"}},
			Segments: scActions{action: action},
			Entries:  scEntries{releasing: "SYN-NODE-A", onward: "SYN-NODE-C"},
			Labels:   scLabels{"SYN-PARCEL-01": {scLabel(t, "SYN-LT-01", "SYN-PARCEL-01", scSupplier, "SYN-PLAN-DELIVERY/v1", true)}},
			Routes: scRoutes{
				{From: "SYN-NODE-A", To: "SYN-NODE-C", Plan: "SYN-PLAN-TRUNK/v1"},
				{From: "SYN-NODE-C", To: "SYN-NODE-D", Plan: "SYN-PLAN-DELIVERY/v1"},
			},
			Units: scUnits{},
		}
	}
	trunk := scLoad(t, agreed, deps(tfdomain.SegmentServesLinehaul))
	if trunk.SegmentBasis != ppports.SegmentCardFromRouteLeg || !reflect.DeepEqual(trunk.Among(), []string{"SYN-PLAN-TRUNK@v1"}) {
		t.Fatalf("linehaul: basis %q among %v; want the trunk card the segment's legs carry, not the last-mile label's", trunk.SegmentBasis, trunk.Among())
	}
	for _, action := range []tfdomain.SegmentServiceAction{tfdomain.SegmentServesFinalDelivery, tfdomain.SegmentServiceActionUndeclared} {
		cards := scLoad(t, agreed, deps(action))
		if cards.SegmentBasis != ppports.SegmentCardFromLabelTransaction || !reflect.DeepEqual(cards.Among(), []string{"SYN-PLAN-DELIVERY@v1"}) {
			t.Fatalf("%q: basis %q among %v; want the card the label transaction translated", action, cards.SegmentBasis, cards.Among())
		}
	}
}

func TestMembersPointingAtDifferentCardsLeaveTheAgreedCardsWhole(t *testing.T) {
	agreed := []string{"SYN-PLAN-LM-A@v1", "SYN-PLAN-LM-B@v1"}
	cards := scLoad(t, agreed, adapter.SupplierCostCardDeps{
		Members:  scMembers{members: []string{"SYN-PARCEL-01", "SYN-PARCEL-02"}},
		Segments: scActions{},
		Entries:  scEntries{},
		Labels: scLabels{
			"SYN-PARCEL-01": {scLabel(t, "SYN-LT-01", "SYN-PARCEL-01", scSupplier, "SYN-PLAN-LM-A/v1", true)},
			"SYN-PARCEL-02": {scLabel(t, "SYN-LT-02", "SYN-PARCEL-02", scSupplier, "SYN-PLAN-LM-B/v1", true)},
		},
		Routes: scRoutes{},
		Units:  scUnits{},
	})
	if cards.Segment != "" || !reflect.DeepEqual(cards.Among(), agreed) {
		t.Fatalf("segment %q among %v; want no narrowing past the agreed cards", cards.Segment, cards.Among())
	}
}

func TestASegmentCardTheAgreementDoesNotNameLeavesTheAgreedCardsWhole(t *testing.T) {
	agreed := []string{"SYN-PLAN-LM-A@v1", "SYN-PLAN-LM-B@v1"}
	cards := ppports.SupplierCostCards{Agreed: agreed, Segment: "SYN-PLAN-LM-Z", SegmentBasis: ppports.SegmentCardFromLabelTransaction}
	if !reflect.DeepEqual(cards.Among(), agreed) {
		t.Fatalf("among %v; want the agreed cards whole", cards.Among())
	}
}

// 干线上走的是一只袋：袋子没有面单交易也没有路由，按发生那一刻展开成袋里的包裹，进段节点取袋子自己的交接、腿取各件的路由；
// 各件指向同一张干线卡就收窄到它。袋里有认不出的实物、或各件指向不同的卡，就不收窄。
func TestABaggedTrunkSegmentTakesTheCardTheRoutesOfItsParcelsCarry(t *testing.T) {
	agreed := []string{"SYN-PLAN-TRUNK@v1", "SYN-PLAN-DELIVERY@v1"}
	trunk := []nrports.RouteLegCostCard{
		{From: "SYN-NODE-A", To: "SYN-NODE-C", Plan: "SYN-PLAN-TRUNK/v2"},
		{From: "SYN-NODE-C", To: "SYN-NODE-D", Plan: "SYN-PLAN-DELIVERY/v1"},
	}
	deps := func(units scUnits, routes scRoutesByParcel) adapter.SupplierCostCardDeps {
		return adapter.SupplierCostCardDeps{
			Members:  scMembers{members: []string{"SYN-CU-01"}},
			Segments: scActions{},
			Entries:  scEntryOf{object: "SYN-CU-01", releasing: "SYN-NODE-A", onward: "SYN-NODE-C"},
			// 袋里的包裹各有一笔末端渠道的面单交易，译出的卡不在这份协议里，不该挡住按路由收窄。
			Labels: scLabels{"SYN-PARCEL-01": {scLabel(t, "SYN-LT-01", "SYN-PARCEL-01", "SYN-OTHER-PROVIDER", "SYN-PLAN-OTHER/v1", true)}},
			Routes: routes,
			Units:  units,
		}
	}
	bag := map[string][]string{"SYN-CU-01": {"SYN-PARCEL-01", "SYN-PARCEL-02"}}

	cards := scLoad(t, agreed, deps(scUnits{parcels: bag}, scRoutesByParcel{"SYN-PARCEL-01": trunk, "SYN-PARCEL-02": trunk}))
	if cards.SegmentBasis != ppports.SegmentCardFromRouteLeg || !reflect.DeepEqual(cards.Among(), []string{"SYN-PLAN-TRUNK@v1"}) {
		t.Fatalf("basis %q among %v; want the agreed trunk card both bagged parcels' routes carry", cards.SegmentBasis, cards.Among())
	}

	unresolved := scUnits{parcels: bag, unresolved: map[string]bool{"SYN-CU-01": true}}
	if cards := scLoad(t, agreed, deps(unresolved, scRoutesByParcel{"SYN-PARCEL-01": trunk, "SYN-PARCEL-02": trunk})); cards.Segment != "" {
		t.Fatalf("segment %q; want no narrowing while the bag holds goods nobody can name", cards.Segment)
	}

	apart := scRoutesByParcel{"SYN-PARCEL-01": trunk, "SYN-PARCEL-02": {{From: "SYN-NODE-A", To: "SYN-NODE-C", Plan: "SYN-PLAN-DELIVERY/v1"}}}
	if cards := scLoad(t, agreed, deps(scUnits{parcels: bag}, apart)); cards.Segment != "" || !reflect.DeepEqual(cards.Among(), agreed) {
		t.Fatalf("segment %q among %v; want the agreed cards whole when the bagged parcels point apart", cards.Segment, cards.Among())
	}
}
