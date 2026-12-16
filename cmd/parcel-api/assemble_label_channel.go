package main

import (
	"context"
	"fmt"

	bentoapp "go.idp.xyz/idp-bento-go/application"
	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	pppostgres "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/channel/usps"
	shipmenthttp "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/http"
	psidentity "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/identity"
	pspricing "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/parcelpricing"
	pscommercial "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/partycommercial"
	pspostgres "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	shipmentapp "go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	shipmentdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	shipmentports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	pcpostgres "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
)

// 本文件是面单渠道写链的组合根（票 label-channel/28 裁乙）：择优 → 建立 → 提交渠道 →（07 出向）→ 记录结果 →
// 票 26 的定案触发，整条链在这一处接线。它照既有 build*Orchestration 家族只接线不加规则：候选收窄归 PC、评价归 PP、
// 并列归 PS 比较器、七类依据的翻译归 adapters/partycommercial（票 29）。
//
// 触发面是 endpoints_label_transaction_operations.go 登的那一组运营口（dox/decisions.md「产品形态」），两条路进同一套编排：
// 没有渠道连接器的租户，操作员照合同手工指名渠道依据建立、在渠道门户下单后标成已提交、照回执录入结果；渠道账号登了
// 渠道端点的，「发往渠道」由出向编排调那家适配器、按处置记结果并收面单文件，「收口不确定」「在渠道上作废」同走适配器。
// 择优建立是建立的另一形。特性的 build 装配本组合根，构造失败进程启动即退出。
//
// 渠道约束、计价输入、BUY 价卡，以及翻译器的账号使用授权选法、供应商协议选法，是租户取值：生产装配从渠道择优取数
// 登记上答（计价输入另取委托上申报的重量、尺寸与两端邮编）。没登的商业范围，择优建立那一形照旧在择优那一格因约束未配置
// 停下，不建立交易、不写决定记录；没登的候选带着`待判断`参选。接受时解析回指不是那一类，生产装配直接装接受决定读口
// （ADR-0159），没有可替换的缝。手工建立不经择优，不受这几格影响。

// labelChannelSources 是组合根留给测试的缝：填了哪一格，那一问就由填的那只答；留 nil 的格照生产装配从取数登记上答。
// 接受时解析回指不在这些缝里。
type labelChannelSources struct {
	Constraints  pscommercial.ChannelConstraintSource
	PricingInput pspricing.PricingInputSource
	BuyPlans     pspricing.ChannelBuyPlanSource
	Accounts     pscommercial.ChannelAccountUseSource
	Agreements   pscommercial.SupplierAgreementSource
}

// labelChannelSeams 是 buildLabelChannelOrchestrationWith 收的全部可替换处：labelChannelSources 的各格，加上只给测试用的
// 端口级替身（装配、成本、翻译；nil 则用真适配器）。替身存在的理由：真装配与真翻译读的是 PC 的映射、发布册、
// 账号使用授权与供应商协议，那些行是租户取值、装配测试的库里没有，验收路径要走到择优落定之后只能在端口这一层换合成
// 替身；生产装配从不填它们（buildLabelChannelOrchestration 交零值）。
type labelChannelSeams struct {
	labelChannelSources
	Assembly   shipmentports.ChannelCandidateAssembly
	Costs      shipmentports.ChannelCandidateCostSource
	Translator shipmentports.ChannelSelectionBasisTranslator
}

