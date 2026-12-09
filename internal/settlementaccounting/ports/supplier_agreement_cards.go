package ports

import (
	"context"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// SupplierAgreementCardView 按发生项上固定的那一版供应商协议，答它约定的采购价卡，照协议正文原样（「方案」或「方案@版本」）。
// BUY 请求把它们钉上，计价只在这几张里选：同一范围里别家供应商的卡、这家没约定的卡，都不是这份协议之下的成本。
//
// 三格与 SupplierAgreementScopeView 同：found=false 是 PC 不认这一版协议；error 包 ErrSupplierAgreementScopeUntranslatable 是
// 确定性的坏答案；其余 error 是读不动。
type SupplierAgreementCardView interface {
	LoadSupplierAgreementCards(
		ctx context.Context,
		tenant domain.TenantID,
		agreement domain.SupplierAgreementReference,
	) ([]string, bool, error)
}
