package main

import (
	"context"
	"net/http"

	pppostgres "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
	settlementhttp "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/http"
	sapricing "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/parcelpricing"
	sapostgres "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	settlementports "go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

type settlementCatalogueWiring struct {
	customerObjects             settlementports.CustomerObjectView
	settlementCharges           settlementhttp.ChargeCatalogueReader
	pricedWeights               settlementhttp.PricedWeightAndOriginReader
	settlementStatements        settlementhttp.StatementCatalogueReader
	settlementDisputed          settlementhttp.DisputedStatementReader
	settlementStatementLines    settlementhttp.StatementLineReader
	preAcceptanceEstimates      settlementhttp.PreAcceptanceEstimateReader
	supplierBillLines           settlementhttp.SupplierBillLineReader
	supplierBillVersions        settlementhttp.SupplierBillVersionReader
	auditedPayables             settlementhttp.AuditedPayableCatalogueReader
	settlementFundsApplications settlementhttp.FundsApplicationCatalogueReader
	settlementOperatingResults  settlementhttp.OperatingCatalogueReader
	settlementParameters        settlementhttp.SettlementParameterReader
	feeItems                    settlementhttp.FeeItemCatalogueReader
	parameterRegistration       settlementhttp.ParameterRegistrar
	evaluationResume            settlementhttp.EvaluationResumer
}

func init() {
	registerEndpoints(endpointFeature[settlementCatalogueWiring]{
		lines: map[string]endpointLine{
			"/settlement-charges":                  {method: http.MethodGet, face: operationsReadFace(), probe: "/settlement-charges?registry=customer-charge"},
			"/settlement-statements":               {method: http.MethodGet, face: operationsReadFace(), probe: "/settlement-statements?registry=customer-statement"},
			"/settlement-disputed-statements":      {method: http.MethodGet, face: operationsReadFace()},
			"/settlement-statement-lines":          {method: http.MethodGet, face: operationsReadFace(), probe: "/settlement-statement-lines?statement=SYN-PROBE"},
			"/settlement-pre-acceptance-estimates": {method: http.MethodGet, face: operationsReadFace(), probe: "/settlement-pre-acceptance-estimates?shipmentRequest=SYN-PROBE"},
			"/settlement-funds-applications":       {method: http.MethodGet, face: operationsReadFace()},
			"/settlement-operating-results":        {method: http.MethodGet, face: operationsReadFace(), probe: "/settlement-operating-results?registry=operating-result"},
			"/settlement-supplier-bill-lines":      {method: http.MethodGet, face: operationsReadFace(), probe: "/settlement-supplier-bill-lines?claim=SYN-PROBE&version=v1"},
			"/settlement-supplier-bill-numbering":  {method: http.MethodGet, face: operationsReadFace(), probe: "/settlement-supplier-bill-numbering?supplier=SYN-PROBE&billNumber=SYN-PROBE"},
			"/settlement-audited-payables":         {method: http.MethodGet, face: operationsReadFace()},
			"/settlement-parameters":               {method: http.MethodGet, face: operationsReadFace()},
			"/settlement-fee-items":                {method: http.MethodGet, face: operationsReadFace()},
			"/settlement-parameter-registrations":  {method: http.MethodPost, face: registryWriteFace()},
			"/settlement-evaluation-resumes":       {method: http.MethodPost, face: registryWriteFace()},
		},
		build: func(sources endpointSources) (settlementCatalogueWiring, error) {
			none := settlementCatalogueWiring{}
			// 结算与核算四页各接自己的读适配器：四本目录读的是同一份库，但行形状与所属用例
			// 各不相同，合成一个适配器就得把四组读口挤进一个类型（判据同各读口的分册裁决）。
			settlementCharges, err := sapostgres.NewChargeCatalogue(sources.db)
			if err != nil {
				return none, err
			}
			settlementStatements, err := sapostgres.NewStatementCatalogue(sources.db)
			if err != nil {
				return none, err
			}
			settlementFundsApplications, err := sapostgres.NewFundsApplicationCatalogue(sources.db)
			if err != nil {
				return none, err
			}
			settlementOperatingResults, err := sapostgres.NewOperatingCatalogue(sources.db)
			if err != nil {
				return none, err
			}
			// 受理前估价读的是留痕册，与施加编排写它的是同一个适配器（读写共用一份行模型）。
			preAcceptanceEstimates, err := sapostgres.NewPreAcceptanceEstimateTraces(sources.db)
			if err != nil {
				return none, err
			}
			evaluations, err := pppostgres.NewEvaluations(sources.db)
			if err != nil {
				return none, err
			}
			pricedWeights, err := sapricing.NewPricedWeightsAndOrigins(evaluations)
			if err != nil {
				return none, err
			}
			settlementParameters, err := sapostgres.NewSettlementParameters(sources.db)
			if err != nil {
				return none, err
			}
			feeItems, err := sapostgres.NewFeeItems(sources.db)
			if err != nil {
				return none, err
			}
			parameterRegistration, err := buildSettlementParameterRegistrar(sources.db)
			if err != nil {
				return none, err
			}
			evaluationResume, err := buildOnlineEvaluationResume(sources.db)
			if err != nil {
				return none, err
			}
			customerObjects, err := sapostgres.NewCustomerObjects(sources.db)
			if err != nil {
				return none, err
			}
			return settlementCatalogueWiring{
				customerObjects:       customerObjects,
				settlementParameters:  settlementParameters,
				feeItems:              feeItems,
				parameterRegistration: parameterRegistration,
				evaluationResume:      evaluationResume,
				settlementCharges:     settlementCharges,
				pricedWeights:         pricedWeightBridge{origins: pricedWeights},
				settlementStatements:  settlementStatements,
				// 存在争议的单读的是对账单册同一张表、同一套列，同一个适配器两口共用。
				settlementDisputed:          settlementStatements,
				settlementStatementLines:    settlementStatements,
				preAcceptanceEstimates:      preAcceptanceEstimates,
				settlementFundsApplications: settlementFundsApplications,
				settlementOperatingResults:  settlementOperatingResults,
				// 供应商账单各行与审核应付册读的是接收册与应付册两张表，同一个适配器（票 document-numbering/11）。
				supplierBillLines: settlementStatements,
				// 账单版本由系统排：按（供应商，账单号）读它标识的主张与已接收的各版，同一个适配器。
				supplierBillVersions: settlementStatements,
				auditedPayables:      settlementStatements,
			}, nil
		},
		mount: func(channels endpointChannels, wiring settlementCatalogueWiring) []httpapi.BusinessEndpoint {
			settlementCatalogueIntake := channels.settlementCatalogue()
			return []httpapi.BusinessEndpoint{
				// 结算与核算四页（票 admin-skeleton-closure-batch/04）各立入口，四行共用本上下文
				// 自己的 Intake 变量：作用域形状同为租户一维，责任法人、结算账户与币种是账上的
				// 归属维不是查阅方身份，分设只会让装配点看起来能只配一半。哪几本册进哪个入口、
				// 资金冻结与运营结算余额为何不在其中，裁决在各构造函数的注释，此处不复述。
				{Pattern: "/settlement-charges", Handler: settlementhttp.NewQuerySettlementChargesEndpoint(settlementCatalogueIntake, wiring.settlementCharges, wiring.pricedWeights)},
				{Pattern: "/settlement-statements", Handler: settlementhttp.NewQuerySettlementStatementsEndpoint(settlementCatalogueIntake, wiring.settlementStatements)},
				{Pattern: "/settlement-disputed-statements", Handler: settlementhttp.NewQueryDisputedCustomerStatementsEndpoint(settlementCatalogueIntake, wiring.settlementDisputed)},
				// 一张单自己的费用行：管理台登记争议时从这里选费用（ADR-0354）。
				{Pattern: "/settlement-statement-lines", Handler: settlementhttp.NewQueryStatementLinesEndpoint(settlementCatalogueIntake, wiring.settlementStatementLines)},
				// 一份委托逐版的受理前估价与占用（ADR-0379 决定二）：管理台运单详情的「受理前财务控制」一块读它。
				{Pattern: "/settlement-pre-acceptance-estimates", Handler: settlementhttp.NewQueryPreAcceptanceEstimatesEndpoint(settlementCatalogueIntake, wiring.preAcceptanceEstimates)},
				{Pattern: "/settlement-funds-applications", Handler: settlementhttp.NewQuerySettlementFundsApplicationsEndpoint(settlementCatalogueIntake, wiring.settlementFundsApplications)},
				{Pattern: "/settlement-operating-results", Handler: settlementhttp.NewQuerySettlementOperatingResultsEndpoint(settlementCatalogueIntake, wiring.settlementOperatingResults)},
				// 供应商账单与应付页（票 document-numbering/11）：一份账单的各行连同匹配与审核去向，与审核应付册。
				{Pattern: "/settlement-supplier-bill-lines", Handler: settlementhttp.NewQuerySupplierBillLinesEndpoint(settlementCatalogueIntake, wiring.supplierBillLines)},
				{Pattern: "/settlement-supplier-bill-numbering", Handler: settlementhttp.NewQuerySupplierBillNumberingEndpoint(settlementCatalogueIntake, wiring.supplierBillVersions)},
				{Pattern: "/settlement-audited-payables", Handler: settlementhttp.NewQueryAuditedPayablesEndpoint(settlementCatalogueIntake, wiring.auditedPayables)},
				// 结算参数页：各本参数册登了什么、哪些计费还停着，与这几本册的在线登记口（受控批量口 parcel-settlement-register 收同一份载荷）。
				{Pattern: "/settlement-parameters", Handler: settlementhttp.NewQuerySettlementParametersEndpoint(settlementCatalogueIntake, wiring.settlementParameters)},
				// 费用项目目录：各页把费用项目编码显示成名称，读面与账务各页相同。
				{Pattern: "/settlement-fee-items", Handler: settlementhttp.NewQueryFeeItemsEndpoint(settlementCatalogueIntake, wiring.feeItems)},
				{Pattern: "/settlement-parameter-registrations", Handler: settlementhttp.NewRegisterParameterEndpoint(channels.operatorRegistries.settlement, wiring.parameterRegistration)},
				// 停着的计费的运营续办（ADR-0229 决定六）：与补登参数同一页、同一个人，挂同一只登记册 Intake。
				{Pattern: "/settlement-evaluation-resumes", Handler: settlementhttp.NewResumeEvaluationEndpoint(channels.operatorRegistries.settlement.WithCustomerObjects(wiring.customerObjects), wiring.evaluationResume)},
			}
		},
	})
}

type pricedWeightBridge struct {
	origins *sapricing.PricedWeightsAndOrigins
}

func (bridge pricedWeightBridge) PricedWeightsAndOrigins(
	ctx context.Context,
	tenant sadomain.TenantID,
	mustTranslate settlementhttp.MustTranslateEvaluationRefs,
	absentIfUntranslatable settlementhttp.AbsentIfUntranslatableEvaluationRefs,
) (map[string]settlementhttp.PricedWeightAndOrigin, error) {
	loaded, err := bridge.origins.PricedWeightsAndOrigins(
		ctx, tenant,
		sapricing.MustTranslateEvaluationRefs(mustTranslate),
		sapricing.AbsentIfUntranslatableEvaluationRefs(absentIfUntranslatable),
	)
	if err != nil {
		return nil, err
	}
	answered := make(map[string]settlementhttp.PricedWeightAndOrigin, len(loaded))
	for id, origin := range loaded {
		// 类型转换而不是逐格抄：两边的结构体字段逐一相同才转得过去，哪一边多一格这里就不编译。
		answered[id] = settlementhttp.PricedWeightAndOrigin(origin)
	}
	return answered, nil
}
