package main

import (
	"net/http"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	shipmenthttp "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/http"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

type labelManifestWiring struct {
	manifests     shipmenthttp.LabelManifestOperator
	manifestViews shipmenthttp.LabelManifestsReader
}

func init() {
	registerEndpoints(endpointFeature[labelManifestWiring]{
		lines: map[string]endpointLine{
			"/label-manifests/establishments":     {method: http.MethodPost, face: decisionFace(accessidentity.DecisionLabelTransactionOperation)},
			"/label-manifests/channel-dispatches": {method: http.MethodPost, face: decisionFace(accessidentity.DecisionLabelTransactionOperation)},
			"/label-manifests/channel-results":    {method: http.MethodPost, face: decisionFace(accessidentity.DecisionLabelChannelResultEntry)},
			"/label-manifests":                    {method: http.MethodGet, face: operationsReadFace()},
		},
		build: func(sources endpointSources) (labelManifestWiring, error) {
			chain, err := buildLabelManifestOrchestration(sources.db, productLabelChannelGateways())
			return labelManifestWiring{manifests: chain.Operator, manifestViews: chain.Manifests}, err
		},
		mount: func(channels endpointChannels, wiring labelManifestWiring) []httpapi.BusinessEndpoint {
			intake := channels.operatorDecisions.shipment
			return []httpapi.BusinessEndpoint{
				// 渠道交接清单：把一批买到的面单汇成一张交给渠道。授予不另立：建立与发往渠道凭
				// accessidentity.DecisionLabelTransactionOperation，照渠道回执录入结果（连同上传清单文件）凭
				// accessidentity.DecisionLabelChannelResultEntry。清单文件经 `/label-documents` 按摘要下载。
				{Pattern: "/label-manifests/establishments", Handler: shipmenthttp.NewEstablishLabelManifestEndpoint(intake, wiring.manifests)},
				{Pattern: "/label-manifests/channel-dispatches", Handler: shipmenthttp.NewDispatchLabelManifestEndpoint(intake, wiring.manifests)},
				{Pattern: "/label-manifests/channel-results", Handler: shipmenthttp.NewRecordLabelManifestResultEndpoint(intake, wiring.manifests, systemClock{}.Now)},
				{Pattern: "/label-manifests", Handler: shipmenthttp.NewQueryLabelManifestsEndpoint(channels.labelTransactions(), wiring.manifestViews)},
			}
		},
	})
}
