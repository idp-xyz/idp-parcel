package main

import (
	"context"

	shipmentapp "go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

func init() {
	registerUnwired(stalledAcceptanceWiring{stalled: unwiredStalledAcceptances{}, rerun: unwiredAcceptanceRerun{}})
}

type unwiredStalledAcceptances struct{}

func (unwiredStalledAcceptances) ListStalledAcceptances(
	context.Context, domain.ShipmentReadScope, int, cataloguepage.Query,
) (cataloguepage.Result[ports.StalledAcceptanceRecord], error) {
	return cataloguepage.Result[ports.StalledAcceptanceRecord]{}, errOrchestrationNotWired
}

type unwiredAcceptanceRerun struct{}

func (unwiredAcceptanceRerun) Handle(
	context.Context, shipmentapp.RequestAcceptanceRerunCommand,
) (shipmentapp.RequestAcceptanceRerunResult, error) {
	return shipmentapp.RequestAcceptanceRerunResult{}, errOrchestrationNotWired
}
