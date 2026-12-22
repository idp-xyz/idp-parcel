package main

import (
	"context"
	"net/http"

	bentoapp "go.idp.xyz/idp-bento-go/application"

	nrpostgres "go.idp.xyz/idp-parcel/internal/networkrouting/adapters/postgres"
	commercialhttp "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/http"
	pcpostgres "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/partycommercial/adapters/registrationjson"
	commercialapp "go.idp.xyz/idp-parcel/internal/partycommercial/application"
	commercialdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	commercialports "go.idp.xyz/idp-parcel/internal/partycommercial/ports"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
	whpostgres "go.idp.xyz/idp-parcel/internal/warehousefulfillment/adapters/postgres"
)

type commercialCatalogueWiring struct {
	serviceProducts         commercialhttp.ServiceProductCatalogueReader
	commercialVersionLabels commercialhttp.CommercialVersionLabelReader
	commercialPolicies      commercialhttp.CommercialPolicyCatalogueReader
	commercialRelations     commercialhttp.CommercialRelationCatalogueReader
	partyIdentities         commercialhttp.PartyIdentityCatalogueReader
	customerAccounts        commercialhttp.CustomerAccountCatalogueReader
	productChannelMappings  commercialhttp.ProductChannelCatalogueReader
	channelProducts         commercialhttp.ChannelProductReader
	channelAccountUses      commercialhttp.ChannelAccountUseReader
	registrationNumberTypes commercialhttp.RegistrationNumberTypeCatalogueReader
	// registrationNumberTypeReferences 是随产品发布的注册号类型参考配置，build 里读一次：读不动就让装配失败。
	registrationNumberTypeReferences commercialhttp.RegistrationNumberTypeReferenceReader
	// referenceConfigurations 是随产品发布的全部参考配置，同上在 build 里读一次。
	referenceConfigurations commercialhttp.ReferenceConfigurationReader
	// productTemplates 是随产品发布的产品模板，同上在 build 里读一次：过不了发布门的模板让装配失败。
	productTemplates           commercialhttp.ProductTemplateReader
	publicationDrafts          commercialhttp.PublicationDraftReader
	legalEntityProfiles        commercialhttp.LegalEntityProfileRevisionHistoryReader
	legalEntityProfileResolver commercialhttp.LegalEntityProfileResolver
	businessPartyProfiles      commercialhttp.BusinessPartyProfileHistoryReader
	businessPartyContacts      commercialhttp.BusinessPartyContactBookReader
	referenceEnablements       commercialhttp.ReferenceEnablementReader
	countryUsage               commercialhttp.CountryUsageReader
	currencyUsage              commercialhttp.CurrencyUsageReader
	signingEvidences           commercialhttp.SigningEvidenceReader
	scopeNames                 commercialhttp.LabelNameReader
	// labelNameRegistration 是两个名册登记口的写面，与同文件的查阅行共一只目录适配器；事务壳在 build 里套上。
	labelNameRegistration commercialhttp.LabelNameRegistrar
}

// transactionalLabelNames 是名册两个登记口的事务壳：一笔登记一笔事务，插入与撞键读回看同一份快照。
type transactionalLabelNames struct {
	transactor bentoapp.Transactor
	inner      commercialhttp.LabelNameRegistrar
}

var _ commercialhttp.LabelNameRegistrar = transactionalLabelNames{}

func (names transactionalLabelNames) SaveScopeName(ctx context.Context, tenant commercialdomain.TenantID, scope, name, registrant string) (commercialports.LabelSaveOutcome, error) {
	return commercialInTransaction(ctx, names.transactor, func(txCtx context.Context) (commercialports.LabelSaveOutcome, error) {
		return names.inner.SaveScopeName(txCtx, tenant, scope, name, registrant)
	})
}

func (names transactionalLabelNames) SaveDisplayName(ctx context.Context, tenant commercialdomain.TenantID, objectID, version, name string) (commercialports.LabelSaveOutcome, error) {
	return commercialInTransaction(ctx, names.transactor, func(txCtx context.Context) (commercialports.LabelSaveOutcome, error) {
		return names.inner.SaveDisplayName(txCtx, tenant, objectID, version, name)
	})
}

