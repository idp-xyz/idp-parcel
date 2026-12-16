package partycommercial_test

import (
	"context"
	"testing"

	pcdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	pcports "go.idp.xyz/idp-parcel/internal/partycommercial/ports"
)

func deadlineRow(t *testing.T, kind pcdomain.ClaimDeadlineKind, claimKind string, days int) pcdomain.ClaimDeadlineRule {
	t.Helper()
	rule, err := pcdomain.NewClaimDeadlineRule(kind,
		value(t, pcdomain.NewDeadlineStartEventReference, "event-delivered"), days,
		value(t, pcdomain.NewBusinessCalendarReference, "NATURAL-DAYS:Asia/Shanghai"))
	if err != nil {
		t.Fatalf("期限：%v", err)
	}
	if claimKind == "" {
		return rule
	}
	rule, err = rule.ForClaimKind(value(t, pcdomain.NewClaimKindReference, claimKind))
	if err != nil {
		t.Fatalf("指名索赔类型：%v", err)
	}
	return rule
}

func deadlineBody(
	t *testing.T,
	version pcdomain.CommercialVersion,
	applicability pcdomain.CustomerServiceRuleApplicability,
	deadlines ...pcdomain.ClaimDeadlineRule,
) pcdomain.CustomerServiceRuleVersion {
	t.Helper()
	body, err := pcdomain.NewCustomerServiceRuleVersion(version, applicability,
		value(t, pcdomain.NewPartyID, "operator-1"), value(t, pcdomain.NewCommercialScopeReference, "scope-a"), deadlines, nil)
	if err != nil {
		t.Fatalf("正文：%v", err)
	}
	return body
}

// 给这种索赔类型单列的那一行先于管全部类型的那一行；两层都有时，先在两层里找单列的（合同版在前），都没有才取管全部类型的。合同版
// 只改了管全部类型的那一行，底座给丢件单列的期限照样管用：合同版没说丢件，改掉它就是把一条没人改过的条款改了。
func TestTheRowNamingTheClaimKindWinsAcrossBothTiers(t *testing.T) {
	const first = pcdomain.FirstClaimDeadline
	for name, testCase := range map[string]struct {
		contract, product []pcdomain.ClaimDeadlineRule
		wantDays          int
		wantVersion       string
	}{
		"合同版单列了": {
			[]pcdomain.ClaimDeadlineRule{deadlineRow(t, first, "claim-loss", 11), deadlineRow(t, first, "", 12)},
			[]pcdomain.ClaimDeadlineRule{deadlineRow(t, first, "claim-loss", 21), deadlineRow(t, first, "", 22)},
			11, "tenant-1/csr-c1/v1",
		},
		"合同版只有管全部类型的，底座单列了": {
			[]pcdomain.ClaimDeadlineRule{deadlineRow(t, first, "", 12)},
			[]pcdomain.ClaimDeadlineRule{deadlineRow(t, first, "claim-loss", 21), deadlineRow(t, first, "", 22)},
			21, "tenant-1/csr-1/v1",
		},
		"两层都只有管全部类型的": {
			[]pcdomain.ClaimDeadlineRule{deadlineRow(t, first, "", 12)},
			[]pcdomain.ClaimDeadlineRule{deadlineRow(t, first, "", 22)},
			12, "tenant-1/csr-c1/v1",
		},
		"合同版单列的是别的类型": {
			[]pcdomain.ClaimDeadlineRule{deadlineRow(t, first, "claim-damage", 11)},
			[]pcdomain.ClaimDeadlineRule{deadlineRow(t, first, "", 22)},
			22, "tenant-1/csr-1/v1",
		},
		"两层单列的都是别的类型": {
			[]pcdomain.ClaimDeadlineRule{deadlineRow(t, first, "claim-damage", 11)},
			[]pcdomain.ClaimDeadlineRule{deadlineRow(t, first, "claim-delay", 21)},
			0, "",
		},
	} {
		t.Run(name, func(t *testing.T) {
			fixture, contractRule := contractTierFixture(t)
			fixture.layers.layers = pcports.CustomerServiceRuleLayers{
				ContractTier:       deadlineBody(t, contractRule, appliesToContract(t, "contract-1"), testCase.contract...),
				HasContractTier:    true,
				ProductBaseOutcome: pcdomain.UniquelyResolved,
				ProductBase:        deadlineBody(t, fixture.rule, appliesToProduct(t, "product-1"), testCase.product...),
				HasProductBase:     true,
			}
			rules, declared, err := fixture.adapter(t).RulesForClaim(context.Background(), fixture.query(t))
			if err != nil || !declared {
				t.Fatalf("declared=%v err=%v", declared, err)
			}
			got := rules.FilingDeadline
			if got.Registered != (testCase.wantDays > 0) || got.Days != testCase.wantDays || got.RuleVersion != testCase.wantVersion {
				t.Fatalf("首次索赔期限 = %#v，want %d 天、出自 %q", got, testCase.wantDays, testCase.wantVersion)
			}
			if got.Registered && (got.Zone == nil || got.Zone.String() != "Asia/Shanghai" || got.Calendar != "NATURAL-DAYS:Asia/Shanghai") {
				t.Fatalf("日历 = %q 时区 = %v，自然日日历要折出时区", got.Calendar, got.Zone)
			}
		})
	}
}

// 资料补充与结论复核同样逐行继承：合同版写了其中一条，另一条照用底座的，各冻各自那一版。
func TestSupplementAndReviewDeadlinesInheritRowByRow(t *testing.T) {
	fixture, contractRule := contractTierFixture(t)
	fixture.layers.layers = pcports.CustomerServiceRuleLayers{
		ContractTier: deadlineBody(t, contractRule, appliesToContract(t, "contract-1"),
			deadlineRow(t, pcdomain.MaterialSupplementDeadline, "", 5)),
		HasContractTier:    true,
		ProductBaseOutcome: pcdomain.UniquelyResolved,
		ProductBase: deadlineBody(t, fixture.rule, appliesToProduct(t, "product-1"),
			deadlineRow(t, pcdomain.MaterialSupplementDeadline, "", 10), deadlineRow(t, pcdomain.ConclusionReviewDeadline, "", 30)),
		HasProductBase: true,
	}
	rules, _, err := fixture.adapter(t).RulesForClaim(context.Background(), fixture.query(t))
	if err != nil {
		t.Fatal(err)
	}
	if rules.Supplement.Days != 5 || rules.Supplement.RuleVersion != "tenant-1/csr-c1/v1" {
		t.Fatalf("资料补充期限 = %#v，want 合同版的 5 天", rules.Supplement)
	}
	if rules.Review.Days != 30 || rules.Review.RuleVersion != "tenant-1/csr-1/v1" {
		t.Fatalf("结论复核期限 = %#v，want 底座的 30 天", rules.Review)
	}
	if rules.FilingDeadline.Registered {
		t.Fatalf("两层都没登首次索赔期限，却答了 %#v", rules.FilingDeadline)
	}
}
