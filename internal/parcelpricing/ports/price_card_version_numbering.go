package ports

import (
	"context"

	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
)

// PriceCardVersionLabels 是一个定价方案上的版本号占用情况，给排下一版用（domain.NextPriceCardVersion）。
//
// Taken 是已经占住的号，Pending 是还能替换的草稿的号（分界在 domain.PriceCardDraftStatus 的 HoldsVersion）；后者
// 单列出来是为了让读口说得出「下一版已有一份没批准的草稿」。两格都不分页：排号要看全，只看一页会把已有的号再排一次。
type PriceCardVersionLabels struct {
	Taken   []string
	Pending []string
}

// PriceCardVersionLabelRead 读一个定价方案上各版本号的占用情况。方案在不在册都答得出：没有任何一版的方案两格皆空。
type PriceCardVersionLabelRead interface {
	PriceCardVersionLabels(ctx context.Context, tenant domain.TenantID, planID string) (PriceCardVersionLabels, error)
}
