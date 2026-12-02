package main

func init() {
	registerUnwired(trackingSourceEndpointWiring{
		registration: unwiredTrackingSourceEndpointRegistration{},
		endpoints:    unwiredTrackingSourceEndpoints{},
	})
}
