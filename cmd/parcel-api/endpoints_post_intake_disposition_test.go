package main

import (
	"context"
	"errors"

	shipmentapp "go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

func init() {
	registerUnwired(postIntakeDispositionWiring{decision: unwiredPostIntakeDisposition{}, completion: unwiredPostIntakeCompletion{}, requests: unwiredPostIntakeDispositionRequests{}, chains: unwiredPostIntakeDispositionChains{}})
}

type unwiredPostIntakeDisposition struct{}

func (unwiredPostIntakeDisposition) Handle(context.Context, shipmentapp.DecidePostIntakeDispositionCommand) (shipmentapp.DecidePostIntakeDispositionResult, error) {
	return shipmentapp.DecidePostIntakeDispositionResult{}, errOrchestrationNotWired
}

type unwiredPostIntakeDispositionRequests struct{}

func (unwiredPostIntakeDispositionRequests) ListUnansweredPostIntakeDispositionRequests(context.Context, domain.ShipmentReadScope, int, cataloguepage.Query) (ports.UnansweredPostIntakeDispositionRequests, error) {
	return ports.UnansweredPostIntakeDispositionRequests{}, errors.New("parcel-api: post-intake disposition requests not wired")
}

type unwiredPostIntakeDispositionChains struct{}

func (unwiredPostIntakeDispositionChains) ListVisiblePostIntakeDispositionChain(context.Context, domain.ShipmentReadScope, domain.DeclaredParcelID) ([]domain.PostIntakeDisposition, error) {
	return nil, errors.New("parcel-api: post-intake disposition chains not wired")
}

func (unwiredPostIntakeDispositionChains) ListVisiblePostIntakeCompletions(context.Context, domain.ShipmentReadScope, domain.DeclaredParcelID) ([]ports.PostIntakeCompletion, error) {
	return nil, errors.New("parcel-api: post-intake completions not wired")
}

type unwiredPostIntakeCompletion struct{}

func (unwiredPostIntakeCompletion) Handle(context.Context, shipmentapp.CompletePostIntakeDispositionCommand) (shipmentapp.CompletePostIntakeDispositionResult, error) {
	return shipmentapp.CompletePostIntakeDispositionResult{}, errOrchestrationNotWired
}
