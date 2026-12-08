package main

import (
	"net/http"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	nodeopshttp "go.idp.xyz/idp-parcel/internal/nodeoperations/adapters/http"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

type receptionWiring struct {
	reception nodeopshttp.ReceptionHandler
}

func init() {
	registerEndpoints(endpointFeature[receptionWiring]{
		lines: map[string]endpointLine{
			"/node-operations/receptions": {method: http.MethodPost, face: workFactFace(accessidentity.WorkScopeNode)},
			// 网点没有作业终端时照现场单据手工登记，同走一个收寄编排；节点取载荷，录入人取出示的操作者。
			"/node-operations/manual-receptions": {method: http.MethodPost, face: decisionFace(accessidentity.DecisionManualReceptionEntry)},
		},
		build: func(sources endpointSources) (receptionWiring, error) {
			reception, err := buildReceptionOrchestration(sources.db)
			return receptionWiring{reception: reception}, err
		},
		mount: func(channels endpointChannels, wiring receptionWiring) []httpapi.BusinessEndpoint {
			receptionIntake := nodeopshttp.ReceptionIntake(nodeopshttp.UnconfiguredIntake{})
			if channels.workFactReception != nil {
				receptionIntake = channels.workFactReception
			}
			manual := nodeopshttp.ManualReceptionIntake(channels.operatorDecisions.nodeOperations)
			return []httpapi.BusinessEndpoint{
				{Pattern: "/node-operations/receptions", Handler: nodeopshttp.NewReceiveDeliveredUnitEndpoint(receptionIntake, wiring.reception)},
				{Pattern: "/node-operations/manual-receptions", Handler: nodeopshttp.NewReceiveManuallyEnteredUnitEndpoint(manual, wiring.reception)},
			}
		},
	})
}
