package main

import (
	"context"
	"errors"
	"fmt"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/cmd/internal/docnumbering"
	pspostgres "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	veidentity "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/identity"
	veps "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/parcelshipment"
	vepostgres "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/postgres"
	visibilityapp "go.idp.xyz/idp-parcel/internal/visibilityexception/application"
)

// signalPlacementFaces 把立案与并进已有案件各包进一笔事务：案件、它的单据号与「这条信号归它」同生共死。
type signalPlacementFaces struct {
	establishment customsDecisionTransaction[visibilityapp.EstablishCaseCommand, visibilityapp.PlaceSignalResult]
	attachment    customsDecisionTransaction[visibilityapp.AttachSignalCommand, visibilityapp.PlaceSignalResult]
}

func (faces signalPlacementFaces) Establish(ctx context.Context, command visibilityapp.EstablishCaseCommand) (visibilityapp.PlaceSignalResult, error) {
	return faces.establishment.Handle(ctx, command)
}

func (faces signalPlacementFaces) Attach(ctx context.Context, command visibilityapp.AttachSignalCommand) (visibilityapp.PlaceSignalResult, error) {
	return faces.attachment.Handle(ctx, command)
}

// buildSignalPlacementFaces 装配两口背后的真编排。人立的案件与分诊规则立的从同一处取标识与单据号，两种案件排在同一条号上。
func buildSignalPlacementFaces(db *bentopg.DB, numbers docnumbering.Components) (signalPlacementFaces, error) {
	none := signalPlacementFaces{}
	episodes, err := vepostgres.NewSignalEpisodes(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: signal episodes: %w", err)
	}
	signals, err := vepostgres.NewCaseSignals(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: case signals: %w", err)
	}
	cases, err := vepostgres.NewExceptionCaseStore(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: exception cases: %w", err)
	}
	requests, err := pspostgres.NewShipmentRequests(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: signal placement shipment requests: %w", err)
	}
	customers, err := veps.NewParcelCustomerAccountLookup(requests)
	if err != nil {
		return none, fmt.Errorf("parcel-api: signal placement customer accounts: %w", err)
	}
	identities, err := veidentity.NewExceptionCases()
	if err != nil {
		return none, fmt.Errorf("parcel-api: exception case identities: %w", err)
	}
	if numbers.Assigner == nil {
		return none, errors.New("parcel-api: placing signals needs the document numbering components")
	}
	caseNumbers, err := vepostgres.NewDocumentNumbers(db, numbers.Assigner)
	if err != nil {
		return none, fmt.Errorf("parcel-api: exception case document numbers: %w", err)
	}
	handler, err := visibilityapp.NewPlaceSignalHandler(visibilityapp.PlaceSignalDeps{
		Episodes: episodes, Signals: signals, Cases: cases, Customers: customers,
		Identities: identities, CaseNumbers: caseNumbers, Clock: systemClock{},
	})
	if err != nil {
		return none, fmt.Errorf("parcel-api: place signal: %w", err)
	}
	unsettled := func(result visibilityapp.PlaceSignalResult) bool {
		return result.Outcome() == visibilityapp.PlaceSignalUndecided || result.Outcome() == visibilityapp.PlacedCaseNumberingCollided
	}
	transactor := db.Transactor()
	return signalPlacementFaces{
		establishment: customsDecisionTransaction[visibilityapp.EstablishCaseCommand, visibilityapp.PlaceSignalResult]{
			transactor: transactor, handle: handler.Establish, rollBack: unsettled,
		},
		attachment: customsDecisionTransaction[visibilityapp.AttachSignalCommand, visibilityapp.PlaceSignalResult]{
			transactor: transactor, handle: handler.Attach, rollBack: unsettled,
		},
	}, nil
}
