package partycommercial

import (
	"errors"
	"testing"
)

// Covers: 管理台登的价格政策写「方案@版本」，换成取数侧认的「方案/版本」；已经是那种写法的照原样；没写版本的报错，不猜。
func TestPlanInCatalogForm(t *testing.T) {
	for raw, want := range map[string]string{
		"SYN-PLAN@v2":  "SYN-PLAN/v2",
		"SYN@PLAN@v2":  "SYN@PLAN/v2",
		"SYN-PLAN/v2":  "SYN-PLAN/v2",
		"SYN-PLAN/v@2": "SYN-PLAN/v@2",
	} {
		if got, err := planInCatalogForm(raw); err != nil || got != want {
			t.Errorf("%q 换成 %q（%v），想要 %q", raw, got, err, want)
		}
	}
	for _, raw := range []string{"SYN-PLAN", "SYN-PLAN@", "@v2"} {
		if got, err := planInCatalogForm(raw); !errors.Is(err, ErrUntranslatablePlanReference) {
			t.Errorf("%q 没有报错，得到 %q（%v）", raw, got, err)
		}
	}
}
