package domain_test

import (
	"testing"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

// Covers: 商业对象的版本号照 versionlabel.Next 排——新对象从 v1 起，沿用已有写法往下数。排法的各支在那个包自己的测试里。
func TestNextCommercialVersionLabelContinuesTheObjectsOwnNumbering(t *testing.T) {
	cases := []struct {
		name  string
		taken []string
		want  string
	}{
		{"新对象", nil, "v1"},
		{"接着数", []string{"v1", "v2"}, "v3"},
		{"带业务前缀", []string{"SYN-VE-AUTH-V1"}, "SYN-VE-AUTH-V2"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			taken := make([]domain.CommercialVersionLabel, 0, len(tc.taken))
			for _, text := range tc.taken {
				label, err := domain.NewCommercialVersionLabel(text)
				if err != nil {
					t.Fatalf("标签 %q：%v", text, err)
				}
				taken = append(taken, label)
			}
			got, err := domain.NextCommercialVersionLabel(taken)
			if err != nil {
				t.Fatalf("排号：%v", err)
			}
			if got.String() != tc.want {
				t.Fatalf("下一版 = %q，要 %q", got.String(), tc.want)
			}
		})
	}
}
