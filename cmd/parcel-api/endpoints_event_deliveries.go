package main

import (
	"net/http"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	"go.idp.xyz/idp-parcel/internal/platform/dispatch/dispatchhttp"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

// 事件投递各口：派发预算耗尽而停放的信封，查阅与「重新投递」。停放表是派发一拍自有的技术表，不属任何限界上下文，所以不经
// endpointChannels 里某个上下文的 Intake，认证件由本特性从生产共享的操作者铸造器自建（ownIntake），装配测试里恒为未配置即拒。

type eventDeliveriesWiring struct {
	list       http.Handler
	redelivery http.Handler
}

func init() {
	registerEndpoints(endpointFeature[eventDeliveriesWiring]{
		lines: map[string]endpointLine{
			"/event-deliveries":              {method: http.MethodGet, face: operationsReadFace(), ownIntake: true},
			"/event-deliveries/redeliveries": {method: http.MethodPost, face: decisionFace(accessidentity.DecisionEnvelopeRedelivery), ownIntake: true},
		},
		build: func(sources endpointSources) (eventDeliveriesWiring, error) {
			return buildEventDeliveriesHandlers(sources.db, sources.operatorMinter)
		},
		mount: func(_ endpointChannels, wiring eventDeliveriesWiring) []httpapi.BusinessEndpoint {
			return []httpapi.BusinessEndpoint{
				// 路径写成字面量：管理台路径门禁只认端点表上的字符串，不认常量引用；与 dispatchhttp 的路径常量同一批，
				// 由 assemble_event_deliveries_test.go 钉住两边一致。
				{Pattern: "/event-deliveries", Handler: dispatchhttp.HandlerOrUnconfigured(wiring.list, http.MethodGet)},
				{Pattern: "/event-deliveries/redeliveries", Handler: dispatchhttp.HandlerOrUnconfigured(wiring.redelivery, http.MethodPost)},
			}
		},
	})
}