// labelChannelOrchestration 是接线的产物：前置步编排（择优 → 翻译 → 建立）、事务壳里的 06 五步、07 出向编排。
//
// Flow 内部已经套了事务壳（择优一段、建立一段各一个），调用方直接调；Transactions 是同一只 06 编排的事务壳，
// 供 Flow 之后的四步（提交渠道 / 结果不确定 / 记录结果 / 后续动作）用——它们都要事务，且后两步与判断意图入队同笔。
type labelChannelOrchestration struct {
	Flow         *shipmentapp.EstablishSelectedLabelTransactionHandler
	Transactions transactionalLabelTransactions
	// Documents 是面单文件本体的存放口；下载口读它的读半边，上传口经 Operator 走带存放的追加。
	Documents shipmentports.LabelDocumentStore
	// Operator 是手工那条路的运营口背后的组合（dox/decisions.md「产品形态」）：手工两步（建立、录结果）各带留痕同笔，
	// 择优建立走 Flow，其余三步走 Transactions。
	Operator shipmenthttp.LabelTransactionOperator
	// Channel 是连接器那条路的运营口背后的组合：发往渠道、收口不确定、在渠道上作废、登记渠道端点。前三只调的适配器按
	// 交易的渠道账号登记的渠道端点选；没登端点的账号一律答未配置、不发起任何调用（ADR-0090 决定五）。
	Channel shipmenthttp.LabelChannelOperator
	// Endpoints 是渠道端点登记册；查看口读它。
	Endpoints shipmentports.LabelChannelEndpointRegistry
	// Sourcings 是渠道择优取数登记册，查看口读它；SourcingRegistrar 是套了事务壳的登记写口。
	Sourcings         shipmentports.ChannelSelectionSourcingRegistry
	SourcingRegistrar shipmenthttp.ChannelSelectionSourcingRegistrar
}

// labelChannelGateways 是随产品发布的渠道适配器表：渠道端点上的 kind 对到哪只适配器。登了一个表里没有的 kind 不是错，
// 那个账号答未配置。
type labelChannelGateways map[string]shipmentports.LabelChannelGateway

var _ shipmentapp.LabelChannelGatewayResolver = labelChannelGateways{}

func (gateways labelChannelGateways) GatewayFor(kind shipmentdomain.LabelChannelKind) (shipmentports.LabelChannelGateway, bool) {
	gateway, found := gateways[kind.String()]
	return gateway, found
}

// productLabelChannelGateways 列出随产品发布的适配器。适配器自己不带地址与凭据：两样逐次取自渠道端点，凭据值取自
// 运行环境里端点指名的那个变量。
func productLabelChannelGateways() labelChannelGateways {
	return labelChannelGateways{usps.Kind: usps.New(nil, nil, nil)}
}

// buildLabelChannelOrchestration 是生产装配：labelChannelSources 的各格都从渠道择优取数登记上答，装配、成本、翻译都是
// 真适配器，接受时解析回指装接受决定读口。
func buildLabelChannelOrchestration(db *bentopg.DB) (labelChannelOrchestration, error) {
	return buildLabelChannelOrchestrationWith(db, labelChannelSeams{})
}

