package domain_test

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

func declaredValueTerms(t *testing.T) domain.ClaimCompensationTerms {
	t.Helper()
	return domain.ClaimCompensationTerms{
		Basis: domain.CompensateDeclaredValue, RatioBasisPoints: 10_000,
		Currency: commercialValue(t, domain.NewCurrencyCode, "USD"), ParcelCapMinor: 10_000, KilogramCapMinor: 2_000,
		FreightRefundBasisPoints: 10_000,
	}
}

// 赔货值的行要说清赔几成，有免赔或上限就要说是哪种币；不赔货值的行不带这些数。「不赔货值也不退运费」是合同里会写的一句话，
// 立得住；它与没有这一行不同。
func TestAClaimCompensationRuleSaysOnlyWhatCanBeComputed(t *testing.T) {
	usd := commercialValue(t, domain.NewCurrencyCode, "USD")
	for name, terms := range map[string]domain.ClaimCompensationTerms{
		"按申报价值，带两种上限": declaredValueTerms(t),
		"按货值证明，没有上限":  {Basis: domain.CompensateProvenValue, RatioBasisPoints: 8_000},
		"只退运费":        {Basis: domain.CompensateNoGoodsValue, FreightRefundBasisPoints: 5_000},
		"明说不赔":        {Basis: domain.CompensateNoGoodsValue},
	} {
		if _, err := domain.NewClaimCompensationRule(terms); err != nil {
			t.Fatalf("%s 立不住：%v", name, err)
		}
	}
	for name, refused := range map[string]struct {
		terms domain.ClaimCompensationTerms
		want  error
	}{
		"没说按什么价值":     {domain.ClaimCompensationTerms{RatioBasisPoints: 10_000}, domain.ErrInvalidClaimCompensationRule},
		"赔货值却没有比例":    {domain.ClaimCompensationTerms{Basis: domain.CompensateDeclaredValue}, domain.ErrInvalidClaimCompensationRule},
		"比例超过全额":      {domain.ClaimCompensationTerms{Basis: domain.CompensateDeclaredValue, RatioBasisPoints: 10_001}, domain.ErrInvalidClaimCompensationRule},
		"退运费超过全额":     {domain.ClaimCompensationTerms{Basis: domain.CompensateNoGoodsValue, FreightRefundBasisPoints: 10_001}, domain.ErrInvalidClaimCompensationRule},
		"负数上限":        {domain.ClaimCompensationTerms{Basis: domain.CompensateDeclaredValue, RatioBasisPoints: 1, Currency: usd, ParcelCapMinor: -1}, domain.ErrInvalidClaimCompensationRule},
		"有上限没币种":      {domain.ClaimCompensationTerms{Basis: domain.CompensateDeclaredValue, RatioBasisPoints: 1, ParcelCapMinor: 100}, domain.ErrClaimCompensationCurrencyMismatch},
		"有币种没有一项金额":   {domain.ClaimCompensationTerms{Basis: domain.CompensateDeclaredValue, RatioBasisPoints: 1, Currency: usd}, domain.ErrClaimCompensationCurrencyMismatch},
		"不赔货值却写了比例":   {domain.ClaimCompensationTerms{Basis: domain.CompensateNoGoodsValue, RatioBasisPoints: 1}, domain.ErrClaimCompensationGoodsTermsWithoutBasis},
		"不赔货值却写了每件上限": {domain.ClaimCompensationTerms{Basis: domain.CompensateNoGoodsValue, Currency: usd, ParcelCapMinor: 1}, domain.ErrClaimCompensationGoodsTermsWithoutBasis},
	} {
		if _, err := domain.NewClaimCompensationRule(refused.terms); !errors.Is(err, refused.want) {
			t.Fatalf("%s：err = %v, want %v", name, err, refused.want)
		}
	}
}

