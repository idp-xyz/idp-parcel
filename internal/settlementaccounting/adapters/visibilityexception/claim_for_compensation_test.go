package visibilityexception_test

import (
	"context"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/visibilityexception"
	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	saports "go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
	vedomain "go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
)

type claimDouble struct{ claim *vedomain.ClaimItem }

func (double claimDouble) FindByBatchItem(
	context.Context, vedomain.TenantID, vedomain.ClaimBatchReference, vedomain.ClaimItemID,
) (*vedomain.ClaimItem, bool, error) {
	return double.claim, double.claim != nil, nil
}

func value[T any](t *testing.T, build func(string) (T, error), raw string) T {
	t.Helper()
	built, err := build(raw)
	if err != nil {
		t.Fatal(err)
	}
	return built
}

// Covers: 责任全部与部分成立都可以赔，不成立与认定不了各译各的，还没结论的是待定；没有单据号的索赔拿项标识当称呼。
func TestALiabilityConclusionIsTranslatedWithoutJudgingIt(t *testing.T) {
	at := time.Date(2026, 12, 10, 2, 0, 0, 0, time.UTC)
	claimed, err := sadomain.NewCompensatedClaim("SYN-BATCH-1", "SYN-ITEM-1")
	if err != nil {
		t.Fatal(err)
	}
	for conclusion, want := range map[vedomain.LiabilityConclusion]sadomain.ClaimLiability{
		0:                                      sadomain.ClaimLiabilityPending,
		vedomain.LiabilityFullyEstablished:     sadomain.ClaimLiabilityEstablished,
		vedomain.LiabilityPartiallyEstablished: sadomain.ClaimLiabilityEstablished,
		vedomain.LiabilityNotEstablished:       sadomain.ClaimLiabilityNotEstablished,
		vedomain.LiabilityUndeterminable:       sadomain.ClaimLiabilityUndeterminable,
	} {
		claim, err := vedomain.ReceiveClaimItem(vedomain.ClaimItemSpec{
			ID:          value(t, vedomain.NewClaimItemID, "SYN-ITEM-1"),
			Batch:       value(t, vedomain.NewClaimBatchReference, "SYN-BATCH-1"),
			Customer:    value(t, vedomain.NewCustomerAccountReference, "SYN-ACCOUNT-1"),
			Applicant:   value(t, vedomain.NewApplicantReference, "SYN-APPLICANT-1"),
			Contract:    value(t, vedomain.NewContractScopeReference, "SYN-CONTRACT-1"),
			Target:      value(t, vedomain.NewRequestScopeReference, "SYN-PARCEL-1"),
			Kind:        value(t, vedomain.NewClaimKindReference, "LOSS"),
			SubmittedAt: at,

			DocumentNumber: vedomain.DocumentNumberAbsentForUnconfiguredTimeZone(),
		})
		if err != nil {
			t.Fatal(err)
		}
		version := 0
		if conclusion != 0 {
			version = 1
			if err := claim.ScreenEligibility(vedomain.ClaimEligible, "SYN-BASIS", at.Add(time.Hour)); err != nil {
				t.Fatal(err)
			}
			if err := claim.ConcludeLiability(conclusion, at.Add(48*time.Hour), at.Add(2*time.Hour)); err != nil {
				t.Fatal(err)
			}
		}
		view, err := visibilityexception.NewClaimsForCompensation(claimDouble{claim: claim})
		if err != nil {
			t.Fatal(err)
		}
		got, found, err := view.LoadClaimForCompensation(t.Context(), value(t, sadomain.NewTenantID, "SYN-TENANT-1"), claimed)
		if err != nil || !found {
			t.Fatalf("%v：found %t err %v", conclusion, found, err)
		}
		if expected := (saports.ClaimForCompensation{
			Reference: "SYN-ITEM-1", Customer: "SYN-ACCOUNT-1", Kind: "LOSS", Target: "SYN-PARCEL-1", Liability: want, ConclusionVersion: version,
		}); got != expected {
			t.Errorf("%v = %+v，want %+v", conclusion, got, expected)
		}
	}
}

func TestAnAbsentClaimIsNotFound(t *testing.T) {
	claimed, err := sadomain.NewCompensatedClaim("SYN-BATCH-1", "SYN-ITEM-1")
	if err != nil {
		t.Fatal(err)
	}
	view, err := visibilityexception.NewClaimsForCompensation(claimDouble{})
	if err != nil {
		t.Fatal(err)
	}
	if _, found, err := view.LoadClaimForCompensation(t.Context(), value(t, sadomain.NewTenantID, "SYN-TENANT-1"), claimed); found || err != nil {
		t.Fatalf("没有这一项索赔：found %t err %v", found, err)
	}
}