// buildLabelChannelOrchestrationWith 让测试把缝配上合成串走通链的后半段；生产不调它。
func buildLabelChannelOrchestrationWith(db *bentopg.DB, seams labelChannelSeams) (labelChannelOrchestration, error) {
	none := labelChannelOrchestration{}
	if db == nil {
		return none, fmt.Errorf("parcel-api: label channel: db is nil")
	}
	clock := systemClock{}
	transactor := db.Transactor()
	sources := seams.labelChannelSources

	// labelChannelSources 留 nil 的各格从渠道择优取数登记上答：客户渠道约束、各候选的账号使用授权与供应商协议读登记；计价输入取委托申报加登记
	// 的采购计价范围；各候选的采购价卡按登记的那一版去价卡册取。协议内容读口与委托仓储在后面的翻译器与出向编排里还要用。
	sourcings, err := pspostgres.NewChannelSelectionSourcings(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: channel selection sourcings: %w", err)
	}
	rulings, err := pspostgres.NewChannelTieRulings(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: channel tie rulings: %w", err)
	}
	agreements, err := pcpostgres.NewSupplierAgreementContents(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: supplier agreement contents: %w", err)
	}
	requests, err := pspostgres.NewShipmentRequests(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: shipment requests: %w", err)
	}
	priceCards, err := pppostgres.NewPriceCards(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: price cards: %w", err)
	}
	registeredSourcing, err := pscommercial.NewRegisteredChannelSourcing(sourcings, agreements)
	if err != nil {
		return none, fmt.Errorf("parcel-api: registered channel sourcing: %w", err)
	}
	registeredPricing, err := pspricing.NewRegisteredChannelPricing(sourcings, requests, priceCards)
	if err != nil {
		return none, fmt.Errorf("parcel-api: registered channel pricing: %w", err)
	}
	if sources.Constraints == nil {
		sources.Constraints = registeredSourcing
	}
	if sources.Accounts == nil {
		sources.Accounts = registeredSourcing
	}
	if sources.Agreements == nil {
		sources.Agreements = registeredSourcing
	}
	if sources.PricingInput == nil {
		sources.PricingInput = registeredPricing
	}
	if sources.BuyPlans == nil {
		sources.BuyPlans = registeredPricing
	}

	// 择优编排：装配适配器读 PC 的产品—渠道映射与发布册，约束口按缝；成本适配器的两个取数口按缝。
	mappings, err := pcpostgres.NewProductChannelMappings(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: product channel mappings: %w", err)
	}
	publications, err := pcpostgres.NewCommercialPublications(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: commercial publications: %w", err)
	}
	var assembly shipmentports.ChannelCandidateAssembly = pscommercial.NewChannelCandidateAssembler(pscommercial.ChannelCandidateAssemblerDeps{
		Mappings:    mappings,
		Publication: publications,
		Constraints: sources.Constraints,
	})
	if seams.Assembly != nil {
		assembly = seams.Assembly
	}
	// 评价经 parcel-pricing「对给定价卡形成试算」那一只：择优的输入只带两端邮编，分区由卡绑的分区目录读出，读数由它
	// 按卡补齐，与路由择优用的是同一份装配。
	planEvaluator, err := reroutePlanGivenEstimates(db, clock)
	if err != nil {
		return none, err
	}
	var costs shipmentports.ChannelCandidateCostSource = pspricing.NewChannelCandidateCostAdapter(pspricing.ChannelCandidateCostDeps{
		Input:     sources.PricingInput,
		Plans:     sources.BuyPlans,
		Evaluator: planEvaluator,
	})
	if seams.Costs != nil {
		costs = seams.Costs
	}
	// 留痕三件全装（票面红线原句）：登记册是 /channel-selection-decisions 读面的唯一来源。
	decisions, err := pspostgres.NewChannelSelectionDecisions(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: channel selection decisions: %w", err)
	}
	decisionIDs, err := psidentity.NewChannelSelectionDecisions()
	if err != nil {
		return none, fmt.Errorf("parcel-api: channel selection decision identities: %w", err)
	}

	// 票 29 的翻译器：五个 PC 读口必装（构造期拒 nil，票 lc/35 收 lc/29 评审那条）。账号使用授权与供应商协议按缝。
	// 接受时解析回指直接装接受决定读口，不留缝。
	authorizations, err := pcpostgres.NewChannelAccountUseAuthorizations(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: channel account use authorizations: %w", err)
	}
	channelProducts, err := pcpostgres.NewChannelProducts(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: channel products: %w", err)
	}
	resolutions, err := pscommercial.NewAcceptedDecisionResolution(requests)
	if err != nil {
		return none, fmt.Errorf("parcel-api: acceptance resolution: %w", err)
	}
	closures, err := pcpostgres.NewCommercialResolutions(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: commercial resolutions: %w", err)
	}
	legalEntities, err := pcpostgres.NewPartyIdentityRegistrations(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: party identity registrations: %w", err)
	}
	entities, err := pscommercial.NewClosureResponsibleEntity(closures, legalEntities)
	if err != nil {
		return none, fmt.Errorf("parcel-api: responsible legal entity: %w", err)
	}
	basisTranslator, err := pscommercial.NewChannelSelectionBasisTranslator(pscommercial.ChannelSelectionBasisTranslatorDeps{
		Accounts:       sources.Accounts,
		Agreements:     sources.Agreements,
		Resolutions:    resolutions,
		Authorizations: authorizations,
		Contents:       agreements,
		Channels:       channelProducts,
		Entities:       entities,
	})
	if err != nil {
		return none, fmt.Errorf("parcel-api: channel selection basis translator: %w", err)
	}
	// 择优先问这只翻译器哪几个候选此刻本就不能用，再去取成本：能不能用与译依据时核的是同一套读口、同一套判据。
	selection := shipmentapp.NewSelectChannelCandidateHandler(shipmentapp.SelectChannelCandidateDeps{
		Assembly:    assembly,
		Costs:       costs,
		Usability:   basisTranslator,
		Decisions:   decisions,
		DecisionIDs: decisionIDs,
		Clock:       clock,
		Rulings:     rulings,
	})
	var translator shipmentports.ChannelSelectionBasisTranslator = basisTranslator
	if seams.Translator != nil {
		translator = seams.Translator
	}

	// 06 编排：仓储、判断意图口（lc/26；构造器不校验它，装配点断言非 nil）、继续尝试登记册与当前有效终局的只读半边
	// （lc/32；构造器构造期拒 nil）、时钟。两个只读口接的是与 `/continued-attempt-closures` 写面和终局采用路径同款
	// 适配器的读半边（同一张表）——`Establish` 前核的就是那两处写下的关闭与终局，另接一处就看不见它们。
	transactions, err := pspostgres.NewLabelTransactions(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: label transactions: %w", err)
	}
	store, err := outbox.NewStore(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: outbox store: %w", err)
	}
	judgments, err := pspostgres.NewOutboxLabelTransactionJudgmentHandoff(db, store, clock)
	if err != nil {
		return none, fmt.Errorf("parcel-api: label transaction judgment handoff: %w", err)
	}
	if transactions == nil || judgments == nil {
		return none, fmt.Errorf("parcel-api: label transaction handler dependencies are nil")
	}
	registers, err := pspostgres.NewContinuedAttemptRegisters(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: continued attempt registers: %w", err)
	}
	finals, err := pspostgres.NewFinalOutcomes(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: final outcomes: %w", err)
	}
	cancellations, err := pspostgres.NewParcelCancellations(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: parcel cancellations: %w", err)
	}
	handler, err := shipmentapp.NewLabelTransactionHandler(shipmentapp.LabelTransactionDeps{
		Transactions:  transactions,
		Judgments:     judgments,
		Registers:     registers,
		Finals:        finals,
		Cancellations: cancellations,
		Clock:         clock,
	})
	if err != nil {
		return none, fmt.Errorf("parcel-api: label transaction handler: %w", err)
	}
	steps := transactionalLabelTransactions{transactor: transactor, inner: handler}

	flow := shipmentapp.NewEstablishSelectedLabelTransactionHandler(shipmentapp.EstablishSelectedLabelTransactionDeps{
		// 建立前那一问接交易仓储的读半边（票 35 裁决 1 取甲）：与建立步写的是同一张表，另接一处就看不见刚建的那笔。
		Lookup:       transactions,
		Selector:     transactionalChannelSelection{transactor: transactor, inner: selection},
		Translator:   translator,
		Transactions: steps,
	})
	entries, err := pspostgres.NewLabelTransactionManualEntries(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: label transaction manual entries: %w", err)
	}
	manual, err := shipmentapp.NewManualLabelTransactionHandler(shipmentapp.ManualLabelTransactionDeps{
		Steps:   handler,
		Entries: entries,
		Clock:   clock,
	})
	if err != nil {
		return none, fmt.Errorf("parcel-api: manual label transaction handler: %w", err)
	}
	// 面单文件本体的存放口与带存放的追加编排：本体与载荷记录同一笔（事务壳在 operator 上套）。下载口读的是同一只存放适配器。
	documents, err := pspostgres.NewLabelDocumentBodies(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: label document bodies: %w", err)
	}
	attach, err := shipmentapp.NewAttachLabelDocumentHandler(shipmentapp.AttachLabelDocumentDeps{
		Documents: documents,
		Steps:     handler,
		Clock:     clock,
	})
	if err != nil {
		return none, fmt.Errorf("parcel-api: attach label document handler: %w", err)
	}
	operator := labelTransactionOperator{
		flow:       flow,
		steps:      steps,
		manual:     transactionalManualLabelTransactions{transactor: transactor, inner: manual},
		attach:     attach,
		transactor: transactor,
	}

	// 07 出向编排：渠道端点登记册答「这个账号配了没有」，委托仓储答「这笔交易的面单内容齐不齐」（与地址要素读口同一只
	// 适配器），适配器表答「那家在不在产品里」。它要的 06 各步与收件一步都是已套壳的：先把`已提交渠道`单独提交，再调渠道。
	endpoints, err := pspostgres.NewLabelChannelEndpoints(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: label channel endpoints: %w", err)
	}
	dispatch, err := shipmentapp.NewDispatchLabelToChannelHandler(shipmentapp.DispatchLabelToChannelDeps{
		Transactions: transactions,
		ByParcel:     transactions,
		Endpoints:    endpoints,
		Content:      requests,
		Gateways:     productLabelChannelGateways(),
		Steps:        steps,
		Documents:    operator,
		Clock:        clock,
	})
	if err != nil {
		return none, fmt.Errorf("parcel-api: label channel dispatch handler: %w", err)
	}
	settle, err := shipmentapp.NewSettleLabelSubmissionHandler(dispatch)
	if err != nil {
		return none, fmt.Errorf("parcel-api: label submission settlement handler: %w", err)
	}
	void, err := shipmentapp.NewVoidLabelAtChannelHandler(dispatch, steps)
	if err != nil {
		return none, fmt.Errorf("parcel-api: label void handler: %w", err)
	}
	channel := labelChannelOperator{
		dispatch:   dispatch,
		settle:     settle,
		void:       void,
		endpoints:  endpoints,
		sourcings:  sourcings,
		transactor: transactor,
		clock:      clock,
	}
	return labelChannelOrchestration{
		Flow:              flow,
		Transactions:      steps,
		Documents:         documents,
		Operator:          operator,
		Channel:           channel,
		Endpoints:         endpoints,
		Sourcings:         sourcings,
		SourcingRegistrar: channel,
	}, nil
}

