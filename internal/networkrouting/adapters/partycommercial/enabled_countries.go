package partycommercial

import (
	"context"
	"errors"
	"fmt"

	nrdomain "go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	nrports "go.idp.xyz/idp-parcel/internal/networkrouting/ports"
	pcapplication "go.idp.xyz/idp-parcel/internal/partycommercial/application"
	pcdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

// EnabledCountries 把参与方与商业的启用范围门接成本上下文的 EnabledCountries 端口。只翻译租户与种类，判法一格不加：
// 什么算启用着（登记那一刻、未配置与已停用同样不收）只在提供方一处定。
type EnabledCountries struct {
	gate pcapplication.EnabledReferences
}

var _ nrports.EnabledCountries = (*EnabledCountries)(nil)

func NewEnabledCountries(gate pcapplication.EnabledReferences) (*EnabledCountries, error) {
	if gate == nil {
		return nil, errors.New("network routing partycommercial adapter: enabled references gate is required")
	}
	return &EnabledCountries{gate: gate}, nil
}

func (adapter *EnabledCountries) CountryRefusal(ctx context.Context, tenant nrdomain.TenantID, country string) (string, error) {
	commercialTenant, err := pcdomain.NewTenantID(tenant.String())
	if err != nil {
		return "", fmt.Errorf("network routing partycommercial adapter: tenant: %w", err)
	}
	return adapter.gate.Refusal(ctx, commercialTenant, pcdomain.ReferenceKindCountry, country)
}
