package main

import (
	"context"
	"errors"

	nrapplication "go.idp.xyz/idp-parcel/internal/networkrouting/application"
	"go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	"go.idp.xyz/idp-parcel/internal/networkrouting/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
)

func init() {
	registerUnwired(initialRouteTieWiring{
		decider: unwiredInitialRouteTieDecision{}, ties: unwiredInitialRouteTies{}, notFormed: unwiredInitialRoutesNotFormed{},
	})
}

type unwiredInitialRouteTieDecision struct{}

func (unwiredInitialRouteTieDecision) Decide(context.Context, nrapplication.DecideInitialRouteCommand) (nrapplication.DecideInitialRouteResult, error) {
	return nrapplication.DecideInitialRouteResult{}, errOrchestrationNotWired
}

type unwiredInitialRouteTies struct{}

func (unwiredInitialRouteTies) ListInitialRouteTies(
	context.Context, domain.TenantID, customerscope.Visibility, int, cataloguepage.Query,
) (cataloguepage.Result[ports.InitialRouteTieCatalogueRow], error) {
	return cataloguepage.Result[ports.InitialRouteTieCatalogueRow]{}, errors.New("parcel-api: initial route tie catalogue not wired")
}

type unwiredInitialRoutesNotFormed struct{}

func (unwiredInitialRoutesNotFormed) ListInitialRoutesNotFormed(
	context.Context, domain.TenantID, customerscope.Visibility, int, cataloguepage.Query,
) (cataloguepage.Result[ports.InitialRouteNotFormedCatalogueRow], error) {
	return cataloguepage.Result[ports.InitialRouteNotFormedCatalogueRow]{}, errors.New("parcel-api: initial routes not formed catalogue not wired")
}
