package application

import (
	"context"
	"fmt"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// SettlementPolicyNotAcceptedError 是结算政策这道门拒了一笔新登记的应收账户：政策在本租户没有已发布的版本，或账户的法人、
// 相对方、币种与它哪一版都对不上（用户 2026-12-10 定）。Cause 是给登记方看的那一句，Field 是不成立的那一格（登记载荷上的键）。
//
// 与 CurrencyNotEnabledError 同理是 error 而不是落点：门要等册答了`已登记`才知道这一笔是新落的行，那时行已经写了，交回 error
// 让环境事务整笔回滚。进程级入口按类型认它，答`未受理`并带原因与那一格。
type SettlementPolicyNotAcceptedError struct {
	cause string
	field string
}

func (err *SettlementPolicyNotAcceptedError) Error() string { return err.cause }

// Cause 是给登记方看的那一句。
func (err *SettlementPolicyNotAcceptedError) Cause() string { return err.cause }

// Field 是不成立的那一格。
func (err *SettlementPolicyNotAcceptedError) Field() string { return err.field }

// refuseReceivableAccountOffPolicy 在登记册答了`已登记`之后问门，只问应收：计费按采用的结算政策拼应收账户的键，应付按供应商应付
// 账户册找、从不按政策解析，应付账户上那一格不归这道门。法人、相对方、币种对得上政策的任一版就收——采用的是哪一版由商业解析定；
// 一版都对不上时照最新那一版说第一格不同的。门没装（单元测试里只验别的格的编排）就不判。
func refuseReceivableAccountOffPolicy(
	ctx context.Context,
	policies ports.PublishedSettlementPolicies,
	tenant domain.TenantID,
	key domain.SettlementAccountKey,
) error {
	if policies == nil || key.Direction() != domain.ChargeReceivable {
		return nil
	}
	versions, err := policies.LoadPublishedSettlementPolicyVersions(ctx, tenant, key.Policy())
	if err != nil {
		return fmt.Errorf("published settlement policies: %w", err)
	}
	if len(versions) == 0 {
		return &SettlementPolicyNotAcceptedError{
			cause: fmt.Sprintf("结算政策 %s 在本租户没有已发布的版本：应收账户要指一份已发布的结算政策", key.Policy()),
			field: "settlementPolicyId",
		}
	}
	for _, version := range versions {
		if offPolicyField(key, version) == "" {
			return nil
		}
	}
	latest := versions[0]
	field := offPolicyField(key, latest)
	words, written, given := "币种", latest.Currency.String(), key.Currency().String()
	switch field {
	case "legalEntityId":
		words, written, given = "本公司主体", latest.LegalEntity.String(), key.LegalEntity().String()
	case "counterpartyId":
		words, written, given = "对方", latest.Counterparty.String(), key.Counterparty().String()
	}
	return &SettlementPolicyNotAcceptedError{
		cause: fmt.Sprintf("%s与结算政策 %s（%s）上写的不同：政策写的是 %s，这一笔是 %s；计费按政策拼账户键，对不上就找不到这个账户",
			words, key.Policy(), latest.Version, written, given),
		field: field,
	}
}

// offPolicyField 是账户键与这一版政策第一格不同的那一格（登记载荷上的键），都相同交回空串。
func offPolicyField(key domain.SettlementAccountKey, version ports.PublishedSettlementPolicyVersion) string {
	switch {
	case key.LegalEntity().String() != version.LegalEntity.String():
		return "legalEntityId"
	case key.Counterparty().String() != version.Counterparty.String():
		return "counterpartyId"
	case key.Currency().String() != version.Currency.String():
		return "currency"
	}
	return ""
}
