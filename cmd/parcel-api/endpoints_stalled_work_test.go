package main

import (
	"context"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	tfdomain "go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	tfports "go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

func init() {
	registerUnwired(stalledWorkWiring{undecided: unwiredUndecidedRequests{}, objects: unwiredStalledObjects{}})
}

type unwiredUndecidedRequests struct{}

func (unwiredUndecidedRequests) ListUndecidedRequests(
	context.Context, domain.ShipmentReadScope, int, cataloguepage.Query,
) (cataloguepage.Result[ports.UndecidedRequestRecord], error) {
	return cataloguepage.Result[ports.UndecidedRequestRecord]{}, errOrchestrationNotWired
}

type unwiredStalledObjects struct{}

func (unwiredStalledObjects) ListStalledObjects(
	context.Context, tfdomain.TenantID, customerscope.Visibility, int, cataloguepage.Query,
) (cataloguepage.Result[tfports.StalledObjectRow], error) {
	return cataloguepage.Result[tfports.StalledObjectRow]{}, errOrchestrationNotWired
}