// labelChannelOperator 把连接器那条路的三只编排与渠道端点登记合成运营口看到的一只，实现 shipmenthttp.LabelChannelOperator。
// 三只编排自己不持事务（各步的壳已在它们的依赖上）；登记端点在这里套一笔。
type labelChannelOperator struct {
	dispatch   *shipmentapp.DispatchLabelToChannelHandler
	settle     *shipmentapp.SettleLabelSubmissionHandler
	void       *shipmentapp.VoidLabelAtChannelHandler
	endpoints  shipmentports.LabelChannelEndpointRegistry
	sourcings  shipmentports.ChannelSelectionSourcingRegistry
	transactor bentoapp.Transactor
	clock      shipmentports.Clock
}

var (
	_ shipmenthttp.LabelChannelOperator              = labelChannelOperator{}
	_ shipmenthttp.ChannelSelectionSourcingRegistrar = labelChannelOperator{}
)

// RegisterChannelSelectionSourcing 把一份渠道择优取数登记落成该范围的一条新修订，套一笔事务。
func (operator labelChannelOperator) RegisterChannelSelectionSourcing(ctx context.Context, command shipmenthttp.ChannelSelectionSourcingRegistrationCommand) (shipmentports.ChannelSelectionSourcingRecord, error) {
	record := shipmentports.ChannelSelectionSourcingRecord{Sourcing: command.Sourcing, RegisteredAt: operator.clock.Now(), RegisteredBy: command.RegisteredBy}
	err := operator.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		revision, registerErr := operator.sourcings.Register(txCtx, record.Sourcing, record.RegisteredAt, record.RegisteredBy)
		if registerErr != nil {
			return registerErr
		}
		record.Revision = revision
		return nil
	})
	if err != nil {
		return shipmentports.ChannelSelectionSourcingRecord{}, err
	}
	return record, nil
}

