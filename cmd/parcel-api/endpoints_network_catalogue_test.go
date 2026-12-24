package main

func init() {
	registerUnwired(networkCatalogueWiring{
		networkCatalog: unwiredNetworkCatalogue{}, versionNumbers: unwiredNetworkCatalogue{}, routePlans: unwiredRoutePlans{}, standings: unwiredRoutePlans{},
	})
}
