package transportfulfillment_test

import (
	"context"
	"testing"
	"time"

	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	tfdomain "go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
)

type segmentRederiveDouble struct {
	requested []string
}

func (double *segmentRederiveDouble) RequestSegmentRederive(_ context.Context, tenant sadomain.TenantID, segment string, _ time.Time) error {
	double.requested = append(double.requested, tenant.String()+"/"+segment)
	return nil
}

// segmentOccurrence 是一段实际履约形成的发生项：事实依据就是它的范围那一段。
func segmentOccurrence(t *testing.T) tfdomain.TransportChargeOccurrence {
	t.Helper()
	segment := must[tfdomain.FulfillmentSegmentReference](t)(tfdomain.NewFulfillmentSegmentReference("SYN-SEGMENT-SZX-SIN-01"))
	return must[tfdomain.TransportChargeOccurrence](t)(tfdomain.FormTransportChargeOccurrence(tfdomain.TransportChargeOccurrenceSpec{
		TenantID:    must[tfdomain.TenantID](t)(tfdomain.NewTenantID("SYN-TENANT-01")),
		Occurrence:  must[tfdomain.ChargeOccurrenceReference](t)(tfdomain.NewChargeOccurrenceReference("SYN-OCC-SEGMENT-01")),
		Journey:     must[tfdomain.JourneyReference](t)(tfdomain.NewJourneyReference("SYN-JRN-SYN-PARCEL-01")),
		LegalEntity: must[tfdomain.ProcurementLegalEntityReference](t)(tfdomain.NewProcurementLegalEntityReference("SYN-LE-01")),
		Provider:    must[tfdomain.ServiceProviderReference](t)(tfdomain.NewServiceProviderReference("SYN-PARTY-CARRIER-TRUNK-01")),
		Agreement:   must[tfdomain.AgreementSnapshotReference](t)(tfdomain.NewAgreementSnapshotReference("SYN-SUPPLIER-TRUNK-CN-SG-01/v1")),
		Reason:      tfdomain.ActualFulfillmentOccurrence,
		FactBasis:   must[tfdomain.OccurrenceBasisReference](t)(tfdomain.ActualFulfillmentBasis(segment)),
		Scope:       must[tfdomain.OccurrenceScopeReference](t)(tfdomain.SegmentOccurrenceScope(segment)),
		Members:     []tfdomain.CarriedObjectReference{must[tfdomain.CarriedObjectReference](t)(tfdomain.NewCarriedObjectReference("SYN-PARCEL-01"))},
		Quantity:    1,
		Unit:        must[tfdomain.QuantityUnitReference](t)(tfdomain.NewQuantityUnitReference("SEGMENT")),
		OccurredAt:  occurredAt,
		Validity:    must[tfdomain.OccurrenceValidityVersion](t)(tfdomain.NewOccurrenceValidityVersion("V1")),
		Condition: must[tfdomain.OccurrenceCondition](t)(tfdomain.NewAssertedOccurrenceCondition(
			must[tfdomain.RegistrantReference](t)(tfdomain.NewRegistrantReference("https://dex.syn.example#SYN-OPERATOR-CONFIG-01")),
			"SYN 断言：干线协议 v1 的实际履约条件已满足")),
	}))
}

// Covers: dox/contexts/settlement-accounting.md「规则」直接成本那一条——一段的实际履约发生项形成、采购评价发起之后，同一笔记下按段
// 重算走过那一段的包裹；不挂在段上的发生项不记。
func TestAFormedSegmentOccurrenceRequestsARederiveOfItsSegment(t *testing.T) {
	for name, testCase := range map[string]struct {
		occurrence tfdomain.TransportChargeOccurrence
		want       []string
	}{
		"实际履约":  {segmentOccurrence(t), []string{"SYN-TENANT-01/SYN-SEGMENT-SZX-SIN-01"}},
		"不挂在段上": {trunkOccurrence(t), nil},
	} {
		trigger, _ := realTrigger(t, triggerViewDouble{feeItem: "SYN-FEE-ITEM-TRUNK-COST-01"}, scopeViewDouble{found: true})
		rederive := &segmentRederiveDouble{}
		processing := newAdapter(t, sourceWith(testCase.occurrence), trigger).WithSegmentRederive(rederive, fixedClock{})
		if err := processing.HandleFormedChargeOccurrence(t.Context(), formedOf(testCase.occurrence)); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if len(rederive.requested) != len(testCase.want) || (len(testCase.want) == 1 && rederive.requested[0] != testCase.want[0]) {
			t.Fatalf("%s: 记下 %v，want %v", name, rederive.requested, testCase.want)
		}
	}
}
