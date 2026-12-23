package main

import (
	"net/http"

	shipmenthttp "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/http"
	pspostgres "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	shipmentapp "go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
	tfhttp "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/http"
	tfpostgres "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/postgres"
	tfapp "go.idp.xyz/idp-parcel/internal/transportfulfillment/application"
)

// stalledWorkWiring 装停滞清单的两个读口：久等不决的委托归 parcel-shipment，停在路上的货归 transport-fulfillment。两边各答各的，
// 合成一页是管理台的事。
type stalledWorkWiring struct {
	undecided shipmenthttp.UndecidedRequestReader
	objects   tfhttp.StalledObjectReader
}

func init() {
	registerEndpoints(endpointFeature[stalledWorkWiring]{
		lines: map[string]endpointLine{
			"/undecided-shipment-requests": {method: http.MethodGet, face: operationsReadFace()},
			"/stalled-transport-objects":   {method: http.MethodGet, face: operationsReadFace()},
		},
		build: func(sources endpointSources) (stalledWorkWiring, error) {
			views, err := pspostgres.NewShipmentRequestViews(sources.db)
			if err != nil {
				return stalledWorkWiring{}, err
			}
			undecided, err := shipmentapp.NewListUndecidedRequestsHandler(views, systemClock{})
			if err != nil {
				return stalledWorkWiring{}, err
			}
			records, err := tfpostgres.NewReviewCatalogue(sources.db)
			if err != nil {
				return stalledWorkWiring{}, err
			}
			objects, err := tfapp.NewListStalledObjectsHandler(records, systemClock{})
			if err != nil {
				return stalledWorkWiring{}, err
			}
			return stalledWorkWiring{undecided: undecided, objects: objects}, nil
		},
		mount: func(channels endpointChannels, wiring stalledWorkWiring) []httpapi.BusinessEndpoint {
			return []httpapi.BusinessEndpoint{
				{Pattern: "/undecided-shipment-requests", Handler: shipmenthttp.NewQueryUndecidedRequestsEndpoint(channels.shipmentViews(), wiring.undecided)},
				{Pattern: "/stalled-transport-objects", Handler: tfhttp.NewQueryStalledObjectsEndpoint(channels.transportCatalogue(), wiring.objects)},
			}
		},
	})
}
