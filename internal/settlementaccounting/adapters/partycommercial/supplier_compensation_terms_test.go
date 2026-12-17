package partycommercial_test

import (
	"context"
	"testing"

	pcdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	adapter "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/partycommercial"
	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

type liabilityDouble struct {
	liability pcdomain.SupplierLiability
	agreed    bool
	asked     string
}

func (double *liabilityDouble) LoadSupplierAgreementLiability(
	_ context.Context, _ pcdomain.TenantID, agreement pcdomain.CommercialVersionLabel,
) (pcdomain.SupplierLiability, bool, error) {
	double.asked = agreement.String()
	return double.liability, double.agreed, nil
}

// Covers: 供应商怎么赔取出事那一次服务用的那一版协议，逐格译过来，规则版本就是那一版协议；没写责任条款、或没写这一种损失的，答没有。
func TestSupplierCompensationTermsComeFromTheAgreementOfTheService(t *testing.T) {
	rule, err := pcdomain.NewClaimCompensationRule(pcdomain.ClaimCompensationTerms{
		Basis: pcdomain.CompensateDeclaredValue, RatioBasisPoints: 8_000, Currency: pcValue(t, pcdomain.NewCurrencyCode, "USD"),
		ParcelCapMinor: 10_000, FreightRefundBasisPoints: 5_000,
	})
	if err != nil {
		t.Fatal(err)
	}
	lossOnly, err := rule.ForClaimKind(pcValue(t, pcdomain.NewClaimKindReference, "loss"))
	if err != nil {
		t.Fatal(err)
	}
	liability, err := pcdomain.NewSupplierLiability(nil, []pcdomain.ClaimCompensationRule{lossOnly})
	if err != nil {
		t.Fatal(err)
	}
	double := &liabilityDouble{liability: liability, agreed: true}
	view, err := adapter.NewSupplierCompensationTerms(double)
	if err != nil {
		t.Fatal(err)
	}
	tenant, err := sadomain.NewTenantID("tenant-1")
	if err != nil {
		t.Fatal(err)
	}
	terms, found, err := view.SupplierCompensationTermsFor(t.Context(), tenant, "SYN-AGREEMENT-1/v2", "loss")
	if err != nil || !found || double.asked != "SYN-AGREEMENT-1/v2" {
		t.Fatalf("取条款 = %v %v，问的 %s", found, err, double.asked)
	}
	if want := (sadomain.CompensationTerms{
		RuleVersion: "SYN-AGREEMENT-1/v2", Basis: sadomain.CompensateDeclaredValue, RatioBasisPoints: 8_000, Currency: "USD",
		ParcelCapMinor: 10_000, FreightRefundBasisPoints: 5_000,
	}); terms != want {
		t.Fatalf("译出来 = %+v\nwant %+v", terms, want)
	}
	if _, found, err := view.SupplierCompensationTermsFor(t.Context(), tenant, "SYN-AGREEMENT-1/v2", "damage"); err != nil || found {
		t.Fatalf("没写的那种损失 = %v %v", found, err)
	}
	double.agreed = false
	if _, found, err := view.SupplierCompensationTermsFor(t.Context(), tenant, "SYN-AGREEMENT-1/v1", "loss"); err != nil || found {
		t.Fatalf("没写责任条款的一版 = %v %v", found, err)
	}
}
