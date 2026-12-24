package main

import (
	"net/http"

	shipmenthttp "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/http"
	pspostgres "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

// unlabelledShipmentsWiring 装「还要出面单的委托」读口（dox/contexts/parcel-shipment.md「面单交易与继续尝试」）。
type unlabelledShipmentsWiring struct {
	unlabelled shipmenthttp.UnlabelledShipmentsReader
}

func init() {
	registerEndpoints(endpointFeature[unlabelledShipmentsWiring]{
		lines: map[string]endpointLine{
			"/unlabelled-shipments": {method: http.MethodGet, face: operationsReadFace()},
		},
		build: func(sources endpointSources) (unlabelledShipmentsWiring, error) {
			views, err := pspostgres.NewShipmentRequestViews(sources.db)
			return unlabelledShipmentsWiring{unlabelled: views}, err
		},
		mount: func(channels endpointChannels, wiring unlabelledShipmentsWiring) []httpapi.BusinessEndpoint {
			return []httpapi.BusinessEndpoint{
				{Pattern: "/unlabelled-shipments", Handler: shipmenthttp.NewQueryUnlabelledShipmentsEndpoint(channels.shipmentViews(), wiring.unlabelled)},
			}
		},
	})
}
