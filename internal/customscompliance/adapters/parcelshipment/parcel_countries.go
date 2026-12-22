package parcelshipment

import (
	"context"
	"errors"
	"fmt"

	ccdomain "go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	ccports "go.idp.xyz/idp-parcel/internal/customscompliance/ports"
	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	psports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// ParcelCountries 实现 ccports.ParcelCountryView：问提供方这件包裹所在当前已接受委托的寄收两国，只译不判。
type ParcelCountries struct {
	view psports.AcceptedParcelCountryView
}

func NewParcelCountries(view psports.AcceptedParcelCountryView) (*ParcelCountries, error) {
	if view == nil {
		return nil, errors.New("customs compliance parcelshipment adapter: accepted parcel country view is nil")
	}
	return &ParcelCountries{view: view}, nil
}

var _ ccports.ParcelCountryView = (*ParcelCountries)(nil)

func (parcels *ParcelCountries) LoadParcelCountries(
	ctx context.Context,
	tenant ccdomain.TenantID,
	object ccdomain.DeclaredParcelReference,
) (ccdomain.ParcelCountries, bool, error) {
	providerTenant, err := psdomain.NewTenantID(tenant.String())
	if err != nil {
		return ccdomain.ParcelCountries{}, false, fmt.Errorf("customs compliance parcelshipment adapter: tenant: %w", err)
	}
	countries, found, err := parcels.view.FindAcceptedParcelCountries(ctx, providerTenant, object.String())
	if err != nil {
		return ccdomain.ParcelCountries{}, false, fmt.Errorf("customs compliance parcelshipment adapter: %w", err)
	}
	if !found {
		return ccdomain.ParcelCountries{}, false, nil
	}
	return ccdomain.ParcelCountries{Sender: countries.SenderCountry, Delivery: countries.DeliveryCountry}, true, nil
}
