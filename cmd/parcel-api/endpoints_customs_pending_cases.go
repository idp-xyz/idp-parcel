package main

import (
	"fmt"
	"net/http"

	customshttp "go.idp.xyz/idp-parcel/internal/customscompliance/adapters/http"
	ccparcelshipment "go.idp.xyz/idp-parcel/internal/customscompliance/adapters/parcelshipment"
	ccpostgres "go.idp.xyz/idp-parcel/internal/customscompliance/adapters/postgres"
	ccapplication "go.idp.xyz/idp-parcel/internal/customscompliance/application"
	pspostgres "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

// 待建清关单（GET /customs-pending-case-parcels）：customs-cases 页「待建清关单」签的读口。它读的是应用编排——跨着 parcel-shipment
// 的已接受委托与关务的规则册、案件册拼答案——所以另立一个特性，不塞进只接读面的关务记录那一族。
type customsPendingCasesWiring struct {
	pending customshttp.PendingCaseParcelReader
}

func init() {
	registerEndpoints(endpointFeature[customsPendingCasesWiring]{
		lines: map[string]endpointLine{
			"/customs-pending-case-parcels": {method: http.MethodGet, face: operationsReadFace()},
		},
		build: func(sources endpointSources) (customsPendingCasesWiring, error) {
			requests, err := pspostgres.NewShipmentRequests(sources.db)
			if err != nil {
				return customsPendingCasesWiring{}, fmt.Errorf("parcel-api: shipment requests: %w", err)
			}
			parcels, err := ccparcelshipment.NewCrossBorderParcels(requests)
			if err != nil {
				return customsPendingCasesWiring{}, err
			}
			rules, err := ccpostgres.NewCaseRequirementView(sources.db)
			if err != nil {
				return customsPendingCasesWiring{}, err
			}
			cases, err := ccpostgres.NewParcelCaseDirections(sources.db)
			if err != nil {
				return customsPendingCasesWiring{}, err
			}
			coverages, err := ccpostgres.NewJurisdictionCoverages(sources.db)
			if err != nil {
				return customsPendingCasesWiring{}, err
			}
			pending, err := ccapplication.NewListPendingCaseParcelsHandler(ccapplication.ListPendingCaseParcelsDeps{
				Rules: rules, Parcels: parcels, Cases: cases, Coverages: coverages, Clock: systemClock{},
			})
			if err != nil {
				return customsPendingCasesWiring{}, err
			}
			return customsPendingCasesWiring{pending: pending}, nil
		},
		mount: func(channels endpointChannels, wiring customsPendingCasesWiring) []httpapi.BusinessEndpoint {
			return []httpapi.BusinessEndpoint{
				{Pattern: "/customs-pending-case-parcels", Handler: customshttp.NewQueryPendingCaseParcelsEndpoint(channels.complianceRules(), wiring.pending)},
			}
		},
	})
}
