package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// FeeItemRegister 给费用项目目录登一版。编码没在目录里就落第一版；与最新一版同名答重放；换了名追加下一版，不答冲突——
// 改名正是追加新一版的用途。
type FeeItemRegister interface {
	SaveFeeItem(
		ctx context.Context,
		tenant domain.TenantID,
		registration domain.FeeItemRegistration,
		at time.Time,
	) (CatalogueRegistrationEffect, error)
}

// FeeItemCatalogue 答一个编码在不在这个租户的费用项目目录里。各本引用费用项目的参数册登记前先问它。
type FeeItemCatalogue interface {
	FeeItemCatalogued(ctx context.Context, tenant domain.TenantID, feeItem domain.FeeItemReference) (bool, error)
}

// PricingChargeCodeCatalogue 是费用项目映射问计价的那一句：这个计价费用代码在不在本租户的计价费用代码目录里。代码只在计价一处
// 定义，映射只能指目录里有的码——不然映射指着一个哪张价卡都出不来的码，那一行永远用不上，也没人发现。
type PricingChargeCodeCatalogue interface {
	PricingChargeCodeCatalogued(ctx context.Context, tenant domain.TenantID, code domain.PricingChargeCode) (bool, error)
}

// FeeItemEntry 是目录上一个编码的最新一版。Name 为空只出现在迁移收进来、还没起名的那一版上。
type FeeItemEntry struct {
	FeeItem      string
	Name         string
	Revision     int
	RegisteredAt time.Time
}

// FeeItemCatalogueRead 列一个租户目录上每个编码的最新一版，按编码排。目录一户几十项，不翻页。
type FeeItemCatalogueRead interface {
	ListFeeItems(ctx context.Context, tenant domain.TenantID) ([]FeeItemEntry, error)
}
