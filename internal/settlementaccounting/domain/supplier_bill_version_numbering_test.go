package domain_test

import (
	"testing"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// Covers: 账单版本由系统排——头一次来件是 1，更正后重发接着已有的写法往下数。
func TestNextBillClaimVersion(t *testing.T) {
	cases := []struct {
		name  string
		taken []string
		want  string
	}{
		{"头一次来件", nil, "1"},
		{"更正后重发", []string{"1"}, "2"},
		{"再重发", []string{"1", "2"}, "3"},
		{"对接方送来带前缀的号", []string{"v1", "v2"}, "v3"},
	}
	for _, tc := range cases {
		if got := domain.NextBillClaimVersion(tc.taken); got != tc.want {
			t.Fatalf("%s：下一版 = %q，要 %q", tc.name, got, tc.want)
		}
	}
}
