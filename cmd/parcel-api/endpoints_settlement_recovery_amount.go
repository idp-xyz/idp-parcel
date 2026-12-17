package main

import (
	"net/http"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
	settlementhttp "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/http"
)

// 应追偿金额：看一项追偿按供应商协议该要多少、核定。核定是单独授予的一种运营决定。
func init() {
	registerEndpoints(endpointFeature[recoveryAmountWiring]{
		lines: map[string]endpointLine{
			"/settlement-recovery-amount":           {method: http.MethodGet, face: operationsReadFace(), probe: "/settlement-recovery-amount?matter=SYN-PROBE"},
			"/settlement-recovery-amount-decisions": {method: http.MethodPost, face: decisionFace(accessidentity.DecisionRecoveryAmount)},
		},
		build: func(sources endpointSources) (recoveryAmountWiring, error) {
			return buildRecoveryAmounts(sources.db)
		},
		mount: func(channels endpointChannels, wiring recoveryAmountWiring) []httpapi.BusinessEndpoint {
			return []httpapi.BusinessEndpoint{
				{Pattern: "/settlement-recovery-amount", Handler: settlementhttp.NewQueryRecoveryAmountEndpoint(channels.settlementCatalogue(), wiring.standing)},
				{Pattern: "/settlement-recovery-amount-decisions", Handler: settlementhttp.NewDecideRecoveryAmountEndpoint(channels.operatorDecisions.settlement, wiring.decisions)},
			}
		},
	})
}
