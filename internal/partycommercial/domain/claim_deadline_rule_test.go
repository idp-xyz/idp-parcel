package domain_test

import (
	"errors"
	"strings"
	"testing"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/referenceconfig"
)

const (
	synDelivered  = "REFCFG-1:visibility-exception/first-claim-start-events/DELIVERED@1"
	synAccepted   = "REFCFG-1:visibility-exception/first-claim-start-events/ORDER-ACCEPTED@1"
	synRequested  = "REFCFG-1:visibility-exception/material-supplement-start-events/SUPPLEMENT-REQUESTED@1"
	synConcluded  = "REFCFG-1:visibility-exception/conclusion-review-start-events/CONCLUSION-FORMED@1"
	synShanghai   = "NATURAL-DAYS:Asia/Shanghai"
	synLoss       = "SYN-LOSS"
	synDamageKind = "SYN-DAMAGE"
)

// 丢件没有签收，跟着别的类型从签收起算就永远算不出截止日：首次索赔期限要能给某一种索赔类型单独登一条，与管全部类型的那一条并存。
func TestAFirstClaimDeadlineMayNameOneClaimKindBesideTheGeneralRow(t *testing.T) {
	loss := commercialValue(t, domain.NewClaimKindReference, synLoss)
	general := claimDeadline(t, domain.FirstClaimDeadline, synDelivered, 14, synShanghai)
	forLoss, err := claimDeadline(t, domain.FirstClaimDeadline, synAccepted, 60, synShanghai).ForClaimKind(loss)
	if err != nil {
		t.Fatalf("点名丢件：%v", err)
	}
	newRule := func(deadlines ...domain.ClaimDeadlineRule) (domain.CustomerServiceRuleVersion, error) {
		return domain.NewCustomerServiceRuleVersion(
			effectiveVersionOfKind(t, domain.CustomerServiceRuleObject, "csr-kind"),
			domain.CustomerServiceRuleAppliesToServiceProduct(commercialValue(t, domain.NewCommercialObjectID, "product-1")),
			commercialValue(t, domain.NewPartyID, "operator-1"),
			commercialValue(t, domain.NewCommercialScopeReference, "scope-a"),
			deadlines, nil,
		)
	}

	rule, err := newRule(forLoss, general)
	if err != nil {
		t.Fatalf("两条并存的规则版本：%v", err)
	}
	if got, found := rule.ClaimDeadline(domain.FirstClaimDeadline); !found || got.DurationDays() != 14 {
		t.Fatalf("管全部类型的那一行 = %#v found=%v", got, found)
	}
	if got, found := rule.FirstClaimDeadlineNaming(loss); !found || got.DurationDays() != 60 || got.StartEvent().String() != synAccepted {
		t.Fatalf("点名丢件的那一行 = %#v found=%v", got, found)
	}
	if _, found := rule.FirstClaimDeadlineNaming(commercialValue(t, domain.NewClaimKindReference, synDamageKind)); found {
		t.Fatal("没点名破损，却答出了一行——退回管全部类型的那一行该由拼两层的那一侧定")
	}
	if ordered := rule.ClaimDeadlines(); len(ordered) != 2 || ordered[0].DurationDays() != 14 || ordered[1].DurationDays() != 60 {
		t.Fatalf("顺序 = %#v，want 管全部类型的在前", ordered)
	}

	again, err := claimDeadline(t, domain.FirstClaimDeadline, synDelivered, 30, synShanghai).ForClaimKind(loss)
	if err != nil {
		t.Fatalf("点名丢件：%v", err)
	}
	if _, err := newRule(forLoss, again); !errors.Is(err, domain.ErrDuplicateCustomerServiceRuleItem) {
		t.Fatalf("同一种索赔类型两行立住了：%v", err)
	}
	for _, kind := range []domain.ClaimDeadlineKind{domain.MaterialSupplementDeadline, domain.ConclusionReviewDeadline} {
		if _, err := claimDeadline(t, kind, synRequested, 7, synShanghai).ForClaimKind(loss); !errors.Is(err, domain.ErrInvalidClaimDeadlineRule) {
			t.Fatalf("%s 点名了索赔类型还立住了：%v", kind, err)
		}
	}
}

