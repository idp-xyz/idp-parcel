package main

func init() {
	registerUnwired(trackingSourceEndpointWiring{
		registration: unwiredTrackingSourceEndpointRegistration{},
		sources:      unwiredTrackingSources{},
	})
}