func (operator labelChannelOperator) Dispatch(ctx context.Context, command shipmentapp.DispatchLabelToChannelCommand) (shipmentapp.LabelDispatchResult, error) {
	return operator.dispatch.Dispatch(ctx, command)
}

func (operator labelChannelOperator) Settle(ctx context.Context, command shipmentapp.SettleLabelSubmissionCommand) (shipmentapp.LabelSettlementResult, error) {
	return operator.settle.Settle(ctx, command)
}

func (operator labelChannelOperator) Void(ctx context.Context, command shipmentapp.VoidLabelAtChannelCommand) (shipmentapp.LabelVoidResult, error) {
	return operator.void.Void(ctx, command)
}

func (operator labelChannelOperator) RegisterEndpoint(ctx context.Context, command shipmenthttp.LabelChannelEndpointRegistrationCommand) (shipmentports.LabelChannelEndpointRecord, error) {
	record := shipmentports.LabelChannelEndpointRecord{Endpoint: command.Endpoint, RegisteredAt: operator.clock.Now(), RegisteredBy: command.RegisteredBy}
	err := operator.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		revision, registerErr := operator.endpoints.Register(txCtx, record.Endpoint, record.RegisteredAt, record.RegisteredBy)
		if registerErr != nil {
			return registerErr
		}
		record.Revision = revision
		return nil
	})
	if err != nil {
		return shipmentports.LabelChannelEndpointRecord{}, err
	}
	return record, nil
}

