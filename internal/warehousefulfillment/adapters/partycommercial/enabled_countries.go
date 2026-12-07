package partycommercial

import (
	"context"
	"errors"
	"fmt"

	pcapplication "go.idp.xyz/idp-parcel/internal/partycommercial/application"
	pcdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	wfdomain "go.idp.xyz/idp-parcel/internal/warehousefulfillment/domain"
	wfports "go.idp.xyz/idp-parcel/internal/warehousefulfillment/ports"
)

// EnabledReferences 把参与方与商业的启用范围门接成仓配的 EnabledCountries 与 EnabledCurrencies 两个端口。只翻译租户与种类，
// 判法一格不加：什么算启用着（登记那一刻、未配置与已停用同样不收）只在提供方一处定。
type EnabledReferences struct {
	gate pcapplication.EnabledReferences
}

var (
	_ wfports.EnabledCountries  = (*EnabledReferences)(nil)
	_ wfports.EnabledCurrencies = (*EnabledReferences)(nil)
)

func NewEnabledReferences(gate pcapplication.EnabledReferences) (*EnabledReferences, error) {
	if gate == nil {
		return nil, errors.New("warehouse fulfillment: enabled references needs the enabled references gate")
	}
	return &EnabledReferences{gate: gate}, nil
}

func (adapter *EnabledReferences) CountryRefusal(ctx context.Context, tenant wfdomain.TenantID, country wfdomain.CountryCode) (string, error) {
	return adapter.refusal(ctx, tenant, pcdomain.ReferenceKindCountry, country.String())
}

func (adapter *EnabledReferences) CurrencyRefusal(ctx context.Context, tenant wfdomain.TenantID, currency wfdomain.CurrencyCode) (string, error) {
	return adapter.refusal(ctx, tenant, pcdomain.ReferenceKindCurrency, currency.String())
}

func (adapter *EnabledReferences) refusal(ctx context.Context, tenant wfdomain.TenantID, kind pcdomain.ReferenceKind, code string) (string, error) {
	commercialTenant, err := pcdomain.NewTenantID(tenant.String())
	if err != nil {
		return "", fmt.Errorf("warehouse fulfillment: enabled references: tenant: %w", err)
	}
	return adapter.gate.Refusal(ctx, commercialTenant, kind, code)
}
