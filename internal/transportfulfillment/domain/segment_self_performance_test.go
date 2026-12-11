package domain_test

import (
	"errors"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
)

// 自营声明只对已成立的段、带依据与声明人成立；依据原话进摘要，声明人不进——另一位操作者原样重交仍是同一个决定。
func TestSelfPerformanceIsDeclaredOnAnEstablishedSegmentWithItsBasis(t *testing.T) {
	segment := adoptionSegment(t, "SYN-TENANT-01",
		adoptionParticipation{object: "SYN-PARCEL-01", basis: "TRANSPORT-HANDOVER/SYN-H-1/v1", enteredAt: time.Date(2026, 12, 1, 8, 0, 0, 0, time.UTC)})
	by := mustValue(t, domain.NewRegistrantReference, "https://id.syn.example#SYN-OPERATOR-01")

	declared, err := domain.DeclareSegmentSelfPerformance(segment, "SYN 本公司车队跑这一程", by)
	if err != nil {
		t.Fatalf("声明：%v", err)
	}
	if declared.Segment().String() != "SEG-TRUNK-1" || declared.Basis() != "SYN 本公司车队跑这一程" || declared.DeclaredBy() != by {
		t.Fatalf("声明 = %+v", declared)
	}

	for name, attempt := range map[string]func() error{
		"依据空白": func() error { _, err := domain.DeclareSegmentSelfPerformance(segment, "  ", by); return err },
		"没有声明人": func() error {
			_, err := domain.DeclareSegmentSelfPerformance(segment, "SYN 依据", domain.RegistrantReference{})
			return err
		},
		"段没成立": func() error {
			_, err := domain.DeclareSegmentSelfPerformance(domain.ActualFulfillmentSegment{}, "SYN 依据", by)
			return err
		},
	} {
		if err := attempt(); !errors.Is(err, domain.ErrInvalidSelfPerformance) {
			t.Fatalf("%s：err = %v", name, err)
		}
	}

	same, err := domain.CanonicalizeSegmentSelfPerformancePayload("SYN 本公司车队跑这一程")
	if err != nil {
		t.Fatal(err)
	}
	again, _ := domain.CanonicalizeSegmentSelfPerformancePayload("SYN 本公司车队跑这一程")
	other, _ := domain.CanonicalizeSegmentSelfPerformancePayload("SYN 另一句依据")
	if same != again || same == other {
		t.Fatalf("摘要只随依据变：%s %s %s", same, again, other)
	}
}

// 解除点名代次（从 1 数起）与解除人；重建门同样拒不成形的行。
func TestSelfPerformanceWithdrawalNamesTheGenerationAndWhoWithdrewIt(t *testing.T) {
	segment := adoptionSegment(t, "SYN-TENANT-01",
		adoptionParticipation{object: "SYN-PARCEL-01", basis: "TRANSPORT-HANDOVER/SYN-H-1/v1", enteredAt: time.Date(2026, 12, 1, 8, 0, 0, 0, time.UTC)})
	by := mustValue(t, domain.NewRegistrantReference, "https://id.syn.example#SYN-OPERATOR-01")
	declared, err := domain.DeclareSegmentSelfPerformance(segment, "SYN 依据", by)
	if err != nil {
		t.Fatal(err)
	}
	withdrawn, err := domain.WithdrawSegmentSelfPerformance(declared, 2, by)
	if err != nil || withdrawn.Generation() != 2 || withdrawn.Segment() != declared.Segment() || withdrawn.WithdrawnBy() != by {
		t.Fatalf("解除 = %+v / %v", withdrawn, err)
	}
	if _, err := domain.WithdrawSegmentSelfPerformance(declared, 0, by); !errors.Is(err, domain.ErrInvalidSelfPerformanceWithdrawal) {
		t.Fatalf("代次为零：err = %v", err)
	}
	if _, err := domain.RehydrateSegmentSelfPerformanceWithdrawal(declared.TenantID(), declared.Segment(), 1, domain.RegistrantReference{}); !errors.Is(err, domain.ErrInvalidSelfPerformanceWithdrawal) {
		t.Fatalf("解除人缺席的行：err = %v", err)
	}
	if _, err := domain.RehydrateSegmentSelfPerformance(domain.RehydrateSegmentSelfPerformanceSpec{
		TenantID: declared.TenantID(), Segment: declared.Segment(), Basis: "", DeclaredBy: by,
	}); !errors.Is(err, domain.ErrInvalidSelfPerformance) {
		t.Fatalf("依据空白的行：err = %v", err)
	}
}
