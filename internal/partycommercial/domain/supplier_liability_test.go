package domain_test

import (
	"errors"
	"strings"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

func supplierClaimLimit(t *testing.T, claimKind, startsFrom string, noticeDays, claimDays int) domain.SupplierClaimLimit {
	t.Helper()
	limit, err := domain.SupplierClaimLimitOf(claimKind, startsFrom, noticeDays, claimDays, "NATURAL-DAYS:Asia/Shanghai", "SENT")
	if err != nil {
		t.Fatalf("claim limit: %v", err)
	}
	return limit
}

func supplierCompensation(t *testing.T, claimKind string, ratio int64) domain.ClaimCompensationRule {
	t.Helper()
	rule, err := domain.NewClaimCompensationRule(domain.ClaimCompensationTerms{
		Basis: domain.CompensateDeclaredValue, RatioBasisPoints: ratio, FreightRefundBasisPoints: 10_000,
	})
	if err != nil {
		t.Fatalf("compensation: %v", err)
	}
	if claimKind == "" {
		return rule
	}
	named, err := rule.ForClaimKind(commercialValue(t, domain.NewClaimKindReference, claimKind))
	if err != nil {
		t.Fatalf("compensation kind: %v", err)
	}
	return named
}

// 点名的行先于管全部类型的行；没点名、也没有总则的类型如实答没约定。
func TestSupplierLiabilityPrefersTheRowNamingTheClaimKind(t *testing.T) {
	liability, err := domain.NewSupplierLiability(
		[]domain.SupplierClaimLimit{supplierClaimLimit(t, "", "DELIVERY", 0, 30), supplierClaimLimit(t, "loss", "SERVICE", 7, 60)},
		[]domain.ClaimCompensationRule{supplierCompensation(t, "loss", 10_000)})
	if err != nil {
		t.Fatalf("liability: %v", err)
	}
	loss := commercialValue(t, domain.NewClaimKindReference, "loss")
	damage := commercialValue(t, domain.NewClaimKindReference, "damage")
	if limit, found := liability.LimitFor(loss); !found || limit.Terms().ClaimDays != 60 || limit.Terms().Start != domain.SupplierClaimFromService {
		t.Fatalf("丢失的期限 = %+v, %v", limit, found)
	}
	if limit, found := liability.LimitFor(damage); !found || limit.Terms().ClaimDays != 30 {
		t.Fatalf("破损没落到总则：%+v, %v", limit, found)
	}
	if _, found := liability.CompensationFor(loss); !found {
		t.Fatal("丢失赔多少没找到")
	}
	if _, found := liability.CompensationFor(damage); found {
		t.Fatal("破损没约定赔多少，却答了一行")
	}
	if rows := liability.Limits(); len(rows) != 2 || rows[0].Terms().ClaimDays != 30 {
		t.Fatalf("总则没排在最前：%+v", rows)
	}
}

// 立不住的行各有各的拒因；一行也没有、同一种类型两行都拒。
func TestSupplierLiabilityRefusals(t *testing.T) {
	limit := func(start string, notice, claim int, calendar, counts string) error {
		_, err := domain.SupplierClaimLimitOf("", start, notice, claim, calendar, counts)
		return err
	}
	const zone = "NATURAL-DAYS:Asia/Shanghai"
	for name, refused := range map[string]struct {
		err  error
		want error
	}{
		"不认识的起算":      {limit("PICKUP", 0, 30, zone, "SENT"), domain.ErrInvalidSupplierClaimLimit},
		"不认识的那一步":     {limit("DELIVERY", 0, 30, zone, "READ"), domain.ErrInvalidSupplierClaimLimit},
		"正式提出没写天数":    {limit("DELIVERY", 0, 0, zone, "SENT"), domain.ErrInvalidSupplierClaimLimit},
		"通知比正式提出还晚":   {limit("DELIVERY", 31, 30, zone, "SENT"), domain.ErrSupplierNoticeAfterClaim},
		"日历不是带时区的自然日": {limit("DELIVERY", 0, 30, "WORKDAYS", "SENT"), domain.ErrClaimDeadlineCalendarNotComputable},
	} {
		if !errors.Is(refused.err, refused.want) {
			t.Fatalf("%s：err = %v, want %v", name, refused.err, refused.want)
		}
	}
	if _, err := domain.NewSupplierLiability(nil, nil); !errors.Is(err, domain.ErrEmptySupplierLiability) {
		t.Fatalf("空的一节：err = %v", err)
	}
	twice := []domain.SupplierClaimLimit{supplierClaimLimit(t, "loss", "SERVICE", 0, 30), supplierClaimLimit(t, "loss", "DELIVERY", 0, 7)}
	if _, err := domain.NewSupplierLiability(twice, nil); !errors.Is(err, domain.ErrDuplicateSupplierLiabilityRow) {
		t.Fatalf("同一种类型两行期限：err = %v", err)
	}
	rules := []domain.ClaimCompensationRule{supplierCompensation(t, "", 10_000), supplierCompensation(t, "", 5_000)}
	if _, err := domain.NewSupplierLiability(nil, rules); !errors.Is(err, domain.ErrDuplicateSupplierLiabilityRow) {
		t.Fatalf("两行总则：err = %v", err)
	}
}

// 带责任条款的协议写成 PCC-5，没带的照旧；折回后再算同摘要，行的先后不进正文。
func TestSupplierAgreementWithLiabilityIsWrittenAsPCC5(t *testing.T) {
	build := func(limits ...domain.SupplierClaimLimit) domain.CanonicalPublicationContent {
		t.Helper()
		liability, err := domain.NewSupplierLiability(limits, []domain.ClaimCompensationRule{supplierCompensation(t, "", 10_000)})
		if err != nil {
			t.Fatalf("liability: %v", err)
		}
		body := supplierAgreementBody(t, "plan-buy-1", time.Time{})
		body.Liability = &liability
		return canonicalSupplierAgreement(t, body)
	}
	general, loss := supplierClaimLimit(t, "", "DELIVERY", 0, 30), supplierClaimLimit(t, "loss", "SERVICE", 7, 60)
	canonical := build(general, loss)
	if canonical.Canonicalization() != "PCC-5" || !strings.HasPrefix(canonical.Digest().String(), "PCC-5:") {
		t.Fatalf("canonicalization = %q, digest = %q", canonical.Canonicalization(), canonical.Digest())
	}
	if build(loss, general).Digest() != canonical.Digest() {
		t.Fatal("行的先后改了摘要")
	}
	if without := canonicalSupplierAgreement(t, supplierAgreementBody(t, "plan-buy-1", time.Time{})); without.Canonicalization() != "PCC-1" {
		t.Fatalf("没约定责任条款的协议换了写法：%q", without.Canonicalization())
	}
	content, err := domain.RehydratePublicationContent(canonical.Canonicalization(), canonical.Document())
	if err != nil {
		t.Fatalf("rehydrate: %v", err)
	}
	if content.SupplierAgreement.Liability == nil || len(content.SupplierAgreement.Liability.Limits()) != 2 {
		t.Fatalf("责任条款没有往返：%+v", content.SupplierAgreement)
	}
	again, err := domain.CanonicalizePublicationContent(content)
	if err != nil || again.Digest() != canonical.Digest() {
		t.Fatalf("round trip: %v vs %v, err %v", again.Digest(), canonical.Digest(), err)
	}
	if _, err := domain.RehydratePublicationContent("PCC-1", canonical.Document()); err == nil {
		t.Fatal("标成 PCC-1 的 PCC-5 文档不该折得回")
	}
}
