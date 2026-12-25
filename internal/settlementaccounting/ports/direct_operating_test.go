package ports_test

import (
	"testing"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// Covers: 分摊标识认得出分的是哪一侧的金额，来源里带斜杠也不错认；不是照直接毛利的规则分的答空，不猜一侧。
func TestSharedAllocationNamesItsSide(t *testing.T) {
	for _, side := range []ports.SharedSide{ports.SharedEstimate, ports.SharedExpectedCost, ports.SharedReceivable, ports.SharedPayable, ports.SharedCredit} {
		if got := ports.SharedSideOf(ports.SharedAllocationID(side, "SYN/SRC/1")); got != side {
			t.Errorf("%s 认成 %q", side, got)
		}
	}
	for _, other := range []string{"SYN-ALC-1", "SHARED/", "SHARED/PAYABLE", ""} {
		if got := ports.SharedSideOf(other); got != "" {
			t.Errorf("%q 认成 %q", other, got)
		}
	}
}
