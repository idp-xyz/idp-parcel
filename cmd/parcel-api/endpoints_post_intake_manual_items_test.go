package main

import (
	"context"
	"errors"

	shipmenthttp "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/http"
	shipmentapp "go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

func init() {
	registerUnwired(postIntakeManualItemWiring{registration: unwiredPostIntakeManualItemResult{}, items: unwiredPostIntakeManualItems{}, whereabouts: unwiredParcelWhereabouts{}})
}

type unwiredPostIntakeManualItemResult struct{}

func (unwiredPostIntakeManualItemResult) Handle(context.Context, shipmentapp.RegisterPostIntakeManualItemResultCommand) (shipmentapp.RegisterPostIntakeManualItemResultResult, error) {
	return shipmentapp.RegisterPostIntakeManualItemResultResult{}, errOrchestrationNotWired
}

type unwiredParcelWhereabouts struct{}

func (unwiredParcelWhereabouts) LoadParcelWhereabouts(context.Context, domain.TenantID, []domain.DeclaredParcelID) (map[domain.DeclaredParcelID][]domain.ParcelNodeStay, error) {
	return nil, errors.New("parcel-api: parcel whereabouts not wired")
}

type unwiredPostIntakeManualItems struct{}

var _ shipmenthttp.PostIntakeManualItemReader = unwiredPostIntakeManualItems{}

func (unwiredPostIntakeManualItems) ListPendingPostIntakeManualItems(context.Context, domain.ShipmentReadScope, int, cataloguepage.Query) (ports.PendingPostIntakeManualItems, error) {
	return ports.PendingPostIntakeManualItems{}, errors.New("parcel-api: post-intake manual items not wired")
}

func (unwiredPostIntakeManualItems) ListPostIntakeManualItemsOfParcel(context.Context, domain.ShipmentReadScope, domain.DeclaredParcelID) ([]ports.PostIntakeManualItem, error) {
	return nil, errors.New("parcel-api: post-intake manual items not wired")
}