// 管全部类型的一行与点名某一种的一行并存；同一种类型两行答不出该按哪条，整版拒。点名查不到时不替调用方退回管全部类型的那一行。
func TestClaimCompensationsAreFiledByClaimKind(t *testing.T) {
	loss := commercialValue(t, domain.NewClaimKindReference, synLoss)
	general, err := domain.NewClaimCompensationRule(declaredValueTerms(t))
	if err != nil {
		t.Fatalf("管全部类型的一行：%v", err)
	}
	refundOnly, err := domain.NewClaimCompensationRule(domain.ClaimCompensationTerms{Basis: domain.CompensateNoGoodsValue, FreightRefundBasisPoints: 10_000})
	if err != nil {
		t.Fatalf("只退运费的一行：%v", err)
	}
	forLoss, err := refundOnly.ForClaimKind(loss)
	if err != nil {
		t.Fatalf("点名丢件：%v", err)
	}
	newRule := func(rows ...domain.ClaimCompensationRule) (domain.CustomerServiceRuleVersion, error) {
		return domain.NewCustomerServiceRuleVersion(
			effectiveVersionOfKind(t, domain.CustomerServiceRuleObject, "csr-compensation"),
			domain.CustomerServiceRuleAppliesToServiceProduct(commercialValue(t, domain.NewCommercialObjectID, "product-1")),
			commercialValue(t, domain.NewPartyID, "operator-1"),
			commercialValue(t, domain.NewCommercialScopeReference, "scope-a"),
			nil, nil, rows...,
		)
	}
	rule, err := newRule(forLoss, general)
	if err != nil {
		t.Fatalf("只带赔付两行的规则版本：%v", err)
	}
	if got, found := rule.ClaimCompensationForAll(); !found || got.Terms().ParcelCapMinor != 10_000 {
		t.Fatalf("管全部类型的那一行 = %#v found=%v", got, found)
	}
	if got, found := rule.ClaimCompensationNaming(loss); !found || got.Terms().Basis != domain.CompensateNoGoodsValue {
		t.Fatalf("点名丢件的那一行 = %#v found=%v", got, found)
	}
	if _, found := rule.ClaimCompensationNaming(commercialValue(t, domain.NewClaimKindReference, synDamageKind)); found {
		t.Fatal("没点名破损，却答出了一行")
	}
	if ordered := rule.ClaimCompensations(); len(ordered) != 2 || ordered[0] != general || ordered[1] != forLoss {
		t.Fatalf("顺序 = %#v，want 管全部类型的在前", ordered)
	}
	if _, err := newRule(forLoss, forLoss); !errors.Is(err, domain.ErrDuplicateCustomerServiceRuleItem) {
		t.Fatalf("同一种索赔类型两行立住了：%v", err)
	}
	if _, err := newRule(domain.ClaimCompensationRule{}); !errors.Is(err, domain.ErrInvalidClaimCompensationRule) {
		t.Fatalf("零值行立住了：%v", err)
	}
}

// 没写赔付的正文折出来的文档里没有这个键：有这一项之前发布的版本摘要因此照旧对得上。写了的逐格进文档、折得回同一份正文。
func TestClaimCompensationsJoinTheCanonicalDocumentOnlyWhenPresent(t *testing.T) {
	deadlines := []domain.ClaimDeadlineRule{claimDeadline(t, domain.FirstClaimDeadline, synDelivered, 14, synShanghai)}
	without := canonicalServiceRule(t, serviceRuleBody(t, "product-1", deadlines, nil))
	if strings.Contains(string(without.Document()), "claimCompensations") {
		t.Fatalf("没写赔付的正文多了一个键：%s", without.Document())
	}

	general, err := domain.NewClaimCompensationRule(declaredValueTerms(t))
	if err != nil {
		t.Fatalf("赔付行：%v", err)
	}
	waived, err := domain.NewClaimCompensationRule(domain.ClaimCompensationTerms{Basis: domain.CompensateNoGoodsValue})
	if err != nil {
		t.Fatalf("明说不赔的行：%v", err)
	}
	delay, err := waived.ForClaimKind(commercialValue(t, domain.NewClaimKindReference, "SYN-DELAY"))
	if err != nil {
		t.Fatalf("点名延误：%v", err)
	}
	body := serviceRuleBody(t, "product-1", deadlines, nil)
	body.Compensations = []domain.ClaimCompensationRule{delay, general}
	with := canonicalServiceRule(t, body)
	if with.Digest() == without.Digest() {
		t.Fatal("加了赔付规则摘要没变")
	}
	var document struct {
		Rule struct {
			Compensations []map[string]any `json:"claimCompensations"`
		} `json:"customerServiceRule"`
	}
	if err := json.Unmarshal(with.Document(), &document); err != nil {
		t.Fatalf("文档：%v", err)
	}
	rows := document.Rule.Compensations
	if len(rows) != 2 || rows[0]["basis"] != "DECLARED_VALUE" || rows[0]["currency"] != "USD" || rows[0]["parcelCapMinor"] != float64(10_000) ||
		rows[1]["claimKind"] != "SYN-DELAY" || rows[1]["freightRefundBasisPoints"] != float64(0) {
		t.Fatalf("赔付行 = %#v", rows)
	}
	if _, present := rows[1]["parcelCapMinor"]; present {
		t.Fatalf("没有上限的行写出了上限键：%#v", rows[1])
	}

	content, err := domain.RehydratePublicationContent(with.Canonicalization(), with.Document())
	if err != nil {
		t.Fatalf("折回：%v", err)
	}
	again, err := domain.CanonicalizePublicationContent(content)
	if err != nil || again.Digest() != with.Digest() {
		t.Fatalf("折回再算不是同一串：%v %s / %s", err, again.Digest(), with.Digest())
	}
}
