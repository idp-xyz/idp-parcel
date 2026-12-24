package main

import (
	"net/http"

	networkhttp "go.idp.xyz/idp-parcel/internal/networkrouting/adapters/http"
	nrpostgres "go.idp.xyz/idp-parcel/internal/networkrouting/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

type networkCatalogueWiring struct {
	networkCatalog networkhttp.OperationsCatalogReader
	versionNumbers networkhttp.CatalogVersionNumberReader
	routePlans     networkhttp.RoutePlanCatalogueReader
	standings      networkhttp.ParcelRouteStandingReader
}

func init() {
	registerEndpoints(endpointFeature[networkCatalogueWiring]{
		lines: map[string]endpointLine{
			"/network-catalog": {method: http.MethodGet, face: operationsReadFace(), probe: "/network-catalog?family=node"},
			"/network-catalog/version-numbering": {
				method: http.MethodGet, face: operationsReadFace(), probe: "/network-catalog/version-numbering?family=node&code=SYN-NODE-SHA-HUB",
			},
			"/route-plans":            {method: http.MethodGet, face: operationsReadFace(), probe: "/route-plans?register=initial-route"},
			"/route-parcel-standings": {method: http.MethodGet, face: operationsReadFace()},
		},
		build: func(sources endpointSources) (networkCatalogueWiring, error) {
			networkCatalog, err := nrpostgres.NewNetworkCatalog(sources.db)
			if err != nil {
				return networkCatalogueWiring{}, err
			}
			routePlans, err := nrpostgres.NewRoutePlanCatalogue(sources.db)
			return networkCatalogueWiring{networkCatalog: networkCatalog, versionNumbers: networkCatalog, routePlans: routePlans, standings: routePlans}, err
		},
		mount: func(channels endpointChannels, wiring networkCatalogueWiring) []httpapi.BusinessEndpoint {
			return []httpapi.BusinessEndpoint{
				{Pattern: "/network-catalog", Handler: networkhttp.NewQueryNetworkCatalogEndpoint(channels.networkCatalog(), wiring.networkCatalog)},
				{Pattern: "/network-catalog/version-numbering", Handler: networkhttp.NewQueryCatalogVersionNumberingEndpoint(channels.networkCatalog(), wiring.versionNumbers)},
				{Pattern: "/route-plans", Handler: networkhttp.NewQueryRoutePlansEndpoint(channels.networkCatalog(), wiring.routePlans)},
				{Pattern: "/route-parcel-standings", Handler: networkhttp.NewQueryParcelRouteStandingsEndpoint(channels.networkCatalog(), wiring.standings)},
			}
		},
	})
}
