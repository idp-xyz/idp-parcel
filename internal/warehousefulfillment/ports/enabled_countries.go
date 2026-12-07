package ports

import (
	"context"

	"go.idp.xyz/idp-parcel/internal/warehousefulfillment/domain"
)

// EnabledCountries 答某租户此刻启用了某个国家 / 地区没有。启用范围登记册归参与方与商业，本上下文只问、不存：仓落在哪个
// 国家 / 地区、商品申报资料上的原产国，登记那一刻得是租户启用着的（用户 2026-12-03 定），没登记过与已停用同样不收。
//
// 交回空串即启用着；非空是提供方给登记方看的一句理由。error 只留给读册的技术失败——一次该重试的故障不能答成「没启用」。
type EnabledCountries interface {
	CountryRefusal(ctx context.Context, tenant domain.TenantID, country domain.CountryCode) (string, error)
}

// EnabledCurrencies 答某租户此刻启用了某个币种没有，判法同 EnabledCountries：商品申报单价的币种，登记那一刻得是租户启用着的。
type EnabledCurrencies interface {
	CurrencyRefusal(ctx context.Context, tenant domain.TenantID, currency domain.CurrencyCode) (string, error)
}
