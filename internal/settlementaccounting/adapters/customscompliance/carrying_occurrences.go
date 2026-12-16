package customscompliance

import (
	"context"
	"fmt"

	ccdomain "go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	ccports "go.idp.xyz/idp-parcel/internal/customscompliance/ports"
	tfdomain "go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	tfports "go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// CarryingOccurrences 把载着一件对象的发生项从运输履约与关务两侧合在一起答：报关费的价卡也可能按重量计，测量变了同样要另起采购评价。
type CarryingOccurrences struct {
	transport tfports.ChargeOccurrencesCarryingObject
	customs   ccports.CustomsChargesCarryingParcel
}

func NewCarryingOccurrences(
	transport tfports.ChargeOccurrencesCarryingObject, customs ccports.CustomsChargesCarryingParcel,
) (*CarryingOccurrences, error) {
	if transport == nil || customs == nil {
		return nil, fmt.Errorf("settlement accounting customscompliance adapter: carrying occurrences need both the transport and the customs views")
	}
	return &CarryingOccurrences{transport: transport, customs: customs}, nil
}

var _ tfports.ChargeOccurrencesCarryingObject = (*CarryingOccurrences)(nil)

func (carrying *CarryingOccurrences) ListCurrentCarrying(
	ctx context.Context, tenant tfdomain.TenantID, object tfdomain.CarriedObjectReference,
) ([]tfports.ChargeOccurrenceKey, error) {
	keys, err := carrying.transport.ListCurrentCarrying(ctx, tenant, object)
	if err != nil {
		return nil, err
	}
	customsTenant, err := ccdomain.NewTenantID(tenant.String())
	if err != nil {
		return nil, fmt.Errorf("list customs charges carrying: tenant: %w", err)
	}
	parcel, err := ccdomain.NewDeclaredParcelReference(object.String())
	if err != nil {
		return nil, fmt.Errorf("list customs charges carrying: parcel: %w", err)
	}
	charges, err := carrying.customs.ListCustomsChargesCarrying(ctx, customsTenant, parcel)
	if err != nil {
		return nil, err
	}
	for _, charge := range charges {
		occurrence, err := tfdomain.NewChargeOccurrenceReference(charge.Reference.String())
		if err != nil {
			return nil, fmt.Errorf("list customs charges carrying: occurrence: %w", err)
		}
		version, err := tfdomain.NewOccurrenceValidityVersion(charge.Version.String())
		if err != nil {
			return nil, fmt.Errorf("list customs charges carrying: version: %w", err)
		}
		keys = append(keys, tfports.ChargeOccurrenceKey{TenantID: tenant, Occurrence: occurrence, Validity: version})
	}
	return keys, nil
}
