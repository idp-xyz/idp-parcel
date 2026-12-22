package main

import (
	"net/http"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
	settlementhttp "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/http"
	settlementpostgres "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	settlementports "go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

type fundsDecisionsWiring struct {
	customerObjects settlementports.CustomerObjectView
	mapping         settlementhttp.FundsMappingRegistrar
	applies         settlementhttp.FundsApplicationRegistrar
	reversals       settlementhttp.FundsApplicationReversalRegistrar
}

func init() {
	registerEndpoints(endpointFeature[fundsDecisionsWiring]{
		lines: map[string]endpointLine{
			"/settlement-funds-mapping-registrations": {
				method: http.MethodPost, face: decisionFace(accessidentity.DecisionFundsMapping),
			},
			"/settlement-funds-application-registrations": {
				method: http.MethodPost, face: decisionFace(accessidentity.DecisionFundsApplication),
			},
			"/settlement-funds-application-reversal-registrations": {
				method: http.MethodPost, face: decisionFace(accessidentity.DecisionFundsApplicationReversal),
			},
		},
		build: func(sources endpointSources) (fundsDecisionsWiring, error) {
			// 与外部资金事实的手工采用口取同一套编排：映射、核销与撤销的规则、锁序与答案代数只有一份，离线命令用的也是它。
			settlement, err := buildSettlementRegistrationOrchestration(sources.db)
			if err != nil {
				return fundsDecisionsWiring{}, err
			}
			customerObjects, err := settlementpostgres.NewCustomerObjects(sources.db)
			if err != nil {
				return fundsDecisionsWiring{}, err
			}
			return fundsDecisionsWiring{customerObjects: customerObjects, mapping: settlement.funds, applies: settlement.funds, reversals: settlement.funds}, nil
		},
		mount: func(channels endpointChannels, wiring fundsDecisionsWiring) []httpapi.BusinessEndpoint {
			// 资金映射、核销与核销撤销（dox/decisions.md「结算与经营核算」）：财务在收付款核销页照银行回单做，三步各按自己那一种认证，
			// 提交操作者记成操作证据。离线命令 parcel-settlement-register 的同名子命令照旧可用，两边进的是同一只编排。
			return []httpapi.BusinessEndpoint{
				{Pattern: "/settlement-funds-mapping-registrations", Handler: settlementhttp.NewFundsMappingEndpoint(channels.operatorDecisions.settlement.WithCustomerObjects(wiring.customerObjects), wiring.mapping)},
				{Pattern: "/settlement-funds-application-registrations", Handler: settlementhttp.NewFundsApplicationEndpoint(channels.operatorDecisions.settlement.WithCustomerObjects(wiring.customerObjects), wiring.applies)},
				{Pattern: "/settlement-funds-application-reversal-registrations", Handler: settlementhttp.NewFundsApplicationReversalEndpoint(channels.operatorDecisions.settlement.WithCustomerObjects(wiring.customerObjects), wiring.reversals)},
			}
		},
	})
}
