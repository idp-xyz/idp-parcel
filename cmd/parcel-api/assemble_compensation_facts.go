package main

import (
	"fmt"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	pppostgres "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/postgres"
	pspostgres "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	sanodeops "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/nodeoperations"
	sapricing "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/parcelpricing"
	saparcelshipment "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/parcelshipment"
	sapostgres "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	saports "go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// compensationFacts 是按赔付条款算一件包裹要读的那几样，赔给客户的与向供应商追的读同一份。
type compensationFacts struct {
	shipments      *pspostgres.ShipmentRequests
	rates          saports.OperatingRateView
	conversions    saports.OperatingConversionStore
	declaredValues saports.ParcelDeclaredValueView
	weights        saports.CompensationWeightView
}

func buildCompensationFacts(db *bentopg.DB) (compensationFacts, error) {
	fail := func(what string, err error) (compensationFacts, error) {
		return compensationFacts{}, fmt.Errorf("parcel-api: compensation facts: %s: %w", what, err)
	}
	shipments, err := pspostgres.NewShipmentRequests(db)
	if err != nil {
		return fail("shipment requests", err)
	}
	reviews, err := pppostgres.NewReferenceSeriesReviews(db)
	if err != nil {
		return fail("reference series reviews", err)
	}
	versions, err := pppostgres.NewReferenceSeriesVersions(db)
	if err != nil {
		return fail("reference series versions", err)
	}
	rates, err := sapricing.NewOperatingRateAdapter(reviews, versions)
	if err != nil {
		return fail("rates", err)
	}
	conversions, err := sapostgres.NewOperatingConversions(db)
	if err != nil {
		return fail("conversions", err)
	}
	declaredValues, err := saparcelshipment.NewParcelDeclaredValues(shipments, rates)
	if err != nil {
		return fail("declared values", err)
	}
	measurements, err := currentParcelMeasurementQuery(db)
	if err != nil {
		return compensationFacts{}, err
	}
	measured, err := sanodeops.NewCurrentParcelWeights(measurements)
	if err != nil {
		return fail("measured weights", err)
	}
	weights, err := saparcelshipment.NewCompensationWeights(measured, shipments)
	if err != nil {
		return fail("weights", err)
	}
	return compensationFacts{
		shipments: shipments, rates: rates, conversions: conversions, declaredValues: declaredValues, weights: weights,
	}, nil
}
