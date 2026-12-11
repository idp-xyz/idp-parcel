package domain

import (
	"errors"
	"strings"
	"testing"
	"time"
)

func TestScopeVersionNameNeedsAScopeANameAndFitsItsCell(t *testing.T) {
	at := time.Date(2026, 12, 11, 8, 0, 0, 0, time.UTC)
	named, err := NewScopeVersionName("SYN-SCOPE/ops@v1", "  运营决定 第一版 ", " 调度与客服的全部决定 ", "OPERATOR/syn#a", at)
	if err != nil || named.Name != "运营决定 第一版" || named.Note != "调度与客服的全部决定" || named.Scope != "SYN-SCOPE/ops@v1" {
		t.Fatalf("起名 = %+v, %v", named, err)
	}
	for label, attempt := range map[string]func() (ScopeVersionName, error){
		"没有范围": func() (ScopeVersionName, error) { return NewScopeVersionName(" ", "名", "", "OPERATOR/syn#a", at) },
		"没有名称": func() (ScopeVersionName, error) {
			return NewScopeVersionName("SYN-SCOPE/ops@v1", " ", "", "OPERATOR/syn#a", at)
		},
		"没有起名人": func() (ScopeVersionName, error) { return NewScopeVersionName("SYN-SCOPE/ops@v1", "名", "", "", at) },
		"范围过长": func() (ScopeVersionName, error) {
			return NewScopeVersionName(strings.Repeat("S", 201), "名", "", "OPERATOR/syn#a", at)
		},
		"带零字符": func() (ScopeVersionName, error) {
			return NewScopeVersionName("SYN-SCOPE/ops@v1", "名\x00", "", "OPERATOR/syn#a", at)
		},
		"名称过长": func() (ScopeVersionName, error) {
			return NewScopeVersionName("SYN-SCOPE/ops@v1", strings.Repeat("名", 41), "", "OPERATOR/syn#a", at)
		},
		"说明过长": func() (ScopeVersionName, error) {
			return NewScopeVersionName("SYN-SCOPE/ops@v1", "名", strings.Repeat("说", 201), "OPERATOR/syn#a", at)
		},
	} {
		if _, err := attempt(); !errors.Is(err, ErrIncompleteScopeVersionName) {
			t.Errorf("%s err = %v", label, err)
		}
	}
}