func init() {
	registerEndpoints(endpointFeature[commercialCatalogueWiring]{
		lines: map[string]endpointLine{
			"/commercial-service-products":                           {method: http.MethodGet, face: operationsReadFace()},
			"/commercial-scope-names":                                {method: http.MethodGet, face: operationsReadFace()},
			"/commercial-scope-name-registrations":                   {method: http.MethodPost, face: registryWriteFace()},
			"/commercial-service-product-display-name-registrations": {method: http.MethodPost, face: registryWriteFace()},
			"/commercial-policies":                                   {method: http.MethodGet, face: operationsReadFace(), probe: "/commercial-policies?kind=ACCEPTANCE_RULE_PACKAGE"},
			"/commercial-customer-contracts":                         {method: http.MethodGet, face: operationsReadFace()},
			"/commercial-supplier-agreements":                        {method: http.MethodGet, face: operationsReadFace()},
			"/commercial-business-parties":                           {method: http.MethodGet, face: operationsReadFace()},
			"/commercial-business-parties/{partyId}/revisions": {
				method: http.MethodGet, face: operationsReadFace(), probe: "/commercial-business-parties/SYN-PARTY-01/revisions",
			},
			"/commercial-business-parties/{partyId}/profile-revisions": {
				method: http.MethodGet, face: operationsReadFace(), probe: "/commercial-business-parties/SYN-PARTY-01/profile-revisions",
			},
			"/commercial-business-party-contacts": {method: http.MethodGet, face: operationsReadFace()},
			"/commercial-group-legal-entities":    {method: http.MethodGet, face: operationsReadFace()},
			"/commercial-group-legal-entities/{legalEntityId}/revisions": {
				method: http.MethodGet, face: operationsReadFace(), probe: "/commercial-group-legal-entities/SYN-LE-01/revisions",
			},
			"/commercial-group-legal-entities/{legalEntityId}/profile-revisions": {
				method: http.MethodGet, face: operationsReadFace(), probe: "/commercial-group-legal-entities/SYN-LE-01/profile-revisions",
			},
			"/commercial-group-legal-entities/{legalEntityId}/profile-resolution": {
				method: http.MethodGet, face: operationsReadFace(),
				probe: "/commercial-group-legal-entities/SYN-LE-01/profile-resolution?at=2026-09-24T00:00:00Z",
			},
			"/commercial-party-relationships":      {method: http.MethodGet, face: operationsReadFace()},
			"/commercial-customer-accounts":        {method: http.MethodGet, face: operationsReadFace()},
			"/commercial-product-channel-mappings": {method: http.MethodGet, face: operationsReadFace()},
			"/commercial-open-publication-drafts":  {method: http.MethodGet, face: operationsReadFace()},
			"/commercial-publication-draft-readbacks/{kind}/{objectId}/{version}": {
				method: http.MethodGet, face: operationsReadFace(), probe: "/commercial-publication-draft-readbacks/CREDIT_POLICY/SYN-CREDIT-01/v1",
			},
			"/commercial-product-channel-mappings/{mappingId}/revisions": {
				method: http.MethodGet, face: operationsReadFace(), probe: "/commercial-product-channel-mappings/SYN-MAP-01/revisions",
			},
			"/commercial-channel-products": {method: http.MethodGet, face: operationsReadFace()},
			"/commercial-channel-products/{channelProductId}/revisions": {
				method: http.MethodGet, face: operationsReadFace(), probe: "/commercial-channel-products/SYN-CHANNEL-01/revisions",
			},
			"/commercial-channel-account-uses": {method: http.MethodGet, face: operationsReadFace()},
			"/commercial-channel-account-uses/{authorizationId}/revisions": {
				method: http.MethodGet, face: operationsReadFace(), probe: "/commercial-channel-account-uses/SYN-CAU-01/revisions",
			},
			"/commercial-version-readbacks/{kind}/{objectId}/{version}": {
				method: http.MethodGet, face: operationsReadFace(), probe: "/commercial-version-readbacks/SERVICE_PRODUCT/SYN-PROD-CN-SG-EXPRESS/v1",
			},
			"/commercial-version-numbering/{kind}/{objectId}": {
				method: http.MethodGet, face: operationsReadFace(), probe: "/commercial-version-numbering/SERVICE_PRODUCT/SYN-PROD-CN-SG-EXPRESS",
			},
			"/commercial-registration-number-types":           {method: http.MethodGet, face: operationsReadFace()},
			"/commercial-registration-number-type-references": {method: http.MethodGet, face: operationsReadFace()},
			"/commercial-reference-configurations":            {method: http.MethodGet, face: operationsReadFace()},
			"/commercial-product-templates":                   {method: http.MethodGet, face: operationsReadFace()},
			"/reference-data/enablement":                      {method: http.MethodGet, face: operationsReadFace(), probe: "/reference-data/enablement?kind=COUNTRY"},
			"/reference-data/country-usage":                   {method: http.MethodGet, face: operationsReadFace()},
			"/reference-data/currency-usage":                  {method: http.MethodGet, face: operationsReadFace()},
			"/commercial-signing-evidences/{kind}/{objectId}/{version}": {
				method: http.MethodGet, face: operationsReadFace(),
				probe: "/commercial-signing-evidences/CUSTOMER_CONTRACT/SYN-CONTRACT-01/v1",
			},
		},
		build: func(sources endpointSources) (commercialCatalogueWiring, error) {
			none := commercialCatalogueWiring{}
			commercialCatalog, err := pcpostgres.NewOperationsCatalogue(sources.db)
			if err != nil {
				return none, err
			}
			// 法人资料修订历史读口在资料登记册适配器上，不在商业目录适配器上（LegalEntityProfiles 同时实现写口与两个读口）。
			// 写编排另构造自己的一只：适配器只包着 db、不带状态，两只读写同一张表。
			legalEntityProfiles, err := pcpostgres.NewLegalEntityProfiles(sources.db)
			if err != nil {
				return none, err
			}
			// 法人资料按时点解析（票 legal-entity-profile/05）交入的是应用读用例：它读法人最新修订与整条资料修订链，交领域判。
			// 法人那一侧读身份登记册——资料的写入与解析都经窄口 LegalEntityRegistrationLookup 看法人，同一只适配器。
			// 参与方资料修订历史（ADR-0369）同法人资料：读口在资料登记册适配器上。
			businessPartyProfiles, err := pcpostgres.NewBusinessPartyProfiles(sources.db)
			if err != nil {
				return none, err
			}
			partyIdentityRegistrations, err := pcpostgres.NewPartyIdentityRegistrations(sources.db)
			if err != nil {
				return none, err
			}
			publicationDrafts, err := pcpostgres.NewPublicationDrafts(sources.db)
			if err != nil {
				return none, err
			}
			referenceEnablements, err := pcpostgres.NewReferenceEnablements(sources.db)
			if err != nil {
				return none, err
			}
			signingEvidenceStore, err := pcpostgres.NewSigningEvidences(sources.db)
			if err != nil {
				return none, err
			}
			registrationNumberTypeReferences, err := registrationjson.ReleasedRegistrationNumberTypeReferences()
			if err != nil {
				return none, err
			}
			referenceConfigurations, err := registrationjson.ReleasedReferenceConfigurations()
			if err != nil {
				return none, err
			}
			productTemplates, err := registrationjson.ReleasedProductTemplates()
			if err != nil {
				return none, err
			}
			return commercialCatalogueWiring{
				referenceConfigurations:          commercialhttp.ReleasedReferenceConfigurations(referenceConfigurations),
				productTemplates:                 commercialhttp.ReleasedProductTemplates(productTemplates),
				publicationDrafts:                publicationDrafts,
				serviceProducts:                  commercialCatalog,
				commercialVersionLabels:          commercialCatalog,
				commercialPolicies:               commercialCatalog,
				commercialRelations:              commercialCatalog,
				partyIdentities:                  commercialCatalog,
				customerAccounts:                 commercialCatalog,
				productChannelMappings:           commercialCatalog,
				channelProducts:                  commercialCatalog,
				channelAccountUses:               commercialCatalog,
				registrationNumberTypes:          commercialCatalog,
				registrationNumberTypeReferences: commercialhttp.ReleasedRegistrationNumberTypeReferences(registrationNumberTypeReferences),
				legalEntityProfiles:              legalEntityProfiles,
				legalEntityProfileResolver:       commercialapp.NewResolveLegalEntityProfileHandler(legalEntityProfiles, partyIdentityRegistrations),
				businessPartyProfiles:            businessPartyProfiles,
				businessPartyContacts:            businessPartyProfiles,
				referenceEnablements:             commercialapp.NewQueryReferenceEnablementsHandler(referenceEnablements, systemClock{}),
				countryUsage:                     countryUsageReader(sources, referenceEnablements),
				currencyUsage:                    currencyUsageReader(sources, referenceEnablements),
				signingEvidences:                 commercialapp.NewQuerySigningEvidenceHandler(signingEvidenceStore),
				scopeNames:                       commercialCatalog,
				labelNameRegistration:            transactionalLabelNames{transactor: sources.db.Transactor(), inner: commercialCatalog},
			}, nil
		},
		mount: func(channels endpointChannels, wiring commercialCatalogueWiring) []httpapi.BusinessEndpoint {
			commercialCatalogueIntake := channels.commercialCatalogue()
			return []httpapi.BusinessEndpoint{
				{Pattern: "/commercial-service-products", Handler: commercialhttp.NewQueryServiceProductsEndpoint(commercialCatalogueIntake, wiring.serviceProducts)},
				{Pattern: "/commercial-scope-names", Handler: commercialhttp.NewQueryScopeNamesEndpoint(commercialCatalogueIntake, wiring.scopeNames)},
				// 名册两个登记口是登记册配置写（上面登记处那两行的 face），挂操作者渠道的登记册 Intake，不挂查阅行的 Intake。
				{Pattern: "/commercial-scope-name-registrations", Handler: commercialhttp.NewRegisterScopeNameEndpoint(channels.operatorRegistries.commercial, wiring.labelNameRegistration)},
				{Pattern: "/commercial-service-product-display-name-registrations", Handler: commercialhttp.NewRegisterDisplayNameEndpoint(channels.operatorRegistries.commercial, wiring.labelNameRegistration)},
				{Pattern: "/commercial-policies", Handler: commercialhttp.NewQueryCommercialPoliciesEndpoint(commercialCatalogueIntake, wiring.commercialPolicies)},
				{Pattern: "/commercial-customer-contracts", Handler: commercialhttp.NewQueryCustomerContractsEndpoint(commercialCatalogueIntake, wiring.commercialRelations)},
				{Pattern: "/commercial-supplier-agreements", Handler: commercialhttp.NewQuerySupplierAgreementsEndpoint(commercialCatalogueIntake, wiring.commercialRelations)},
				// 参与方身份两册（票 admin-remainder-mechanism-batch/01）各立入口，不并进上面
				// 载体目录的读口：载体是版本化商业对象，身份与关系是登记→生效→停用的生命周期，
				// 行形状与状态代数不同（裁决在 ports.PartyIdentityCatalogueRead 注释）。
				// 身份本体那一册与法人、关系两册各立入口（票 admin-remainder-mechanism-batch/01
				// 的补格裁定）：一个参与方既可以不是法人、也可以不在任何关系里，被停用的那种恰恰
				// 如此；不给它自己的入口，身份生命周期的`已登记`与`已停用`两格在管理台就没有实例
				// 可显，而那正是本票标题那个生命周期。三口共用同一个读口参数与同一个 Intake 变量。
				{Pattern: "/commercial-business-parties", Handler: commercialhttp.NewQueryBusinessPartiesEndpoint(commercialCatalogueIntake, wiring.partyIdentities)},
				// 业务参与方修订历史（票 admin-web-group-legal-entities/12）：参与方册那一页详情抽屉的供数面，按路径里的参与方展开
				// 整条修订链。同读口参数、同 Intake 变量，裁决与下面法人册那一行一字不改（在 ports.BusinessPartyRevisionHistoryRead）；
				// {partyId} 由 chi 填进 PathValue，端点按同名取。
				{Pattern: "/commercial-business-parties/{partyId}/revisions", Handler: commercialhttp.NewQueryBusinessPartyRevisionsEndpoint(commercialCatalogueIntake, wiring.partyIdentities)},
				// 参与方资料修订历史（ADR-0369）：往来单位资料分区的供数面，交全部修订与此刻有效那一笔的修订号（判法在领域）。
				{Pattern: "/commercial-business-parties/{partyId}/profile-revisions", Handler: commercialhttp.NewQueryBusinessPartyProfileRevisionsEndpoint(commercialCatalogueIntake, wiring.businessPartyProfiles, systemClock{}.Now)},
				// 往来单位通讯录：跨单位按职能找人，读的是资料登记册里各家此刻生效的那一版。
				{Pattern: "/commercial-business-party-contacts", Handler: commercialhttp.NewQueryBusinessPartyContactsEndpoint(commercialCatalogueIntake, wiring.businessPartyContacts)},
				{Pattern: "/commercial-group-legal-entities", Handler: commercialhttp.NewQueryGroupLegalEntitiesEndpoint(commercialCatalogueIntake, wiring.partyIdentities)},
				// 责任法人修订历史（票 admin-web-group-legal-entities/03）：法人册那一页详情抽屉的供数面，按路径里的法人展开
				// 整条修订链。同读口参数、同 Intake 变量（读同一张表、同一租户作用域、供同一页——裁决在 ports.LegalEntityRevisionHistoryRead）；
				// 挂操作者查阅读（票 operator-channel/05）。{legalEntityId} 由 chi 填进 PathValue，端点按同名取。
				{Pattern: "/commercial-group-legal-entities/{legalEntityId}/revisions", Handler: commercialhttp.NewQueryLegalEntityRevisionsEndpoint(commercialCatalogueIntake, wiring.partyIdentities)},
				// 法人资料修订历史（ADR-0145 决定三，票 legal-entity-profile/03）：法人资料页的供数面，按路径里的法人展开资料修订链。
				// 同 Intake 变量，挂操作者查阅读（票 operator-channel/05）；读口参数另立——资料修订在自己的登记册上，
				// 生产装配交入的是资料登记册适配器而不是商业目录适配器。本口只交修订事实，此刻有效的是哪一笔由按时点解析回答。
				{Pattern: "/commercial-group-legal-entities/{legalEntityId}/profile-revisions", Handler: commercialhttp.NewQueryLegalEntityProfileRevisionsEndpoint(commercialCatalogueIntake, wiring.legalEntityProfiles)},
				// 法人资料按时点解析（ADR-0145 决定五、六，票 legal-entity-profile/05）：给定时点答那一刻有效的是哪一笔、能不能开立。
				// 同 Intake 变量，挂操作者查阅读（票 operator-channel/05）；第二参是应用读用例而不是读口——哪一笔有效只能由
				// 领域对时点判出，在装配点预先挑一遍就等于为同一判断立第二个口径。
				{Pattern: "/commercial-group-legal-entities/{legalEntityId}/profile-resolution", Handler: commercialhttp.NewQueryLegalEntityProfileResolutionEndpoint(commercialCatalogueIntake, wiring.legalEntityProfileResolver)},
				{Pattern: "/commercial-party-relationships", Handler: commercialhttp.NewQueryPartyRelationshipsEndpoint(commercialCatalogueIntake, wiring.partyIdentities)},
				// 货主客户账户册（票 admin-write-faces/04）——身份三级里的第三级，独立入口且独立读口
				// 参数：它按 CONTEXT 落在客户与合同页而不是上面两册所在的页（一页一入口），读口跟着
				// 页走；不并进 /commercial-customer-contracts，合同是商业版本、账户是身份登记修订，
				// 状态代数不同（裁决在 ports.CustomerAccountCatalogueRead 注释）。生产装配交入的仍是
				// 同一只商业目录适配器。
				{Pattern: "/commercial-customer-accounts", Handler: commercialhttp.NewQueryCustomerAccountsEndpoint(commercialCatalogueIntake, wiring.customerAccounts)},
				// 产品—渠道映射册（票 admin-remainder-mechanism-batch/02）独立入口，不并进
				// /commercial-service-products：那边上列版本壳，这边上列登记册信封（产品×渠道
				// ×区间的修订），行形状与修订轴不同（裁决在 ports.ProductChannelMappingCatalogueRead）。
				{Pattern: "/commercial-product-channel-mappings", Handler: commercialhttp.NewQueryProductChannelMappingsEndpoint(commercialCatalogueIntake, wiring.productChannelMappings)},
				// 待批准发布载体的读回（ADR-0314 决定一）：列表与单份读回各立入口，挂操作者查阅读，
				// 与批准、发布两个写口各走各的授予面。读的是载体册适配器（同一张表的写口在登记写面上另装配）。
				{Pattern: "/commercial-open-publication-drafts", Handler: commercialhttp.NewQueryPublicationDraftsEndpoint(commercialCatalogueIntake, wiring.publicationDrafts)},
				{Pattern: "/commercial-publication-draft-readbacks/{kind}/{objectId}/{version}", Handler: commercialhttp.NewQueryPublicationDraftEndpoint(commercialCatalogueIntake, wiring.publicationDrafts)},
				// 商业版本按身份读回（ADR-0361 决定一）：管理台对象页的供数面，三个目录读口按类别分派，答与该类别目录行同形的一份。
				// 同 Intake 变量，挂操作者查阅读；交入的三只读口与各目录列表口是同一只商业目录适配器——按身份读回是列表的投影。
				{Pattern: "/commercial-version-readbacks/{kind}/{objectId}/{version}", Handler: commercialhttp.NewQueryCommercialVersionEndpoint(commercialCatalogueIntake, wiring.serviceProducts, wiring.commercialRelations, wiring.commercialPolicies)},
				// 下一版叫什么：版本号由系统排，发布表单照这里答的送。同 Intake 变量，挂操作者查阅读；读的是商业目录适配器上的版本册与载体册。
				{Pattern: "/commercial-version-numbering/{kind}/{objectId}", Handler: commercialhttp.NewQueryCommercialVersionNumberingEndpoint(commercialCatalogueIntake, wiring.commercialVersionLabels)},
				// 映射修订历史（票 party-commercial-uiux-backend/02）：渠道产品目录页详情抽屉「历史」栏的供数面，按路径里的映射展开整条修订链。
				// 同读口参数、同 Intake 变量，裁决与业务参与方修订历史那一行一字不改（在 ports.ProductChannelMappingRevisionHistoryRead）；
				// {mappingId} 由路由填进 PathValue，端点按同名取。
				{Pattern: "/commercial-product-channel-mappings/{mappingId}/revisions", Handler: commercialhttp.NewQueryProductChannelMappingRevisionsEndpoint(commercialCatalogueIntake, wiring.productChannelMappings)},
				// 渠道产品目录与修订链：映射与账号使用授权指着的那一串渠道标识在这里有正文（谁卖的、标称走哪家承运）。
				{Pattern: "/commercial-channel-products", Handler: commercialhttp.NewQueryChannelProductsEndpoint(commercialCatalogueIntake, wiring.channelProducts)},
				{Pattern: "/commercial-channel-products/{channelProductId}/revisions", Handler: commercialhttp.NewQueryChannelProductRevisionsEndpoint(commercialCatalogueIntake, wiring.channelProducts)},
				// 渠道账号使用授权目录：登记与撤销两个写口在登记写面上，这里上列各笔授权的最新修订，并按授权展开修订链（改过有效期、何时凭什么撤销）。
				{Pattern: "/commercial-channel-account-uses", Handler: commercialhttp.NewQueryChannelAccountUsesEndpoint(commercialCatalogueIntake, wiring.channelAccountUses)},
				{Pattern: "/commercial-channel-account-uses/{authorizationId}/revisions", Handler: commercialhttp.NewQueryChannelAccountUseRevisionsEndpoint(commercialCatalogueIntake, wiring.channelAccountUses)},
				// 注册号类型目录（ADR-0145 决定一，票 legal-entity-profile/01）：按注册国家 / 地区登记的
				// 类型、格式与所属层的最新修订。判号不走本口，走 ports.RegistrationNumberTypeLookup。
				{Pattern: "/commercial-registration-number-types", Handler: commercialhttp.NewQueryRegistrationNumberTypesEndpoint(commercialCatalogueIntake, wiring.registrationNumberTypes)},
				// 注册号类型的参考配置（ADR-0147）：随产品发布的各国家 / 地区的类型，管理台「基础数据 › 注册号类型」列「采用」候选的
				// 供数面。答的是产品内容、不读库；仍挂操作者查阅读，同 Intake 变量。
				{Pattern: "/commercial-registration-number-type-references", Handler: commercialhttp.NewQueryRegistrationNumberTypeReferencesEndpoint(commercialCatalogueIntake, wiring.registrationNumberTypeReferences)},
				// 随产品发布的全部参考配置（ADR-0147）：接单规则包引提交条件、时点语义那几格列候选的供数面。产品内容、不读库，同上。
				{Pattern: "/commercial-reference-configurations", Handler: commercialhttp.NewQueryReferenceConfigurationsEndpoint(commercialCatalogueIntake, wiring.referenceConfigurations)},
				// 产品模板：起草接单规则包时带出与租户无关的那几格。产品内容、不读库，同上。
				{Pattern: "/commercial-product-templates", Handler: commercialhttp.NewQueryProductTemplatesEndpoint(commercialCatalogueIntake, wiring.productTemplates)},
				// 启用范围读回（ADR-0345）：按种类读出本租户册上登过的每个码此刻的状态与全部修订；册上没有行的码不在结果里
				// （未配置由缺席表达）。同 Intake 变量，挂操作者查阅读；此刻的状态由读侧编排对读的这一刻导出，不在装配点预先挑。
				{Pattern: "/reference-data/enablement", Handler: commercialhttp.NewQueryReferenceEnablementsEndpoint(commercialCatalogueIntake, wiring.referenceEnablements)},
				{Pattern: "/reference-data/country-usage", Handler: commercialhttp.NewCountryUsageEndpoint(commercialCatalogueIntake, wiring.countryUsage)},
				{Pattern: "/reference-data/currency-usage", Handler: commercialhttp.NewCurrencyUsageEndpoint(commercialCatalogueIntake, wiring.currencyUsage)},
				{Pattern: "/commercial-signing-evidences/{kind}/{objectId}/{version}", Handler: commercialhttp.NewQuerySigningEvidencesEndpoint(commercialCatalogueIntake, wiring.signingEvidences)},
			}
		},
	})
}