// labelTransactionOperator 把三只编排合成运营六口看到的一只，实现 shipmenthttp.LabelTransactionOperator。它不加规则：
// 哪一步进哪只编排是接线，每只编排自己的事务壳照旧。
type labelTransactionOperator struct {
	flow   *shipmentapp.EstablishSelectedLabelTransactionHandler
	steps  transactionalLabelTransactions
	manual transactionalManualLabelTransactions
	// attach 的事务壳就地套：本体存放与载荷记录同一笔，壳只管提交与回滚。
	attach     *shipmentapp.AttachLabelDocumentHandler
	transactor bentoapp.Transactor
}

var _ shipmenthttp.LabelTransactionOperator = labelTransactionOperator{}

func (operator labelTransactionOperator) AttachLabelDocument(ctx context.Context, command shipmentapp.AttachLabelDocumentCommand) (shipmentapp.LabelTransactionResult, error) {
	var result shipmentapp.LabelTransactionResult
	err := operator.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		attached, attachErr := operator.attach.Attach(txCtx, command)
		if attachErr != nil {
			return attachErr
		}
		result = attached
		return nil
	})
	if err != nil {
		return shipmentapp.LabelTransactionResult{}, err
	}
	return result, nil
}

func (operator labelTransactionOperator) EstablishManually(ctx context.Context, command shipmentapp.EstablishLabelTransactionManuallyCommand) (shipmentapp.LabelTransactionResult, error) {
	return operator.manual.EstablishManually(ctx, command)
}

func (operator labelTransactionOperator) EstablishSelected(ctx context.Context, command shipmentapp.EstablishSelectedLabelTransactionCommand) (shipmentapp.SelectedLabelTransactionResult, error) {
	return operator.flow.Establish(ctx, command)
}

func (operator labelTransactionOperator) SubmitToChannel(ctx context.Context, command shipmentapp.SubmitLabelTransactionCommand) (shipmentapp.LabelTransactionResult, error) {
	return operator.steps.SubmitToChannel(ctx, command)
}

