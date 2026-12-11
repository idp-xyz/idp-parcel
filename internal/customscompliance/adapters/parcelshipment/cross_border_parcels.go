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

// CrossBorderParcels 实现 ccports.CrossBorderParcelSource：问提供方当前已接受委托里寄收两国不同的包裹，逐字段译过来。只译不判。
type CrossBorderParcels struct {
	listing psports.CrossBorderAcceptedParcelListing
}

func NewCrossBorderParcels(listing psports.CrossBorderAcceptedParcelListing) (*CrossBorderParcels, error) {
	if listing == nil {
		return nil, errors.New("customs compliance parcelshipment adapter: cross-border accepted parcel listing is nil")
	}
	return &CrossBorderParcels{listing: listing}, nil
}

var _ ccports.CrossBorderParcelSource = (*CrossBorderParcels)(nil)

func (parcels *CrossBorderParcels) ListCrossBorderAcceptedParcels(
	ctx context.Context,
	tenant ccdomain.TenantID,
	after *ccports.CrossBorderParcelCursor,
	limit int,
) ([]ccports.CrossBorderParcel, error) {
	providerTenant, err := psdomain.NewTenantID(tenant.String())
	if err != nil {
		return nil, fmt.Errorf("customs compliance parcelshipment adapter: tenant: %w", err)
	}
	var providerAfter *psports.CrossBorderAcceptedParcelCursor
	if after != nil {
		providerAfter = &psports.CrossBorderAcceptedParcelCursor{
			SubmittedAt: after.SubmittedAt, ShipmentRequestID: after.ShipmentRequest, Parcel: after.Parcel,
		}
	}
	listed, err := parcels.listing.ListCrossBorderAcceptedParcels(ctx, providerTenant, providerAfter, limit)
	if err != nil {
		return nil, fmt.Errorf("customs compliance parcelshipment adapter: %w", err)
	}
	translated := make([]ccports.CrossBorderParcel, 0, len(listed))
	for _, row := range listed {
		translated = append(translated, ccports.CrossBorderParcel{
			ShipmentRequest: row.ShipmentRequestID,
			DocumentNumber:  row.DocumentNumber,
			Customer:        row.CustomerAccount,
			Parcel:          row.Parcel,
			SenderCountry:   row.SenderCountry,
			DeliveryCountry: row.DeliveryCountry,
			SubmittedAt:     row.SubmittedAt,
		})
	}
	return translated, nil
}
