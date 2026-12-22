package main

import (
	"net/http"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
	settlementhttp "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/http"
)

// 索赔赔付核定：看一项索赔按条款该赔多少、核定、查核定册。核定是单独授予的一种运营决定，两个查看口挂操作者查阅读。
func init() {
	registerEndpoints(endpointFeature[claimCompensationWiring]{
		lines: map[string]endpointLine{
			"/settlement-claim-compensation":           {method: http.MethodGet, face: operationsReadFace(), probe: "/settlement-claim-compensation?batch=SYN-PROBE&item=SYN-PROBE"},
			"/settlement-claim-compensations":          {method: http.MethodGet, face: operationsReadFace()},
			"/settlement-claim-compensation-decisions": {method: http.MethodPost, face: decisionFace(accessidentity.DecisionClaimCompensation)},
		},
		build: func(sources endpointSources) (claimCompensationWiring, error) {
			return buildClaimCompensations(sources.db)
		},
		mount: func(channels endpointChannels, wiring claimCompensationWiring) []httpapi.BusinessEndpoint {
			return []httpapi.BusinessEndpoint{
				{Pattern: "/settlement-claim-compensation", Handler: settlementhttp.NewQueryClaimCompensationEndpoint(channels.settlementCatalogue(), wiring.standing)},
				{Pattern: "/settlement-claim-compensations", Handler: settlementhttp.NewQueryClaimCompensationsEndpoint(channels.settlementCatalogue(), wiring.catalogue)},
				{Pattern: "/settlement-claim-compensation-decisions", Handler: settlementhttp.NewDecideClaimCompensationEndpoint(channels.operatorDecisions.settlement.WithCustomerObjects(wiring.customerObjects), wiring.decisions)},
			}
		},
	})
}
