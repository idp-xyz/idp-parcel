package domain_test

import (
	"errors"
	"strings"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

// 本文件钉「规则包可以不绑合同」那一半：不绑合同的规则包是这个产品的默认，闭包在合同层零候选时回落到它。
// 规范化文档里合同那一键可缺——绑了合同的旧文档逐字节同前，已存摘要照旧成立（同 ADR-0376 决定三的写法）。

func productDefaultApplicability(t *testing.T) domain.RulePackageApplicability {
	t.Helper()
	interval, err := domain.NewEffectiveInterval(time.Date(2026, 10, 1, 0, 0, 0, 0, time.UTC), time.Time{})
	if err != nil {
		t.Fatalf("effective interval: %v", err)
	}
	applicability, err := domain.NewRulePackageApplicability(
		commercialValue(t, domain.NewCommercialObjectID, "product-1"),
		domain.CommercialObjectID{},
		commercialValue(t, domain.NewLegalEntityReference, "legal-1"),
		commercialValue(t, domain.NewCommercialScopeReference, "scope-1"),
		interval,
	)
	if err != nil {
		t.Fatalf("不绑合同的规则包被拒：%v", err)
	}
	return applicability
}

func TestARulePackageWithoutAContractIsTheProductDefault(t *testing.T) {
	applicability := productDefaultApplicability(t)
	if _, bound := applicability.BoundContract(); bound {
		t.Fatal("没绑合同却答绑了")
	}
	if contract, bound := canonicalApplicability(t, time.Time{}).BoundContract(); !bound || contract.String() != "contract-1" {
		t.Fatalf("绑了合同却读不回：%q %v", contract, bound)
	}
}

// 其余四维照旧必填：可缺的只有合同。
func TestOnlyTheContractMayBeLeftOutOfARulePackage(t *testing.T) {
	interval, err := domain.NewEffectiveInterval(time.Date(2026, 10, 1, 0, 0, 0, 0, time.UTC), time.Time{})
	if err != nil {
		t.Fatalf("effective interval: %v", err)
	}
	_, err = domain.NewRulePackageApplicability(
		domain.CommercialObjectID{}, domain.CommercialObjectID{},
		commercialValue(t, domain.NewLegalEntityReference, "legal-1"),
		commercialValue(t, domain.NewCommercialScopeReference, "scope-1"),
		interval,
	)
	if !errors.Is(err, domain.ErrInvalidRulePackageApplicability) {
		t.Fatalf("缺服务产品也放行了：err = %v", err)
	}
}

func TestAProductDefaultRulePackageLeavesTheContractKeyOutAndRehydrates(t *testing.T) {
	bound := canonicalRulePackage(t, fullRulePackageBody(t))
	if !strings.Contains(string(bound.Document()), `"contract":"contract-1"`) {
		t.Fatalf("绑了合同的文档变了形：%s", bound.Document())
	}

	body := fullRulePackageBody(t)
	body.Applicability = productDefaultApplicability(t)
	canonical := canonicalRulePackage(t, body)
	if strings.Contains(string(canonical.Document()), `"contract"`) {
		t.Fatalf("产品默认的文档写了合同一键：%s", canonical.Document())
	}
	if canonical.Digest() == bound.Digest() {
		t.Fatal("绑不绑合同摘要相同")
	}
	content, err := domain.RehydratePublicationContent(canonical.Canonicalization(), canonical.Document())
	if err != nil {
		t.Fatalf("rehydrate: %v", err)
	}
	if content.AcceptanceRulePackage == nil || content.AcceptanceRulePackage.Applicability != body.Applicability {
		t.Fatalf("rehydrated applicability = %#v", content.AcceptanceRulePackage)
	}
	recomputed, err := domain.CanonicalizePublicationContent(content)
	if err != nil {
		t.Fatalf("recanonicalize: %v", err)
	}
	if recomputed.Digest() != canonical.Digest() {
		t.Fatalf("rehydrated body digests to %s, column says %s", recomputed.Digest(), canonical.Digest())
	}
}