// 算不算得出截止日：起算事件在这一种期限自己的候选里，日历是带时区的自然日。两格各答各的。
func TestAClaimDeadlineIsComputableOnlyWithAnOfferedStartEventAndNaturalDays(t *testing.T) {
	for name, testCase := range map[string]struct {
		kind              domain.ClaimDeadlineKind
		startEvent        string
		calendar          string
		startEventRefused bool
		calendarRefused   bool
	}{
		"首次索赔从签收起算":   {domain.FirstClaimDeadline, synDelivered, synShanghai, false, false},
		"首次索赔从接单起算":   {domain.FirstClaimDeadline, synAccepted, "NATURAL-DAYS:UTC", false, false},
		"资料补充从要求补充起算": {domain.MaterialSupplementDeadline, synRequested, synShanghai, false, false},
		"结论复核从结论起算":   {domain.ConclusionReviewDeadline, synConcluded, synShanghai, false, false},
		"别的期限的起算事件":   {domain.MaterialSupplementDeadline, synDelivered, synShanghai, true, false},
		"别的目录的引用":     {domain.FirstClaimDeadline, "REFCFG-1:party-commercial/delivery-methods/IN-PERSON@1", synShanghai, true, false},
		"手写的起算事件":     {domain.FirstClaimDeadline, "SYN-EVENT-DELIVERED", synShanghai, true, false},
		"手写的日历":       {domain.FirstClaimDeadline, synDelivered, "SYN-CALENDAR-1", false, true},
		"两格都是手写的":     {domain.FirstClaimDeadline, "SYN-EVENT-DELIVERED", "SYN-CALENDAR-1", true, true},
	} {
		t.Run(name, func(t *testing.T) {
			err := claimDeadline(t, testCase.kind, testCase.startEvent, 14, testCase.calendar).Computable()
			if got := errors.Is(err, domain.ErrClaimDeadlineStartEventNotOffered); got != testCase.startEventRefused {
				t.Errorf("起算事件拒收 = %v，want %v（%v）", got, testCase.startEventRefused, err)
			}
			if got := errors.Is(err, domain.ErrClaimDeadlineCalendarNotComputable); got != testCase.calendarRefused {
				t.Errorf("日历拒收 = %v，want %v（%v）", got, testCase.calendarRefused, err)
			}
			if (err == nil) != (!testCase.startEventRefused && !testCase.calendarRefused) {
				t.Errorf("err = %v", err)
			}
		})
	}
}

func TestDeadlineReferencesRefuseBrokenCitationsAndUnknownTimeZones(t *testing.T) {
	if _, err := domain.NewDeadlineStartEventReference("REFCFG-1:visibility-exception/first-claim-start-events/DELIVERED@99"); !errors.Is(err, referenceconfig.ErrNotReleased) {
		t.Errorf("没发布的版本：%v", err)
	}
	// Local 随部署的机器走，空串被读成 UTC：两者都不是谁选定的时区。
	for _, calendar := range []string{"NATURAL-DAYS:", "NATURAL-DAYS:Local", "NATURAL-DAYS:Mars/Olympus"} {
		if _, err := domain.NewBusinessCalendarReference(calendar); !errors.Is(err, domain.ErrClaimDeadlineCalendarNotComputable) {
			t.Errorf("%q：%v", calendar, err)
		}
	}
	zone, natural := commercialValue(t, domain.NewBusinessCalendarReference, synShanghai).NaturalDaysZone()
	if !natural || zone.String() != "Asia/Shanghai" {
		t.Errorf("时区 = %v natural=%v", zone, natural)
	}
	if _, natural := commercialValue(t, domain.NewBusinessCalendarReference, "SYN-CALENDAR-1").NaturalDaysZone(); natural {
		t.Error("手写的日历读成了自然日")
	}
}

// 有「索赔类型」这一格之前发布的正文，折出来的文档要一字不变：摘要对不上，已发布的版本重放就答成内容冲突。
func TestADeadlineNamingNoClaimKindLeavesTheDocumentUnchanged(t *testing.T) {
	general := claimDeadline(t, domain.FirstClaimDeadline, synDelivered, 14, synShanghai)
	named, err := general.ForClaimKind(commercialValue(t, domain.NewClaimKindReference, synLoss))
	if err != nil {
		t.Fatalf("点名丢件：%v", err)
	}
	before := canonicalServiceRule(t, serviceRuleBody(t, "product-1", []domain.ClaimDeadlineRule{general}, nil))
	if strings.Contains(string(before.Document()), "claimKind") {
		t.Fatalf("没点名索赔类型的文档多了一格：%s", before.Document())
	}
	after := canonicalServiceRule(t, serviceRuleBody(t, "product-1", []domain.ClaimDeadlineRule{named}, nil))
	if before.Digest() == after.Digest() {
		t.Fatal("点名了索赔类型，摘要却没变")
	}
	if !strings.Contains(string(after.Document()), `"claimKind":"SYN-LOSS"`) {
		t.Fatalf("点名的索赔类型没进文档：%s", after.Document())
	}
}
