package main

import (
	"net/http"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	nodeopshttp "go.idp.xyz/idp-parcel/internal/nodeoperations/adapters/http"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

type manualConsolidationWiring struct {
	handler nodeopshttp.ConsolidationHandler
}

func init() {
	registerEndpoints(endpointFeature[manualConsolidationWiring]{
		lines: map[string]endpointLine{
			"/node-operations/manual-consolidation-work": {method: http.MethodPost, face: decisionFace(accessidentity.DecisionManualConsolidationEntry)},
		},
		build: func(sources endpointSources) (manualConsolidationWiring, error) {
			handler, err := buildConsolidationOrchestration(sources.db)
			return manualConsolidationWiring{handler: handler}, err
		},
		mount: func(channels endpointChannels, wiring manualConsolidationWiring) []httpapi.BusinessEndpoint {
			intake := nodeopshttp.ManualConsolidationIntake(channels.operatorDecisions.nodeOperations)
			return []httpapi.BusinessEndpoint{
				{Pattern: "/node-operations/manual-consolidation-work", Handler: nodeopshttp.NewManualConsolidationEndpoint(intake, wiring.handler)},
			}
		},
	})
}