func (operator labelTransactionOperator) MarkResultUncertain(ctx context.Context, command shipmentapp.MarkLabelResultUncertainCommand) (shipmentapp.LabelTransactionResult, error) {
	return operator.steps.MarkResultUncertain(ctx, command)
}

func (operator labelTransactionOperator) RecordChannelResultManually(ctx context.Context, command shipmentapp.RecordLabelChannelResultManuallyCommand) (shipmentapp.LabelTransactionResult, error) {
	return operator.manual.RecordChannelResultManually(ctx, command)
}

func (operator labelTransactionOperator) AppendFollowUpAction(ctx context.Context, command shipmentapp.AppendLabelFollowUpActionCommand) (shipmentapp.LabelTransactionResult, error) {
	return operator.steps.AppendFollowUpAction(ctx, command)
}

// transactionalManualLabelTransactions 是手工两步的事务壳：那一步的交易写回与留痕同一笔，留痕写不下整步回滚。
type transactionalManualLabelTransactions struct {
	transactor bentoapp.Transactor
	inner      *shipmentapp.ManualLabelTransactionHandler
}

func (steps transactionalManualLabelTransactions) EstablishManually(
	ctx context.Context,
	command shipmentapp.EstablishLabelTransactionManuallyCommand,
) (shipmentapp.LabelTransactionResult, error) {
	return steps.within(ctx, func(txCtx context.Context) (shipmentapp.LabelTransactionResult, error) {
		return steps.inner.EstablishManually(txCtx, command)
	})
}

func (steps transactionalManualLabelTransactions) RecordChannelResultManually(
	ctx context.Context,
	command shipmentapp.RecordLabelChannelResultManuallyCommand,
) (shipmentapp.LabelTransactionResult, error) {
	return steps.within(ctx, func(txCtx context.Context) (shipmentapp.LabelTransactionResult, error) {
		return steps.inner.RecordChannelResultManually(txCtx, command)
	})
}

func (steps transactionalManualLabelTransactions) within(
	ctx context.Context,
	step func(context.Context) (shipmentapp.LabelTransactionResult, error),
) (shipmentapp.LabelTransactionResult, error) {
	var result shipmentapp.LabelTransactionResult
	err := steps.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		handled, stepErr := step(txCtx)
		if stepErr != nil {
			return stepErr
		}
		result = handled
		return nil
	})
	if err != nil {
		return shipmentapp.LabelTransactionResult{}, err
	}
	return result, nil
}

// transactionalChannelSelection 把择优那一段包进一笔事务：决定记录经登记册写口落库，按框架合同无事务即拒，
// 事务边界归装配点（ADR-0134 决定三的同一条纪律）。它与建立那一段分开成两笔：翻译停下时决定记录仍在——
// 择优留痕在择优那一步已写完（翻译适配器头注原句），不随翻译或建立的失败回滚。壳只管事务：Select 不返 error
// 就提交、返 error 就回滚——并列与无人参选是编排的结果格（票 35 做法二），随事务一起提交，壳不认任何领域哨兵。
type transactionalChannelSelection struct {
	transactor bentoapp.Transactor
	inner      *shipmentapp.SelectChannelCandidateHandler
}

var _ shipmentapp.ChannelSelector = transactionalChannelSelection{}

func (selection transactionalChannelSelection) Select(
	ctx context.Context,
	query shipmentports.ChannelSelectionQuery,
) (shipmentapp.ChannelSelectionResult, error) {
	return selection.within(ctx, func(txCtx context.Context) (shipmentapp.ChannelSelectionResult, error) {
		return selection.inner.Select(txCtx, query)
	})
}

