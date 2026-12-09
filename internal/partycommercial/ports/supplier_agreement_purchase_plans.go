package ports

import (
	"context"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

// SupplierAgreementPurchasePlanView 按「对象/版本」两段式指称答那一版协议约定了哪几张采购价卡：先列 purchasePlan，再按声明
// 顺序列另约定的。结算发起 BUY 评价请求时把它们钉在请求上，计价只在这几张里选。
//
// 与 SupplierAgreementScopeView 分开立、只交卡，理由同那一口：问话的一方手里只有发生项上钉的那一版协议的指称，要的只是
// 「这份协议许在哪几张卡里选」。三格与指称比法同 SupplierAgreementScopeView。
type SupplierAgreementPurchasePlanView interface {
	LoadSupplierAgreementPurchasePlans(
		ctx context.Context,
		tenant domain.TenantID,
		agreement domain.CommercialVersionLabel,
	) ([]domain.PricingPlanReference, bool, error)
}
