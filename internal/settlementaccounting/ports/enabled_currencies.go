package ports

import (
	"context"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// EnabledCurrencies 答某租户此刻启用了某个币种没有。启用范围登记册归参与方与商业，本上下文只问、不存：新登记的结算账户、
// 供应商应付账户与越权升级上限，币种在登记那一刻得是租户启用着的（用户 2026-12-03 定），没登记过与已停用同样不收。
//
// 交回空串即启用着；非空是提供方给登记方看的一句理由。error 只留给读册的技术失败——一次该重试的故障不能答成「没启用」。
type EnabledCurrencies interface {
	CurrencyRefusal(ctx context.Context, tenant domain.TenantID, currency domain.CurrencyCode) (string, error)
}
