package main

import (
	"net/http"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
	settlementhttp "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/http"
)

type settlementCostAdjustmentWiring struct {
	costAdjuster    settlementhttp.SupplierCostAdjuster
	costAdjustments settlementhttp.SupplierCostAdjustmentReader
}

func init() {
	registerEndpoints(endpointFeature[settlementCostAdjustmentWiring]{
		lines: map[string]endpointLine{
			"/settlement-supplier-cost-adjustment-registrations": {method: http.MethodPost, face: decisionFace(accessidentity.DecisionSupplierCostAdjustmentRegistration)},
			"/settlement-supplier-cost-adjustment-withdrawals":   {method: http.MethodPost, face: decisionFace(accessidentity.DecisionSupplierCostAdjustmentRegistration)},
			"/settlement-supplier-cost-adjustments":              {method: http.MethodGet, face: operationsReadFace()},
		},
		build: func(sources endpointSources) (settlementCostAdjustmentWiring, error) {
			orchestrations, err := buildSettlementOrchestrations(sources.db, sources.documentNumbers.Assigner)
			return settlementCostAdjustmentWiring{costAdjuster: orchestrations, costAdjustments: orchestrations.costAdjustments}, err
		},
		mount: func(channels endpointChannels, wiring settlementCostAdjustmentWiring) []httpapi.BusinessEndpoint {
			return []httpapi.BusinessEndpoint{
				// 承运商调整成本：承运商事后在账单上单方面加的钱评价算不出来，凭它的原件按件登成一份预期成本，账单行点名它之后
				// 走原来的匹配与审核。登记与撤下是同一种运营决定，与接收账单、审核账单分开授予；查看口挂操作者查阅读。
				{Pattern: "/settlement-supplier-cost-adjustment-registrations", Handler: settlementhttp.NewRegisterSupplierCostAdjustmentEndpoint(channels.operatorDecisions.settlement, wiring.costAdjuster)},
				{Pattern: "/settlement-supplier-cost-adjustment-withdrawals", Handler: settlementhttp.NewWithdrawSupplierCostAdjustmentEndpoint(channels.operatorDecisions.settlement, wiring.costAdjuster)},
				{Pattern: "/settlement-supplier-cost-adjustments", Handler: settlementhttp.NewQuerySupplierCostAdjustmentsEndpoint(channels.settlementCatalogue(), wiring.costAdjustments)},
			}
		},
	})
}
