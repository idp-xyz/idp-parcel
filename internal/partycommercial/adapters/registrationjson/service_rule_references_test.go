package registrationjson

import (
	"strings"
	"testing"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

// 已发布的起算事件候选，每一版放进它那一种期限都算得出截止日；索赔材料候选每一版都登得进材料那一格。同一格的候选标题互不相同：
// 页面只显标题，两条同名的人分不出自己选的是哪一条。
func TestEveryReleasedServiceRuleReferenceFitsItsField(t *testing.T) {
	listed, err := ReleasedReferenceConfigurations()
	if err != nil {
		t.Fatalf("列参考配置：%v", err)
	}
	calendar, err := domain.NewBusinessCalendarReference("NATURAL-DAYS:Asia/Shanghai")
	if err != nil {
		t.Fatalf("自然日日历：%v", err)
	}
	startEventOf := func(kind domain.ClaimDeadlineKind) func(string) error {
		return func(citation string) error {
			startEvent, err := domain.NewDeadlineStartEventReference(citation)
			if err != nil {
				return err
			}
			rule, err := domain.NewClaimDeadlineRule(kind, startEvent, 1, calendar)
			if err != nil {
				return err
			}
			return rule.Computable()
		}
	}
	fields := map[string]func(string) error{
		"visibility-exception/first-claim-start-events/":         startEventOf(domain.FirstClaimDeadline),
		"visibility-exception/material-supplement-start-events/": startEventOf(domain.MaterialSupplementDeadline),
		"visibility-exception/conclusion-review-start-events/":   startEventOf(domain.ConclusionReviewDeadline),
		"visibility-exception/claim-materials/": func(citation string) error {
			_, err := domain.NewMaterialRequirementReference(citation)
			return err
		},
	}
	for directory, accepts := range fields {
		titles := map[string]string{}
		for _, entry := range listed {
			if !strings.HasPrefix(entry.Identifier, directory) {
				continue
			}
			if err := accepts(entry.Citation); err != nil {
				t.Errorf("%s 放不进它那一格：%v", entry.Citation, err)
			}
			if held, taken := titles[entry.Title]; taken {
				t.Errorf("%s 与 %s 同叫「%s」", entry.Citation, held, entry.Title)
			}
			titles[entry.Title] = entry.Citation
		}
		if len(titles) == 0 {
			t.Errorf("%s 下一版都没发布", directory)
		}
	}
}