// 明细归各自的册，组合时只收国家码与数量；任一已开通的来源读失败都不把空白当零。
func countryUsageReader(sources endpointSources, commercial *pcpostgres.ReferenceEnablements) commercialhttp.CountryUsageReader {
	return func(ctx context.Context, tenant commercialdomain.TenantID, scope commercialhttp.ReferenceVisibility) (commercialhttp.CountryUsage, error) {
		var result commercialhttp.CountryUsage
		counts, err := commercial.CountryReferences(ctx, tenant)
		if err != nil {
			return result, err
		}
		result.Companies, result.Parties, result.Types = counts.Companies, counts.Parties, counts.Types
		network, err := nrpostgres.NewNetworkCatalog(sources.db)
		if err != nil {
			return result, err
		}
		result.Areas, err = network.CountryAreaCounts(ctx, tenant.String())
		if err != nil || !sources.warehouseFulfillment {
			return result, err
		}
		warehouses, err := whpostgres.NewWarehouses(sources.db)
		if err != nil {
			return result, err
		}
		visible, goods, err := warehouses.CountryUsage(ctx, tenant.String(), whpostgres.ReferenceVisibility(scope))
		if err != nil {
			return result, err
		}
		result.Fulfillment = &commercialhttp.FulfillmentCountryUsage{Warehouses: visible, Goods: goods, AllWarehouses: scope.AllWarehouses, AllCustomers: scope.AllCustomers}
		return result, nil
	}
}
