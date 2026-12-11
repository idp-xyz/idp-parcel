package main

import (
	"net/http"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
	tfhttp "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/http"
)

type segmentSelfPerformanceWiring struct {
	declaration tfhttp.SegmentSelfPerformanceDeclarer
	withdrawal  tfhttp.SegmentSelfPerformanceWithdrawer
}

func init() {
	registerEndpoints(endpointFeature[segmentSelfPerformanceWiring]{
		lines: map[string]endpointLine{
			"/transport-fulfillment-segment-self-performance-declarations": {
				method: http.MethodPost, face: decisionFace(accessidentity.DecisionFulfillmentSegmentSelfPerformanceDeclaration),
			},
			"/transport-fulfillment-segment-self-performance-withdrawals": {
				method: http.MethodPost, face: decisionFace(accessidentity.DecisionFulfillmentSegmentSelfPerformanceWithdrawal),
			},
		},
		build: func(sources endpointSources) (segmentSelfPerformanceWiring, error) {
			declarer, withdrawer, err := buildSegmentSelfPerformance(sources.db)
			return segmentSelfPerformanceWiring{declaration: declarer, withdrawal: withdrawer}, err
		},
		mount: func(channels endpointChannels, wiring segmentSelfPerformanceWiring) []httpapi.BusinessEndpoint {
			return []httpapi.BusinessEndpoint{
				// 声明本段由本公司自营与解除它：说一段由租户自己的人与车完成、或撤回这一说法，是操作者做出的生产决定，挂「运营决定」能力面
				// 的各自一种；能采用委托的不因此能声明自营，能声明的不因此能解除。写开关换不了它们（ADR-0150 决定三）。
				{Pattern: "/transport-fulfillment-segment-self-performance-declarations", Handler: tfhttp.NewDeclareSegmentSelfPerformanceEndpoint(channels.operatorDecisions.transport, wiring.declaration)},
				{Pattern: "/transport-fulfillment-segment-self-performance-withdrawals", Handler: tfhttp.NewWithdrawSegmentSelfPerformanceEndpoint(channels.operatorDecisions.transport, wiring.withdrawal)},
			}
		},
	})
}
