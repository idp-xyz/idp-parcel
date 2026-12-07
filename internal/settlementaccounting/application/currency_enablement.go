package application

import (
	"context"
	"fmt"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// CurrencyNotEnabledError 是启用范围的门拒了一笔新登记：币种本租户此刻没有启用（见 ports.EnabledCurrencies）。Error() 就是给
// 登记方看的那一句。
//
// 它是 error 而不是登记落点里的一格：这几本册的落点（已登记 / 已存在 / 冲突）由登记册答，门要等册答了`已登记`才知道这一笔
// 是新落的行——重放与冲突都不该被它拦。那时行已经写了，交回 error 让环境事务整笔回滚，行与信封都不留。进程级入口按类型认它，
// 归「改了输入或先去启用再来」那一格，不归未决。
type CurrencyNotEnabledError struct {
	refusal string
}

func (err *CurrencyNotEnabledError) Error() string { return err.refusal }

// refuseNewRegistrationInCurrency 在登记册答了`已登记`之后问门。门没装（单元测试里只验别的格的编排）就不判；
// 受控登记口装，由它的真库用例钉住。
func refuseNewRegistrationInCurrency(
	ctx context.Context,
	enabled ports.EnabledCurrencies,
	tenant domain.TenantID,
	currency domain.CurrencyCode,
) error {
	if enabled == nil {
		return nil
	}
	refusal, err := enabled.CurrencyRefusal(ctx, tenant, currency)
	if err != nil {
		return fmt.Errorf("currency enablement: %w", err)
	}
	if refusal != "" {
		return &CurrencyNotEnabledError{refusal: refusal}
	}
	return nil
}
