package domain_test

import (
	"testing"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

// Covers: 版本号由系统排——新对象从 v1 起；沿用已有写法往下数；前导零照原宽度；成员最多的写法胜出；
// 没有带数的写法时从已有版数往下数。
func TestNextCommercialVersionLabelContinuesTheObjectsOwnNumbering(t *testing.T) {
	cases := []struct {
		name  string
		taken []string
		want  string
	}{
		{"新对象", nil, "v1"},
		{"接着数", []string{"v1", "v2"}, "v3"},
		{"不按文本序", []string{"v9", "v10", "v2"}, "v11"},
		{"纯数字", []string{"1", "2"}, "3"},
		{"大写前缀照旧", []string{"V1"}, "V2"},
		{"带业务前缀", []string{"SYN-VE-AUTH-V1"}, "SYN-VE-AUTH-V2"},
		{"前导零照原宽度", []string{"2026-01", "2026-02"}, "2026-03"},
		{"前导零数到进位", []string{"r09"}, "r10"},
		{"成员多的写法胜出", []string{"v1", "v2", "DRAFT-7"}, "v3"},
		{"并列取数大的", []string{"a1", "b5"}, "b6"},
		{"没有带数的写法", []string{"初版", "修订版"}, "v3"},
		{"带数的写法只有一个也沿用它", []string{"初版", "v2"}, "v3"},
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
