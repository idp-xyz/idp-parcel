package ports

import (
	"context"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

// SupplierAgreementLiabilityView 按「对象/版本」两段式指称答那一版协议的责任条款：最晚哪天要向它提、按什么赔赔多少。追偿凭的是出事
// 那一次服务用的那一版，不是今天在用的那一版，所以按版本问。
//
// 第二个返回值为假有两种：没有这一版，或这一版没写责任条款。对问话的一方是同一件事——协议上没有可依的，由人定。
type SupplierAgreementLiabilityView interface {
	LoadSupplierAgreementLiability(
		ctx context.Context,
		tenant domain.TenantID,
		agreement domain.CommercialVersionLabel,
	) (domain.SupplierLiability, bool, error)
}
