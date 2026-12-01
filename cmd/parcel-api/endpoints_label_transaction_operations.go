package main

import (
	"net/http"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	shipmenthttp "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/http"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

type labelTransactionOperationsWiring struct {
	labelTransactions shipmenthttp.LabelTransactionOperator
	labelDocuments    shipmenthttp.LabelDocumentReader
}

func init() {
	registerEndpoints(endpointFeature[labelTransactionOperationsWiring]{
		lines: map[string]endpointLine{
			"/label-transactions/establishments":          {method: http.MethodPost, face: decisionFace(accessidentity.DecisionLabelTransactionOperation)},
			"/label-transactions/selected-establishments": {method: http.MethodPost, face: decisionFace(accessidentity.DecisionLabelTransactionOperation)},
			"/label-transactions/channel-submissions":     {method: http.MethodPost, face: decisionFace(accessidentity.DecisionLabelTransactionOperation)},
			"/label-transactions/result-uncertainties":    {method: http.MethodPost, face: decisionFace(accessidentity.DecisionLabelTransactionOperation)},
			"/label-transactions/channel-results":         {method: http.MethodPost, face: decisionFace(accessidentity.DecisionLabelChannelResultEntry)},
			"/label-transactions/follow-up-actions":       {method: http.MethodPost, face: decisionFace(accessidentity.DecisionLabelTransactionOperation)},
			"/label-transactions/label-documents":         {method: http.MethodPost, face: decisionFace(accessidentity.DecisionLabelChannelResultEntry)},
			"/label-documents":                            {method: http.MethodGet, face: operationsReadFace(), probe: "/label-documents?digest=sha256:probe"},
		},
		build: func(sources endpointSources) (labelTransactionOperationsWiring, error) {
			chain, err := buildLabelChannelOrchestration(sources.db)
			return labelTransactionOperationsWiring{labelTransactions: chain.Operator, labelDocuments: chain.Documents}, err
		},
		mount: func(channels endpointChannels, wiring labelTransactionOperationsWiring) []httpapi.BusinessEndpoint {
			intake := channels.operatorDecisions.shipment
			now := systemClock{}.Now
			return []httpapi.BusinessEndpoint{
				// 面单交易写链的运营六口（dox/decisions.md「产品形态」：依赖外部的环节先有手工口，渠道连接器后做）。挂操作者渠道的
				// 「运营决定」能力面：经办一种授予管建立（手工指名依据或按映射择优）、提交渠道、结果不确定与后续动作；照渠道回执录入
				// 结果另一种授予，录入人与原件与结果同笔留痕。覆盖包裹按租户核它当前已接受的委托。
				{Pattern: "/label-transactions/establishments", Handler: shipmenthttp.NewEstablishLabelTransactionEndpoint(intake, wiring.labelTransactions)},
				{Pattern: "/label-transactions/selected-establishments", Handler: shipmenthttp.NewEstablishSelectedLabelTransactionEndpoint(intake, wiring.labelTransactions, now)},
				{Pattern: "/label-transactions/channel-submissions", Handler: shipmenthttp.NewSubmitLabelTransactionEndpoint(intake, wiring.labelTransactions)},
				{Pattern: "/label-transactions/result-uncertainties", Handler: shipmenthttp.NewMarkLabelResultUncertainEndpoint(intake, wiring.labelTransactions)},
				{Pattern: "/label-transactions/channel-results", Handler: shipmenthttp.NewRecordLabelChannelResultEndpoint(intake, wiring.labelTransactions, now)},
				{Pattern: "/label-transactions/follow-up-actions", Handler: shipmenthttp.NewAppendLabelFollowUpActionEndpoint(intake, wiring.labelTransactions, now)},
				// 面单文件：操作员把从渠道门户下载的件上传（与录入渠道结果同一种授予，录入人与原件记在本体上），本体与载荷记录
				// 同一笔落；下载口挂操作者查阅读，按载荷记录上那一格摘要取本体。
				{Pattern: "/label-transactions/label-documents", Handler: shipmenthttp.NewAttachLabelDocumentEndpoint(intake, wiring.labelTransactions, now)},
				{Pattern: "/label-documents", Handler: shipmenthttp.NewReadLabelDocumentEndpoint(channels.labelTransactions(), wiring.labelDocuments)},
			}
		},
	})
}
