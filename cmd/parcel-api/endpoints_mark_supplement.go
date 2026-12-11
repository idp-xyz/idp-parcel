package main

import (
	"net/http"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	nodeopshttp "go.idp.xyz/idp-parcel/internal/nodeoperations/adapters/http"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

type markSupplementWiring struct {
	markSupplement nodeopshttp.MarkSupplementHandler
}

func init() {
	registerEndpoints(endpointFeature[markSupplementWiring]{
		lines: map[string]endpointLine{
			// 补录货物上的号码是照货物写下观察，与手工登记收寄同一种运营决定：能照收货单据录一次送站的人，也就能照货物把号补上。
			"/node-operations/mark-supplements": {method: http.MethodPost, face: decisionFace(accessidentity.DecisionManualReceptionEntry)},
		},
		build: func(sources endpointSources) (markSupplementWiring, error) {
			markSupplement, err := buildMarkSupplementOrchestration(sources.db)
			return markSupplementWiring{markSupplement: markSupplement}, err
		},
		mount: func(channels endpointChannels, wiring markSupplementWiring) []httpapi.BusinessEndpoint {
			intake := nodeopshttp.MarkSupplementIntake(channels.operatorDecisions.nodeOperations)
			return []httpapi.BusinessEndpoint{
				{Pattern: "/node-operations/mark-supplements", Handler: nodeopshttp.NewSupplementMarkEndpoint(intake, wiring.markSupplement)},
			}
		},
	})
}
