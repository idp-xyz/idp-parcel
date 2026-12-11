package ports

import (
	"context"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// PublishedSettlementPolicyVersion 是一份结算政策某个已发布版本上写的、落在结算账户键上的那三维。政策版本只为说清是哪一版。
type PublishedSettlementPolicyVersion struct {
	Version      string
	LegalEntity  domain.LegalEntityReference
	Counterparty domain.SettlementCounterpartyReference
	Currency     domain.CurrencyCode
}

// PublishedSettlementPolicies 答一个结算政策对象在本租户已发布的各版本，新登的在前；一版都没有交回空。政策正文归参与方与商业，
// 本上下文只问、不存：新登记的应收账户，法人、相对方与币种得对得上这份政策的某一版——计费按采用的那一版拼账户键找账户，对不上的
// 账户永远找不到（用户 2026-12-10 定）。error 只留给读册的技术失败。
type PublishedSettlementPolicies interface {
	LoadPublishedSettlementPolicyVersions(
		ctx context.Context,
		tenant domain.TenantID,
		policy domain.SettlementPolicyReference,
	) ([]PublishedSettlementPolicyVersion, error)
}
