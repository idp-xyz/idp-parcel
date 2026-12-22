package domain_test

import (
	"fmt"
	"strings"
	"testing"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// Covers: 一份评价按费用项目拆开——合计分毫不差，折扣行并进它自己的项目，次序照项目头一次出现；拆不开的几种答假。
func TestAnEvaluationSplitsByFeeItemWithoutLosingAUnit(t *testing.T) {
	item := func(raw string) domain.FeeItemReference {
		reference, err := domain.NewFeeItemReference(raw)
		if err != nil {
			t.Fatal(err)
		}
		return reference
	}
	itemOf := map[string]domain.FeeItemReference{
		"BASE": item("FREIGHT"), "FUEL": item("SURCHARGE"), "REMOTE": item("SURCHARGE"), "DUTY": item("CUSTOMS"), "OFF": item("REBATE"),
	}
	cases := []struct {
		name                 string
		lines                string
		original, settlement int64
		want                 string
	}{
		{"逐行就是合计", "BASE=200 REMOTE=29", 22900, 22900, "FREIGHT 20000/20000; SURCHARGE 2900/2900"},
		{"同一项目几行相加", "FUEL=10.5 BASE=100 REMOTE=20", 13050, 13050, "SURCHARGE 3050/3050; FREIGHT 10000/10000"},
		{"换过币种的两格各自分完", "BASE=1 REMOTE=1 DUTY=1", 300, 2000, "FREIGHT 100/667; SURCHARGE 100/667; CUSTOMS 100/666"},
		{"折扣行减在自己的项目里", "BASE=100 REMOTE=20 REMOTE=-5", 11500, 11500, "FREIGHT 10000/10000; SURCHARGE 1500/1500"},
		{"一个项目整额归它", "BASE=100 BASE=7", 10000, 71000, "FREIGHT 10000/71000"},
		{"合起来为零的项目不成一份", "BASE=100 REMOTE=5 REMOTE=-5 DUTY=1", 10100, 10100, "FREIGHT 10000/10000; CUSTOMS 100/100"},
		{"不足一个最小单位的并进最大的", "REMOTE=0.001 BASE=100", 10000, 10000, "FREIGHT 10000/10000"},
		{"一格不足也并", "BASE=99 REMOTE=1", 1000, 10, "FREIGHT 1000/10"},
		{"合计为零交回头一项", "BASE=5 REMOTE=-5", 0, 0, "FREIGHT 0/0"},
		{"折扣单独归了一个项目", "BASE=100 OFF=-10", 9000, 9000, "-"},
		{"有代码没归类", "BASE=100 NEW=1", 10100, 10100, "-"},
		{"没有费用行", "", 100, 100, "-"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			var lines []domain.SellChargeLine
			for _, field := range strings.Fields(tc.lines) {
				raw, amount, _ := strings.Cut(field, "=")
				code, err := domain.NewPricingChargeCode(raw)
				if err != nil {
					t.Fatal(err)
				}
				lines = append(lines, domain.SellChargeLine{Code: code, Amount: amount})
			}
			portions, ok := domain.SplitByFeeItem(lines, itemOf, tc.original, tc.settlement)
			got := "-"
			if ok {
				var written []string
				for _, portion := range portions {
					written = append(written, fmt.Sprintf("%s %d/%d", portion.FeeItem, portion.OriginalMinor, portion.SettlementMinor))
				}
				got = strings.Join(written, "; ")
			}
			if got != tc.want {
				t.Fatalf("拆成 %s，要 %s", got, tc.want)
			}
		})
	}
}
