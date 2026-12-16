package customscompliance

import (
	"context"
	"fmt"

	ccdomain "go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	saports "go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// DeclaredParcels 实现 saports.DeclaredParcelsView：一个报关批次载着哪几件。
type DeclaredParcels struct {
	units DeclarationUnitReader
}

func NewDeclaredParcels(units DeclarationUnitReader) (*DeclaredParcels, error) {
	if units == nil {
		return nil, fmt.Errorf("settlement accounting customscompliance adapter: declared parcels need the declaration units")
	}
	return &DeclaredParcels{units: units}, nil
}

var _ saports.DeclaredParcelsView = (*DeclaredParcels)(nil)

func (view *DeclaredParcels) DeclaredParcels(ctx context.Context, tenant sadomain.TenantID, declaration string) ([]string, bool, error) {
	customsTenant, err := ccdomain.NewTenantID(tenant.String())
	if err != nil {
		return nil, false, fmt.Errorf("declared parcels: tenant: %w", err)
	}
	unitID, err := ccdomain.NewDeclarationUnitID(declaration)
	if err != nil {
		// 写法立不起来的批次号就是没有这个批次，是登记的人填错了，不是依赖坏了。
		return nil, false, nil
	}
	unit, found, err := view.units.FindByID(ctx, customsTenant, unitID)
	if err != nil || !found {
		return nil, false, err
	}
	members := unit.Members()
	parcels := make([]string, 0, len(members))
	for _, member := range members {
		parcels = append(parcels, member.String())
	}
	return parcels, true, nil
}
