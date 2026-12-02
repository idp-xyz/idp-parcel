package main

import (
	"net/http"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	shipmenthttp "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/http"
	pspostgres "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	shipmentports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

type labelTransactionOperationsWiring struct {
	labelTransactions shipmenthttp.LabelTransactionOperator
	labelDocuments    shipmenthttp.LabelDocumentReader
	// 面单文件给不给读的人：盖着的件全看得见才给，由面单交易读面答。
	labelDocumentVisibility shipmentports.LabelDocumentVisibility
	labelChannel            shipmenthttp.LabelChannelOperator
	labelChannelEndpoints   shipmenthttp.LabelChannelEndpointsReader
	// 渠道择优取数登记：登记经带事务壳的那一只写，查看读登记册。
	channelSelectionSourcing  shipmenthttp.ChannelSelectionSourcingRegistrar
	channelSelectionSourcings shipmenthttp.ChannelSelectionSourcingsReader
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
			"/label-transactions/channel-dispatches":      {method: http.MethodPost, face: decisionFace(accessidentity.DecisionLabelTransactionOperation)},
			"/label-transactions/channel-settlements":     {method: http.MethodPost, face: decisionFace(accessidentity.DecisionLabelTransactionOperation)},
			"/label-transactions/channel-voids":           {method: http.MethodPost, face: decisionFace(accessidentity.DecisionLabelTransactionOperation)},
			"/label-channel-endpoint-registrations":       {method: http.MethodPost, face: decisionFace(accessidentity.DecisionLabelChannelEndpointRegistration)},
			"/label-channel-endpoints":                    {method: http.MethodGet, face: operationsReadFace()},
			"/label-transactions/tie-rulings":             {method: http.MethodPost, face: decisionFace(accessidentity.DecisionLabelChannelTieRuling)},
			"/channel-selection-sourcing-registrations":   {method: http.MethodPost, face: decisionFace(accessidentity.DecisionChannelSelectionSourcingRegistration)},
			"/channel-selection-sourcings":                {method: http.MethodGet, face: operationsReadFace()},
		},
		build: func(sources endpointSources) (labelTransactionOperationsWiring, error) {
			chain, err := buildLabelChannelOrchestration(sources.db)
			if err != nil {
				return labelTransactionOperationsWiring{}, err
			}
			views, err := pspostgres.NewLabelTransactionViews(sources.db)
			return labelTransactionOperationsWiring{
				labelTransactions:       chain.Operator,
				labelDocuments:          chain.Documents,
				labelDocumentVisibility: views,
				labelChannel:            chain.Channel,
				labelChannelEndpoints:   chain.Endpoints,

				channelSelectionSourcing:  chain.SourcingRegistrar,
				channelSelectionSourcings: chain.Sourcings,
			}, err
		},
		mount: func(channels endpointChannels, wiring labelTransactionOperationsWiring) []httpapi.BusinessEndpoint {
			intake := channels.operatorDecisions.shipment
			now := systemClock{}.Now
			return []httpapi.BusinessEndpoint{
				// 面单交易写链手工那条路的运营六口（dox/decisions.md「产品形态」：依赖外部的环节先有手工口，渠道连接器后做）。挂操作者
				// 渠道的「运营决定」能力面：经办一种授予管建立（手工指名依据或按映射择优）、提交渠道、结果不确定与后续动作；照渠道
				// 回执录入结果另一种授予，录入人与原件与结果同笔留痕。覆盖包裹按租户核它当前已接受的委托。
				{Pattern: "/label-transactions/establishments", Handler: shipmenthttp.NewEstablishLabelTransactionEndpoint(intake, wiring.labelTransactions)},
				{Pattern: "/label-transactions/selected-establishments", Handler: shipmenthttp.NewEstablishSelectedLabelTransactionEndpoint(intake, wiring.labelTransactions, now)},
				{Pattern: "/label-transactions/channel-submissions", Handler: shipmenthttp.NewSubmitLabelTransactionEndpoint(intake, wiring.labelTransactions)},
				{Pattern: "/label-transactions/result-uncertainties", Handler: shipmenthttp.NewMarkLabelResultUncertainEndpoint(intake, wiring.labelTransactions)},
				{Pattern: "/label-transactions/channel-results", Handler: shipmenthttp.NewRecordLabelChannelResultEndpoint(intake, wiring.labelTransactions, now)},
				{Pattern: "/label-transactions/follow-up-actions", Handler: shipmenthttp.NewAppendLabelFollowUpActionEndpoint(intake, wiring.labelTransactions, now)},
				// 面单文件：操作员把从渠道门户下载的件上传（与录入渠道结果同一种授予，录入人与原件记在本体上），本体与载荷记录
				// 同一笔落；下载口挂操作者查阅读，按载荷记录上那一格摘要取本体。
				{Pattern: "/label-transactions/label-documents", Handler: shipmenthttp.NewAttachLabelDocumentEndpoint(intake, wiring.labelTransactions, now)},
				{Pattern: "/label-documents", Handler: shipmenthttp.NewReadLabelDocumentEndpoint(channels.labelTransactions(), wiring.labelDocuments, wiring.labelDocumentVisibility)},
				// 连接器那条路：渠道账号登了渠道端点的交易，发往渠道、收口不确定、在渠道上作废由产品调那家适配器，与手工各口
				// 进同一套编排、同一种经办授予。登记渠道端点另一种授予——它决定面单从哪里买、钱从哪个账号出；查看口挂操作者查阅读。
				{Pattern: "/label-transactions/channel-dispatches", Handler: shipmenthttp.NewDispatchLabelToChannelEndpoint(intake, wiring.labelChannel)},
				{Pattern: "/label-transactions/channel-settlements", Handler: shipmenthttp.NewSettleLabelSubmissionEndpoint(intake, wiring.labelChannel)},
				{Pattern: "/label-transactions/channel-voids", Handler: shipmenthttp.NewVoidLabelAtChannelEndpoint(intake, wiring.labelChannel)},
				{Pattern: "/label-channel-endpoint-registrations", Handler: shipmenthttp.NewRegisterLabelChannelEndpointEndpoint(intake, wiring.labelChannel)},
				{Pattern: "/label-channel-endpoints", Handler: shipmenthttp.NewQueryLabelChannelEndpointsEndpoint(channels.labelTransactions(), wiring.labelChannelEndpoints)},
				// 择优那一形要的租户取值登在渠道择优取数登记上：客户渠道约束、采购计价范围，以及每个渠道产品走哪条账号使用
				// 授权、按哪版供应商协议、用哪版采购价卡。登记是单独一种授予；查看口挂操作者查阅读。择优在最低价上并列时，持
				// 并列裁决授予的人点名并列中的一条，走择优建立同一只编排。
				{Pattern: "/label-transactions/tie-rulings", Handler: shipmenthttp.NewRuleLabelChannelTieEndpoint(intake, wiring.labelTransactions, now)},
				{Pattern: "/channel-selection-sourcing-registrations", Handler: shipmenthttp.NewRegisterChannelSelectionSourcingEndpoint(intake, wiring.channelSelectionSourcing)},
				{Pattern: "/channel-selection-sourcings", Handler: shipmenthttp.NewQueryChannelSelectionSourcingsEndpoint(channels.labelTransactions(), wiring.channelSelectionSourcings)},
			}
		},
	})
}