// SelectWithRuling 与 Select 同一只壳：这一次比出来的决定与挂在它上面的裁决同一笔提交。
func (selection transactionalChannelSelection) SelectWithRuling(
	ctx context.Context,
	query shipmentports.ChannelSelectionQuery,
	ruling shipmentapp.ChannelTieRulingRequest,
) (shipmentapp.ChannelSelectionResult, error) {
	return selection.within(ctx, func(txCtx context.Context) (shipmentapp.ChannelSelectionResult, error) {
		return selection.inner.SelectWithRuling(txCtx, query, ruling)
	})
}

func (selection transactionalChannelSelection) within(
	ctx context.Context,
	step func(context.Context) (shipmentapp.ChannelSelectionResult, error),
) (shipmentapp.ChannelSelectionResult, error) {
	var result shipmentapp.ChannelSelectionResult
	err := selection.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		selected, selectErr := step(txCtx)
		if selectErr != nil {
			return selectErr
		}
		result = selected
		return nil
	})
	if err != nil {
		return shipmentapp.ChannelSelectionResult{}, err
	}
	return result, nil
}

// transactionalLabelTransactions 是 06 五步的事务壳：每步各一笔。后两步的判断意图入队与 Save 同笔（ADR-0134
// 决定三），编排返回 error 时整笔回滚，调用方重放这一步。
type transactionalLabelTransactions struct {
	transactor bentoapp.Transactor
	inner      *shipmentapp.LabelTransactionHandler
}

var _ shipmentapp.LabelTransactionEstablisher = transactionalLabelTransactions{}

func (steps transactionalLabelTransactions) Establish(
	ctx context.Context,
	command shipmentapp.EstablishLabelTransactionCommand,
) (shipmentapp.LabelTransactionResult, error) {
	return steps.within(ctx, func(txCtx context.Context) (shipmentapp.LabelTransactionResult, error) {
		return steps.inner.Establish(txCtx, command)
	})
}

func (steps transactionalLabelTransactions) SubmitToChannel(
	ctx context.Context,
	command shipmentapp.SubmitLabelTransactionCommand,
) (shipmentapp.LabelTransactionResult, error) {
	return steps.within(ctx, func(txCtx context.Context) (shipmentapp.LabelTransactionResult, error) {
		return steps.inner.SubmitToChannel(txCtx, command)
	})
}

func (steps transactionalLabelTransactions) MarkResultUncertain(
	ctx context.Context,
	command shipmentapp.MarkLabelResultUncertainCommand,
) (shipmentapp.LabelTransactionResult, error) {
	return steps.within(ctx, func(txCtx context.Context) (shipmentapp.LabelTransactionResult, error) {
		return steps.inner.MarkResultUncertain(txCtx, command)
	})
}

func (steps transactionalLabelTransactions) RecordChannelResult(
	ctx context.Context,
	command shipmentapp.RecordLabelChannelResultCommand,
) (shipmentapp.LabelTransactionResult, error) {
	return steps.within(ctx, func(txCtx context.Context) (shipmentapp.LabelTransactionResult, error) {
		return steps.inner.RecordChannelResult(txCtx, command)
	})
}

func (steps transactionalLabelTransactions) AppendFollowUpAction(
	ctx context.Context,
	command shipmentapp.AppendLabelFollowUpActionCommand,
) (shipmentapp.LabelTransactionResult, error) {
	return steps.within(ctx, func(txCtx context.Context) (shipmentapp.LabelTransactionResult, error) {
		return steps.inner.AppendFollowUpAction(txCtx, command)
	})
}

func (steps transactionalLabelTransactions) within(
	ctx context.Context,
	step func(context.Context) (shipmentapp.LabelTransactionResult, error),
) (shipmentapp.LabelTransactionResult, error) {
	var result shipmentapp.LabelTransactionResult
	err := steps.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		handled, stepErr := step(txCtx)
		if stepErr != nil {
			return stepErr
		}
		result = handled
		return nil
	})
	if err != nil {
		return shipmentapp.LabelTransactionResult{}, err
	}
	return result, nil
}
