package domain_test

import (
	"testing"

	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
)

// Covers: 价卡版本号照共用排法往下数；草稿五格里只有还能替换的两格不占号。
func TestPriceCardVersionNumbering(t *testing.T) {
	if got := domain.NextPriceCardVersion(nil); got != "v1" {
		t.Fatalf("新方案 = %q，要 v1", got)
	}
	if got := domain.NextPriceCardVersion([]string{"v1", "v2"}); got != "v3" {
		t.Fatalf("接着数 = %q，要 v3", got)
	}
	holds := map[domain.PriceCardDraftStatus]bool{
		domain.PriceCardDraftStatusDraft:     false,
		domain.PriceCardDraftStatusValidated: false,
		domain.PriceCardDraftStatusApproved:  true,
		domain.PriceCardDraftStatusPublished: true,
		domain.PriceCardDraftStatusWithdrawn: true,
	}
	for status, want := range holds {
		if got := status.HoldsVersion(); got != want {
			t.Fatalf("%s 占号 = %v，要 %v", status, got, want)
		}
	}
}
