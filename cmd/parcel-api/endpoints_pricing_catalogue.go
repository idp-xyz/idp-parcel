package main

import (
	"context"
	"net/http"

	pricinghttp "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/http"
	pppostgres "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/pricecardtemplate"
	pricingapp "go.idp.xyz/idp-parcel/internal/parcelpricing/application"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

type pricingCatalogueWiring struct {
	priceCards               pricinghttp.PriceCardCatalogueReader
	priceCardContent         pricinghttp.PriceCardContentReader
	priceCardWorkbook        pricinghttp.PriceCardWorkbookReader
	priceCardVersionLabels   ports.PriceCardVersionLabelRead
	sellPriceScopes          pricinghttp.SellPriceScopeReader
	priceCardTemplateSpec    pricinghttp.PriceCardTemplateSpecReader
	referenceSeries          pricinghttp.ReferenceSeriesCatalogueReader
	referenceSeriesCoverage  pricinghttp.ReferenceSeriesCoverageReader
	referenceCatalogues      pricinghttp.ReferenceCatalogueListingReader
	pendingSeriesEvaluations pricinghttp.PendingSeriesEvaluationReader
	pricingEvaluations       pricinghttp.EvaluationCatalogueReader
	evaluationContents       pricinghttp.EvaluationContentReader
	warehousePlans           pricinghttp.WarehousePlanCatalogueReader
}

func init() {
	registerEndpoints(endpointFeature[pricingCatalogueWiring]{
		lines: map[string]endpointLine{
			"/pricing-price-cards": {method: http.MethodGet, face: operationsReadFace()},
			// 价卡导入模板规格（ADR-0349）：内容是产品随版本发布的静态规格，租户无关；仍挂查阅行 Intake，认证与授予照常。
			"/pricing-price-card-template/spec": {method: http.MethodGet, face: operationsReadFace()},
			"/pricing-price-cards/content": {
				method: http.MethodGet, face: operationsReadFace(),
				probe: "/pricing-price-cards/content?id=SYN-PLAN-CN-SG-01&version=v1",
			},
			// 已登记价卡（或带内容的草稿）读回成工作簿。carrier 缺省是结构化工作簿，spreadsheet 下载电子表格。
			"/pricing-price-cards/workbook": {
				method: http.MethodGet, face: operationsReadFace(),
				probe: "/pricing-price-cards/workbook?id=SYN-PLAN-CN-SG-01&version=v1",
			},
			// 下一版叫什么：版本号由系统排，新建价卡与改出新版的表单照它答的号送。
			"/pricing-price-cards/version-numbering": {
				method: http.MethodGet, face: operationsReadFace(),
				probe: "/pricing-price-cards/version-numbering?id=SYN-PLAN-CN-SG-01",
			},
			"/pricing-sell-price-scope": {
				method: http.MethodGet, face: operationsReadFace(),
				probe: "/pricing-sell-price-scope?scope=SYN-SCOPE-1",
			},
			"/pricing-reference-series":           {method: http.MethodGet, face: operationsReadFace()},
			"/pricing-reference-series-coverage":  {method: http.MethodGet, face: operationsReadFace()},
			"/pricing-reference-catalogues":       {method: http.MethodGet, face: operationsReadFace()},
			"/pricing-pending-series-evaluations": {method: http.MethodGet, face: operationsReadFace()},
			"/pricing-evaluations":                {method: http.MethodGet, face: operationsReadFace()},
			// 一份评价的全部内容：照什么算、每笔费用、怎么算的、为什么没算成。
			"/pricing-evaluations/{evaluationId}": {
				method: http.MethodGet, face: operationsReadFace(),
				probe: "/pricing-evaluations/SYN-EVAL-01",
			},
			"/pricing-warehouse-plan-list": {method: http.MethodGet, face: operationsReadFace()},
		},
		build: func(sources endpointSources) (pricingCatalogueWiring, error) {
			none := pricingCatalogueWiring{}
			// 主数据目录查阅直接接所属上下文的存储读面（ADR-0077），不绕进应用编排。
			// 同一上下文的多个端点共享同一只读适配器，读的仍是各登记写口背后的那份库。
			pricingCatalog, err := pppostgres.NewOperationsCatalogue(sources.db)
			if err != nil {
				return none, err
			}
			// 价卡内容读口：按（方案标识、版本）读回登记的规范化文档，读的是价卡版本表那一行的快照并经领域整图重验，
			// 与目录读面（只读列面、不读快照）是同一张表的两种读法；它用 PriceCards 而不是 OperationsCatalogue，
			// 因为重验的门（priceCardRow.plan）在前者那里，不在目录适配器里复刻第二份。
			priceCardContent, err := pppostgres.NewPriceCards(sources.db)
			if err != nil {
				return none, err
			}
			priceCardDrafts, err := pppostgres.NewPriceCardDrafts(sources.db)
			if err != nil {
				return none, err
			}
			priceCardWorkbook, err := pricingapp.NewReadPriceCardWorkbookHandler(priceCardContent, priceCardDrafts, pricecardtemplate.Reader{})
			if err != nil {
				return none, err
			}
			// 价卡导入模板规格：进程内的静态规格，读口由模板适配器自己生成，不碰库。
			priceCardTemplateSpec := staticPriceCardTemplateSpec{source: pricecardtemplate.Reader{}}
			// 覆盖地平线读口（票 pricing-reference-series-operations/05「伴生读口 `ReferenceSeriesCoverageRead`」）：
			// 与目录读面同库，但它要连版本与复核两张表，且在用版本由领域按时刻挑，故自成一只适配器。
			referenceSeriesCoverage, err := pppostgres.NewReferenceSeriesCoverage(sources.db)
			if err != nil {
				return none, err
			}
			// 被挂起评价联动读口（ADR-0105 Decision 五）：只读问题项子表 evaluation_issue，不扫评价快照。
			pendingSeriesEvaluations, err := pppostgres.NewPendingSeriesEvaluations(sources.db)
			if err != nil {
				return none, err
			}
			// 评价册与路由判断两册是业务事实册的查阅面（票 admin-skeleton-closure-batch/03）：
			// 与目录读面同上下文同库，但行形状归各自用例，适配器各自成形。
			pricingEvaluations, err := pppostgres.NewEvaluationCatalogue(sources.db)
			if err != nil {
				return none, err
			}
			evaluationContents, err := pppostgres.NewEvaluations(sources.db)
			if err != nil {
				return none, err
			}
			warehousePlans, err := pppostgres.NewWarehousePlans(sources.db)
			if err != nil {
				return none, err
			}
			// 目录列表读快照并经领域整版重验，重验的门在目录登记册适配器里，所以用它而不是目录读面。
			referenceCatalogues, err := pppostgres.NewReferenceCatalogueVersions(sources.db)
			if err != nil {
				return none, err
			}
			return pricingCatalogueWiring{
				priceCards:               pricingCatalog,
				priceCardContent:         priceCardContent,
				priceCardWorkbook:        priceCardWorkbook,
				priceCardVersionLabels:   pricingCatalog,
				sellPriceScopes:          priceCardContent,
				priceCardTemplateSpec:    priceCardTemplateSpec,
				referenceSeries:          pricingCatalog,
				referenceSeriesCoverage:  referenceSeriesCoverage,
				referenceCatalogues:      referenceCatalogues,
				pendingSeriesEvaluations: pendingSeriesEvaluations,
				pricingEvaluations:       pricingEvaluations,
				evaluationContents:       evaluationContents,
				warehousePlans:           warehousePlans,
			}, nil
		},
		mount: func(channels endpointChannels, wiring pricingCatalogueWiring) []httpapi.BusinessEndpoint {
			pricingCatalogueIntake := channels.pricingCatalogue()
			return []httpapi.BusinessEndpoint{
				{Pattern: "/pricing-price-cards", Handler: pricinghttp.NewQueryPriceCardsEndpoint(pricingCatalogueIntake, wiring.priceCards)},
				{Pattern: "/pricing-price-cards/content", Handler: pricinghttp.NewQueryPriceCardContentEndpoint(pricingCatalogueIntake, wiring.priceCardContent)},
				{Pattern: "/pricing-price-cards/workbook", Handler: pricinghttp.NewQueryPriceCardWorkbookEndpoint(pricingCatalogueIntake, wiring.priceCardWorkbook)},
				{Pattern: "/pricing-price-cards/version-numbering", Handler: pricinghttp.NewQueryPriceCardVersionNumberingEndpoint(pricingCatalogueIntake, wiring.priceCardVersionLabels)},
				{Pattern: "/pricing-sell-price-scope", Handler: pricinghttp.NewQuerySellPriceScopeEndpoint(pricingCatalogueIntake, wiring.sellPriceScopes, systemClock{})},
				{Pattern: "/pricing-price-card-template/spec", Handler: pricinghttp.NewQueryPriceCardTemplateSpecEndpoint(pricingCatalogueIntake, wiring.priceCardTemplateSpec)},
				{Pattern: "/pricing-reference-series", Handler: pricinghttp.NewQueryReferenceSeriesEndpoint(pricingCatalogueIntake, wiring.referenceSeries)},
				// 覆盖地平线（票 pricing-reference-series-operations/05「伴生读口 `ReferenceSeriesCoverageRead`」）：一条序列一行，
				// 答的是「还盖得住多久、谁欠一个动作」。时刻源在此处选定——组合根就是挑具体依赖
				// 的地方，端点自己收 CoverageClock 以便传输层测试注入固定时钟。
				{Pattern: "/pricing-reference-series-coverage", Handler: pricinghttp.NewQueryReferenceSeriesCoverageEndpoint(pricingCatalogueIntake, wiring.referenceSeriesCoverage, systemClock{})},
				{Pattern: "/pricing-reference-catalogues", Handler: pricinghttp.NewQueryReferenceCataloguesEndpoint(pricingCatalogueIntake, wiring.referenceCatalogues)},
				// 被挂起评价联动（ADR-0105 Decision 五；票 pricing-reference-series-operations/05「被挂起评价联动」）：
				// 因序列未解析而待判断的评价数按序列种类分组，只读问题项子表；与覆盖地平线共用同一时刻源，摘要条并排两格说的才是同一刻。
				{Pattern: "/pricing-pending-series-evaluations", Handler: pricinghttp.NewQueryPendingSeriesEvaluationsEndpoint(pricingCatalogueIntake, wiring.pendingSeriesEvaluations, systemClock{})},
				// 评价册与路由判断两册（票 admin-skeleton-closure-batch/03）：业务事实册的
				// 查阅与目录查阅同属租户内运营读面，各随本上下文既有的 Intake 变量换值，
				// 不为事实册另立第二种准入形（裁决在各端点构造函数注释）。
				{Pattern: "/pricing-evaluations", Handler: pricinghttp.NewQueryEvaluationsEndpoint(pricingCatalogueIntake, wiring.pricingEvaluations, wiring.evaluationContents)},
				{Pattern: "/pricing-evaluations/{evaluationId}", Handler: pricinghttp.NewQueryEvaluationContentEndpoint(pricingCatalogueIntake, wiring.evaluationContents)},
				{Pattern: "/pricing-warehouse-plan-list", Handler: pricinghttp.NewQueryWarehousePlansEndpoint(pricingCatalogueIntake, wiring.warehousePlans)},
			}
		},
	})
}

// staticPriceCardTemplateSpec 把模板适配器的规格交给规格口：规格是随版本发布的静态内容，读它不会失败。
type staticPriceCardTemplateSpec struct {
	source ports.PriceCardTemplateSpecSource
}

func (spec staticPriceCardTemplateSpec) ReadPriceCardTemplateSpec(context.Context) (ports.PriceCardTemplateSpec, error) {
	return spec.source.PriceCardTemplateSpec(), nil
}
