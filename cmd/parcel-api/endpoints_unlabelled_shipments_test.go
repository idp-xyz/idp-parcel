package main

import (
	"context"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

func init() {
	registerUnwired(unlabelledShipmentsWiring{unlabelled: unwiredUnlabelledShipments{}})
}

type unwiredUnlabelledShipments struct{}

func (unwiredUnlabelledShipments) ListUnlabelledShipments(
	context.Context, domain.ShipmentReadScope, int, cataloguepage.Query,
) (cataloguepage.Result[ports.UnlabelledShipmentRecord], error) {
	return cataloguepage.Result[ports.UnlabelledShipmentRecord]{}, errOrchestrationNotWired
}
