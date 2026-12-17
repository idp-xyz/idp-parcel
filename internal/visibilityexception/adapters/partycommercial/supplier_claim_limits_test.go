package partycommercial_test

import (
	"context"
	"testing"

	pcdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	adapter "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/partycommercial"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
)

type agreementLiabilityDouble struct {
	liability pcdomain.SupplierLiability
	agreed    bool
}

func (double agreementLiabilityDouble) LoadSupplierAgreementLiability(
	context.Context, pcdomain.TenantID, pcdomain.CommercialVersionLabel,
) (pcdomain.SupplierLiability, bool, error) {
	return double.liability, double.agreed, nil
}

func limitValue[T any](t *testing.T, build func(string) (T, error), raw string) T {
	t.Helper()
	built, err := build(raw)
	if err != nil {
		t.Fatal(err)
	}
	return built
}

// Covers: 协议约定的每一种起算与每一种「做到哪一步算数」都译得出来，天数与时区照写；没写责任条款、没写这种损失的答没有。哪一天到期不在这里折。
func TestEverySupplierClaimLimitIsTranslated(t *testing.T) {
	tenant := limitValue(t, domain.NewTenantID, "tenant-1")
	agreement := limitValue(t, domain.NewLiabilityBasisReference, "SYN-AGREEMENT-1/v2")
	loss := limitValue(t, domain.NewClaimKindReference, "loss")
	for _, start := range []string{"SERVICE", "DELIVERY"} {
		for _, receipt := range []string{"SENT", "DELIVERED", "ACKNOWLEDGED"} {
			limit, err := pcdomain.SupplierClaimLimitOf("loss", start, 7, 60, "NATURAL-DAYS:Asia/Shanghai", receipt)
			if err != nil {
				t.Fatal(err)
			}
			liability, err := pcdomain.NewSupplierLiability([]pcdomain.SupplierClaimLimit{limit}, nil)
			if err != nil {
				t.Fatal(err)
			}
			view, err := adapter.NewSupplierClaimLimits(agreementLiabilityDouble{liability: liability, agreed: true})
			if err != nil {
				t.Fatal(err)
			}
			got, found, err := view.ClaimLimitFor(t.Context(), tenant, agreement, loss)
			if err != nil || !found || got.Start.String() != start || got.CountsWhen.String() != receipt || got.NoticeDays != 7 || got.ClaimDays != 60 ||
				got.Zone.String() != "Asia/Shanghai" {
				t.Errorf("%s/%s = %+v %v %v", start, receipt, got, found, err)
			}
			if _, found, err := view.ClaimLimitFor(t.Context(), tenant, agreement, limitValue(t, domain.NewClaimKindReference, "damage")); err != nil || found {
				t.Errorf("没写的那种损失 = %v %v", found, err)
			}
		}
	}
	view, err := adapter.NewSupplierClaimLimits(agreementLiabilityDouble{})
	if err != nil {
		t.Fatal(err)
	}
	if _, found, err := view.ClaimLimitFor(t.Context(), tenant, agreement, loss); err != nil || found {
		t.Fatalf("没写责任条款 = %v %v", found, err)
	}
}
