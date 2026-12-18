package parcelpricing

import (
	"context"
	"fmt"

	ppdomain "go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	ppports "go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	saports "go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// ChargeCodeCatalogueAdapter 实现 saports.PricingChargeCodeCatalogue：映射登记向计价问一个码在不在计价费用代码目录里。内置的
// 最低、最高收费两码由产品带着，不必登也算在册，判据照计价自己的。
type ChargeCodeCatalogueAdapter struct {
	catalogue ppports.ChargeCodeCatalogue
}

var _ saports.PricingChargeCodeCatalogue = (*ChargeCodeCatalogueAdapter)(nil)

func NewChargeCodeCatalogueAdapter(catalogue ppports.ChargeCodeCatalogue) (*ChargeCodeCatalogueAdapter, error) {
	if catalogue == nil {
		return nil, fmt.Errorf("settlement accounting parcelpricing adapter: charge code catalogue is nil")
	}
	return &ChargeCodeCatalogueAdapter{catalogue: catalogue}, nil
}

func (adapter *ChargeCodeCatalogueAdapter) PricingChargeCodeCatalogued(
	ctx context.Context,
	tenant sadomain.TenantID,
	code sadomain.PricingChargeCode,
) (bool, error) {
	if ppdomain.IsBuiltInChargeCode(code.String()) {
		return true, nil
	}
	ppTenant, err := ppdomain.NewTenantID(tenant.String())
	if err != nil {
		return false, fmt.Errorf("pricing charge code catalogue: tenant: %w", err)
	}
	missing, err := adapter.catalogue.UncataloguedChargeCodes(ctx, ppTenant, []string{code.String()})
	if err != nil {
		return false, fmt.Errorf("pricing charge code catalogue: %w", err)
	}
	return len(missing) == 0, nil
}
