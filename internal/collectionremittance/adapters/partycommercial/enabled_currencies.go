// Package partycommercial 是代收与清分读参与方与商业的消费侧适配器。
package partycommercial

import (
	"context"
	"errors"
	"fmt"

	crdomain "go.idp.xyz/idp-parcel/internal/collectionremittance/domain"
	crports "go.idp.xyz/idp-parcel/internal/collectionremittance/ports"
	pcapplication "go.idp.xyz/idp-parcel/internal/partycommercial/application"
	pcdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

// EnabledCurrencies 把参与方与商业的启用范围门接成本上下文的 EnabledCurrencies 端口。只翻译租户与种类，判法一格不加：
// 什么算启用着（登记那一刻、未配置与已停用同样不收）只在提供方一处定。
type EnabledCurrencies struct {
	gate pcapplication.EnabledReferences
}

var _ crports.EnabledCurrencies = (*EnabledCurrencies)(nil)

func NewEnabledCurrencies(gate pcapplication.EnabledReferences) (*EnabledCurrencies, error) {
	if gate == nil {
		return nil, errors.New("collection remittance partycommercial adapter: enabled references gate is required")
	}
	return &EnabledCurrencies{gate: gate}, nil
}

func (adapter *EnabledCurrencies) CurrencyRefusal(ctx context.Context, tenant crdomain.TenantID, currency crdomain.CurrencyCode) (string, error) {
	commercialTenant, err := pcdomain.NewTenantID(tenant.String())
	if err != nil {
		return "", fmt.Errorf("collection remittance partycommercial adapter: tenant: %w", err)
	}
	return adapter.gate.Refusal(ctx, commercialTenant, pcdomain.ReferenceKindCurrency, currency.String())
}
