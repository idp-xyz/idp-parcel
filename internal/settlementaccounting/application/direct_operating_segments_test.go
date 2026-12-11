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

// Covers: dox/contexts/settlement-accounting.md「规则」直接成本那一条——几段各缺不同一样时，整件的原因先说没采用委托、再说没关段、
// 最后说发生项没形成，点名的段全列；面单渠道的包裹不读段。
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
		{Segment: "SEG-B", Commissioned: true},
		{Segment: "SEG-C"},
		{Segment: "SEG-D", Commissioned: true, Closed: true},
	}})
	if err := handler.AfterParcel(context.Background(), tenant, network); err != nil {
		t.Fatal(err)
	}
	want := []ports.SegmentGap{
		{Segment: "SEG-C", Reason: "SEGMENT_UNCOMMISSIONED"},
		{Segment: "SEG-B", Reason: "SEGMENT_OPEN"},
		{Segment: "SEG-A", Reason: "SEGMENT_COST_UNFORMED"},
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
