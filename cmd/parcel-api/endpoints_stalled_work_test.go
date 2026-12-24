package main

import (
	"context"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	tfdomain "go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	tfports "go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

func init() {
	registerUnwired(stalledWorkWiring{objects: unwiredStalledObjects{}})
}

type unwiredStalledObjects struct{}

func (unwiredStalledObjects) ListStalledObjects(
	context.Context, tfdomain.TenantID, customerscope.Visibility, int, cataloguepage.Query,
) (cataloguepage.Result[tfports.StalledObjectRow], error) {
	return cataloguepage.Result[tfports.StalledObjectRow]{}, errOrchestrationNotWired
}
