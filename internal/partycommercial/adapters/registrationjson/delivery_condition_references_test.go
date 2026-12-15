package registrationjson

import (
	"strings"
	"testing"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

// Covers: 已发布的交付条件候选，每一版的引用串都能登进它那一格；同一格的候选标题互不相同——页面只显标题，两条同名的人分不出
// 自己选的是哪一条。
func TestEveryReleasedDeliveryConditionReferenceFitsItsField(t *testing.T) {
	listed, err := ReleasedReferenceConfigurations()
	if err != nil {
		t.Fatalf("列参考配置：%v", err)
	}
	rule := func(citation string) error { _, err := domain.NewDeliveryRuleReference(citation); return err }
	fields := map[string]func(string) error{
		"party-commercial/delivery-methods/": func(citation string) error {
			_, err := domain.NewDeliveryMethodReference(citation)
			return err
		},
		"party-commercial/recipient-scope-rules/":   rule,
		"party-commercial/proof-of-delivery-rules/": rule,
	}
	for directory, accepts := range fields {
		titles := map[string]string{}
		for _, entry := range listed {
			if !strings.HasPrefix(entry.Identifier, directory) {
				continue
			}
			if err := accepts(entry.Citation); err != nil {
				t.Errorf("%s 登不进它那一格：%v", entry.Citation, err)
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
