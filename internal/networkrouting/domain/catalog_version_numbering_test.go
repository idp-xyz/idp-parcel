package domain_test

import (
	"testing"

	"go.idp.xyz/idp-parcel/internal/networkrouting/domain"
)

// Covers: 下一版号是已占住的最大号加一，不补空号；还没登过是 1。
func TestNextCatalogVersionFollowsTheHighestTakenNumber(t *testing.T) {
	cases := []struct {
		taken []int32
		want  int32
	}{
		{nil, 1},
		{[]int32{1}, 2},
		{[]int32{1, 2, 3}, 4},
		{[]int32{3, 1}, 4},
		{[]int32{1, 5}, 6},
	}
	for _, test := range cases {
		if got := domain.NextCatalogVersion(test.taken); got != test.want {
			t.Fatalf("taken=%v：下一版 = %d，want %d", test.taken, got, test.want)
		}
	}
}
