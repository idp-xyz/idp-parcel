package application_test

import (
	"context"
	"reflect"
	"testing"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

type parcelSegmentsDouble struct {
	segments []ports.ParcelSegment
}

func (double parcelSegmentsDouble) SegmentsOfParcel(context.Context, domain.TenantID, domain.ParcelReference) ([]ports.ParcelSegment, error) {
	return double.segments, nil
}

func (double parcelSegmentsDouble) ParcelsOfSegment(context.Context, domain.TenantID, string) ([]domain.ParcelReference, error) {
	return nil, nil
}

// Covers: dox/contexts/settlement-accounting.md「规则」直接成本那一条——几段各缺不同一样时，整件的原因先说要人做的、等系统算完的在最后，
// 点名的段全列；段没关但这一件离了段、运费有了答复，不算缺；面单渠道的包裹不读段。
func TestSegmentGapsNameEverySegmentAndLeadWithTheEarliestFix(t *testing.T) {
	tenant := directTenant(t)
	network := directParcel(t, "parcel-network")
	label := directParcel(t, "parcel-label")
	sides := ports.ParcelDirectFacts{
		Finalized:     true,
		Estimates:     []ports.DirectAmount{{Source: "charge-1", Currency: "CNY", AmountMinor: 6900}},
		ExpectedCosts: []ports.DirectAmount{{Source: "cost-1", Currency: "CNY", AmountMinor: 2475}},
	}
	networkFacts, labelFacts := sides, sides
	networkFacts.ServiceForm, labelFacts.ServiceForm = ports.ServiceFormNetworkService, ports.ServiceFormLabelChannel
	facts := &directFacts{byParcel: map[string]ports.ParcelDirectFacts{network.String(): networkFacts, label.String(): labelFacts}}
	handler, results, dispositions := directHandler(t, facts, true, false)
	handler.WithSegments(parcelSegmentsDouble{segments: []ports.ParcelSegment{
		{Segment: "SEG-A", Commissioned: true, Closed: true, CostUnformed: true},
		{Segment: "SEG-B", Commissioned: true, CostNotAsked: true},
		{Segment: "SEG-C", NotLeft: true},
		{Segment: "SEG-D", Commissioned: true},
		{Segment: "SEG-E", Commissioned: true, Closed: true, CostPending: true},
		{Segment: "SEG-F", Commissioned: true, NotLeft: true, CostNotAsked: true},
		{Segment: "SEG-G", Commissioned: true, Closed: true, CostNotAsked: true},
	}})
	if err := handler.AfterParcel(context.Background(), tenant, network); err != nil {
		t.Fatal(err)
	}
	want := []ports.SegmentGap{
		{Segment: "SEG-C", Reason: "SEGMENT_UNCOMMISSIONED"},
		{Segment: "SEG-F", Reason: "SEGMENT_NOT_LEFT"},
		{Segment: "SEG-B", Reason: "SEGMENT_OPEN"},
		{Segment: "SEG-A", Reason: "SEGMENT_COST_UNFORMED"},
		{Segment: "SEG-E", Reason: "SEGMENT_COST_PENDING"},
	}
	if dispositions.saved != application.DirectOperatingIncompleteCost.String() ||
		dispositions.reasons[domain.EstimatedBasis] != "SEGMENT_UNCOMMISSIONED" || !reflect.DeepEqual(dispositions.segments, want) {
		t.Fatalf("答案 = %s/%s %+v", dispositions.saved, dispositions.reasons[domain.EstimatedBasis], dispositions.segments)
	}
	if results.saves != 0 {
		t.Fatalf("段到不了成本时不应出毛利，saves=%d", results.saves)
	}
	if err := handler.AfterParcel(context.Background(), tenant, label); err != nil {
		t.Fatal(err)
	}
	if results.saves != 1 {
		t.Fatalf("面单渠道照旧出毛利，saves=%d", results.saves)
	}
}

// 声明了本公司自营的段有了说法，不答没采用委托；这一件还在段上答没离段，离了就算，不等关段，也不看运费有没有答复——自营没有供应商成本。
// 它与采用了委托、运费有了答复的段一起走过的网络服务包裹出毛利。
func TestASelfPerformedSegmentCountsOnceTheParcelHasLeftIt(t *testing.T) {
	tenant := directTenant(t)
	network := directParcel(t, "parcel-network")
	facts := ports.ParcelDirectFacts{
		Finalized:     true,
		ServiceForm:   ports.ServiceFormNetworkService,
		Estimates:     []ports.DirectAmount{{Source: "charge-1", Currency: "CNY", AmountMinor: 6900}},
		ExpectedCosts: []ports.DirectAmount{{Source: "cost-1", Currency: "CNY", AmountMinor: 2475}},
	}
	aboard, results, dispositions := directHandler(t, &directFacts{byParcel: map[string]ports.ParcelDirectFacts{network.String(): facts}}, true, false)
	aboard.WithSegments(parcelSegmentsDouble{segments: []ports.ParcelSegment{
		{Segment: "SEG-PICKUP", SelfPerformed: true, NotLeft: true},
		{Segment: "SEG-TRUNK", Commissioned: true},
	}})
	if err := aboard.AfterParcel(context.Background(), tenant, network); err != nil {
		t.Fatal(err)
	}
	want := []ports.SegmentGap{{Segment: "SEG-PICKUP", Reason: "SEGMENT_NOT_LEFT"}}
	if dispositions.reasons[domain.EstimatedBasis] != "SEGMENT_NOT_LEFT" || !reflect.DeepEqual(dispositions.segments, want) || results.saves != 0 {
		t.Fatalf("还在自营段上 = %s %+v，saves=%d", dispositions.reasons[domain.EstimatedBasis], dispositions.segments, results.saves)
	}

	left, results, _ := directHandler(t, &directFacts{byParcel: map[string]ports.ParcelDirectFacts{network.String(): facts}}, true, false)
	left.WithSegments(parcelSegmentsDouble{segments: []ports.ParcelSegment{
		{Segment: "SEG-PICKUP", SelfPerformed: true, CostNotAsked: true, CostUnformed: true},
		{Segment: "SEG-TRUNK", Commissioned: true},
	}})
	if err := left.AfterParcel(context.Background(), tenant, network); err != nil {
		t.Fatal(err)
	}
	if results.saves != 1 {
		t.Fatalf("离了自营段、干线运费有了答复，应出毛利，saves=%d", results.saves)
	}
}

// 段段都声明了本公司自营的网络服务包裹没有供应商一侧：毛利就是客户一侧，不答判不出。有一段采用了委托，供应商一侧没到就还是缺。
func TestAParcelWalkedOnlyOnSelfPerformedSegmentsHasItsCustomerSideAsMargin(t *testing.T) {
	tenant := directTenant(t)
	network := directParcel(t, "parcel-network")
	facts := ports.ParcelDirectFacts{
		Finalized:   true,
		ServiceForm: ports.ServiceFormNetworkService,
		Estimates:   []ports.DirectAmount{{Source: "charge-1", Currency: "CNY", AmountMinor: 6900}},
		Receivables: []ports.DirectAmount{{Source: "charge-1", Currency: "CNY", AmountMinor: 6900}},
	}
	selfRun, results, dispositions := directHandler(t, &directFacts{byParcel: map[string]ports.ParcelDirectFacts{network.String(): facts}}, true, true)
	selfRun.WithSegments(parcelSegmentsDouble{segments: []ports.ParcelSegment{
		{Segment: "SEG-PICKUP", SelfPerformed: true},
		{Segment: "SEG-LAST-MILE", SelfPerformed: true},
	}})
	if err := selfRun.AfterParcel(context.Background(), tenant, network); err != nil {
		t.Fatal(err)
	}
	if results.saves != 2 || dispositions.saved != "" {
		t.Fatalf("段段自营应两种口径都出毛利，saves=%d disposition=%s", results.saves, dispositions.saved)
	}
	for key, record := range results.records {
		if _, margin := record.Result.Margin(); margin != 6900 || len(record.Result.Components()) != 1 {
			t.Fatalf("%s 的毛利应是客户一侧 6900、组成只有一项：%d / %d", key, margin, len(record.Result.Components()))
		}
	}

	mixed, results, dispositions := directHandler(t, &directFacts{byParcel: map[string]ports.ParcelDirectFacts{network.String(): facts}}, true, false)
	mixed.WithSegments(parcelSegmentsDouble{segments: []ports.ParcelSegment{
		{Segment: "SEG-PICKUP", SelfPerformed: true},
		{Segment: "SEG-TRUNK", Commissioned: true},
	}})
	if err := mixed.AfterParcel(context.Background(), tenant, network); err != nil {
		t.Fatal(err)
	}
	if results.saves != 0 || dispositions.reasons[domain.EstimatedBasis] != string(application.DirectReasonSupplierSideMissing) {
		t.Fatalf("有一段采用了委托、供应商一侧没到应判不出，saves=%d reason=%s", results.saves, dispositions.reasons[domain.EstimatedBasis])
	}
}
