package main

import (
	"net/http"

	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
	tfhttp "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/http"
	tfpostgres "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/postgres"
	tfapp "go.idp.xyz/idp-parcel/internal/transportfulfillment/application"
)

// stalledWorkWiring 装「停在路上的货」的读口。没受理的委托在等谁写在运单列表上，不另立一份清单。
type stalledWorkWiring struct {
	objects tfhttp.StalledObjectReader
}

func init() {
	registerEndpoints(endpointFeature[stalledWorkWiring]{
		lines: map[string]endpointLine{
			"/stalled-transport-objects": {method: http.MethodGet, face: operationsReadFace()},
		},
		build: func(sources endpointSources) (stalledWorkWiring, error) {
			records, err := tfpostgres.NewReviewCatalogue(sources.db)
			if err != nil {
				return stalledWorkWiring{}, err
			}
			objects, err := tfapp.NewListStalledObjectsHandler(records, systemClock{})
			if err != nil {
				return stalledWorkWiring{}, err
			}
			return stalledWorkWiring{objects: objects}, nil
		},
		mount: func(channels endpointChannels, wiring stalledWorkWiring) []httpapi.BusinessEndpoint {
			return []httpapi.BusinessEndpoint{
				{Pattern: "/stalled-transport-objects", Handler: tfhttp.NewQueryStalledObjectsEndpoint(channels.transportCatalogue(), wiring.objects)},
			}
		},
	})
}
