// form_evaluation_from_request.go 编排 UC-SA-002 步 2 后半在 parcel-pricing 这一侧的「按评价请求形成评价」
// （票 sa-cc/11 裁决 1）：settlement-accounting 登记一份评价请求并经信封交出引用，本上下文按引用取回主要范围、
// 计算目的、合格来源引用与计价基准时点，三步形成评价——① 解析在用价卡版本 → ② 造不可变计价输入快照 →
// ③ 造 domain.EvaluationRequest 交**既有** EvaluatePricingHandler.Handle。幂等 / 入册 / 交付照旧由它承担，本文件
// 不改它、不绕它。这是 PP 第一条生产形成路：此前评价只由测试与 HTTP 回放门形成。
package application

import (
	"context"
	"errors"
	"fmt"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
)

// ErrNilDependency 是构造期漏装一口的哨兵（形照 SA application 同名哨兵）：装配方按 errors.Is 能把「装配漏了」
// 与别的构造错误分开。
var ErrNilDependency = errors.New("parcel pricing: nil dependency")

// ErrUnexpectedFormationOutcome 说明既有评价编排交回了本入口结构上到不了的结果——新铸的标识不该在册，所以
// `已存在` 与 `冲突` 两格在这里只可能是标识撞号或替身装错；静默入账等于替编排作判断，响亮报错。
var ErrUnexpectedFormationOutcome = errors.New("parcel pricing: unexpected evaluation formation outcome")

// FormEvaluationFromRequestOutcome 是「按评价请求形成评价」的封闭结果。按恢复动作分格（ADR-0029）：已形成 /
// 已存在是答案；未配置要去登记价卡；适用冲突要人裁；输入不可得要等提供方那一侧的读口；未受理要改请求；
// 未决要等依赖。
type FormEvaluationFromRequestOutcome uint8

const (
	FormEvaluationFromRequestOutcomeInvalid FormEvaluationFromRequestOutcome = iota
	// RequestEvaluationFormed：评价已形成并入册，回指在评价上。
	RequestEvaluationFormed
	// RequestEvaluationExisting：同一请求已有评价（按回指命中）——同一请求不形成第二份（票面做法 3）。
	RequestEvaluationExisting
	// RequestPriceCardNotConfigured：（租户、范围、方向、目的、时点）下没有价卡。缺的是价卡。
	RequestPriceCardNotConfigured
	// RequestPriceCardApplicabilityConflict：多于一版价卡同时适用，候选随结果交人裁；不挑。
	RequestPriceCardApplicabilityConflict
	// RequestPricingInputUnavailable：造不出计价输入快照——缺哪几只读口随结果点名（裁决 4）。
	RequestPricingInputUnavailable
	// RequestEvaluationNotAccepted：命令不成形。
	RequestEvaluationNotAccepted
	// RequestEvaluationUndecided：依赖故障，形成与否未知，停在哪一口见 Reason。
	RequestEvaluationUndecided
)

func (outcome FormEvaluationFromRequestOutcome) String() string {
	switch outcome {
	case RequestEvaluationFormed:
		return "FORMED"
	case RequestEvaluationExisting:
		return "EXISTING"
	case RequestPriceCardNotConfigured:
		return "PRICE_CARD_NOT_CONFIGURED"
	case RequestPriceCardApplicabilityConflict:
		return "PRICE_CARD_APPLICABILITY_CONFLICT"
	case RequestPricingInputUnavailable:
		return "PRICING_INPUT_UNAVAILABLE"
	case RequestEvaluationNotAccepted:
		return "NOT_ACCEPTED"
	case RequestEvaluationUndecided:
		return "UNDECIDED"
	default:
		return ""
	}
}

// FormEvaluationFromRequestUndecidedReason 指名未决停在哪一口。
type FormEvaluationFromRequestUndecidedReason uint8

const (
	FormEvaluationFromRequestUndecidedReasonNone FormEvaluationFromRequestUndecidedReason = iota
	RequestEvaluationRegistryUnavailable
	RequestPriceCardResolutionUnavailable
	RequestPricingInputResolutionUnavailable
	RequestEvaluationIdentityUnavailable
	RequestEvaluationFormationUndecided
	RequestServiceProductUnavailable
	RequestSupplierCostCardsUnavailable
)

func (reason FormEvaluationFromRequestUndecidedReason) String() string {
	switch reason {
	case RequestEvaluationRegistryUnavailable:
		return "EVALUATION_REGISTRY_UNAVAILABLE"
	case RequestPriceCardResolutionUnavailable:
		return "PRICE_CARD_RESOLUTION_UNAVAILABLE"
	case RequestPricingInputResolutionUnavailable:
		return "PRICING_INPUT_RESOLUTION_UNAVAILABLE"
	case RequestEvaluationIdentityUnavailable:
		return "EVALUATION_IDENTITY_UNAVAILABLE"
	case RequestEvaluationFormationUndecided:
		return "EVALUATION_FORMATION_UNDECIDED"
	case RequestServiceProductUnavailable:
		return "SERVICE_PRODUCT_UNAVAILABLE"
	case RequestSupplierCostCardsUnavailable:
		return "SUPPLIER_COST_CARDS_UNAVAILABLE"
	default:
		return ""
	}
}

// FormEvaluationFromRequestCommand 是一份 SA 评价请求在本上下文词汇里的转述：全部来自 SA 的请求读口，由消费侧
// 适配器按信封所指那一份取回并译成这里的类型。BUY 与 SELL 两种请求共用这一形（ADR-0190 决定四「复用由请求形成
// 评价的编排」）：方向与目的成对交进来（SA 的 BUY_SUPPLIER_COST 译成 BUY + SUPPLIER_COST，SELL 请求译成 SELL +
// CUSTOMER_CHARGE）；计价基准时点既定在用价卡的选版，也进快照的 businessAt——BUY 取发生项的业务时间，SELL 取
// 包裹计费时点给的那一刻。证据层级由装配方声明、不给默认：它是来源数据的属性，编排不知道来源是什么。
//
// 金额、换算一格都没有（ADR-0107）。Settlement 不是金额：它是 SELL 请求上快照的结算币种，评价必须按它输出
// （ADR-0013），所以照原样交给输入读口进快照；BUY 请求不带，零值。
type FormEvaluationFromRequestCommand struct {
	Tenant     domain.TenantID
	Request    domain.EvaluationRequestReference
	Scope      domain.PricingScopeID
	Direction  domain.PricingDirection
	Purpose    domain.PricingPurpose
	BasisAt    time.Time
	Sources    ports.EligibleSourceReferences
	Settlement domain.Currency
	Evidence   domain.EvidenceKind
	// AgreedCards 是 BUY 请求上钉的供应商协议约定的采购价卡（「方案」或「方案@版本」），结算发起时按协议取来。空即请求没钉，
	// 照范围选。
	AgreedCards []string
	// Scopes 是有序的销售价格来源（ADR-0380 决定三）。空或只有一项时不看它，请求只按 Scope 走，结果与今天
	// 逐字节相同。多于一项时只对 SELL·客户费用按这个顺序问；Scope 必须是第一项。
	Scopes []domain.PricingScopeID
}

// FormEvaluationFromRequestResult 是入口的答复。字段导出、不设访问器，形状随 ReplayPricingEvaluationResult：
// 消费侧要把它落成消费两格，测试要能造出任一格。
type FormEvaluationFromRequestResult struct {
	Outcome FormEvaluationFromRequestOutcome
	// Reason 只在 RequestEvaluationUndecided 时非零。
	Reason FormEvaluationFromRequestUndecidedReason
	// Evaluation 在已形成 / 已存在两格有值：刚入册那一份，或按回指读回的先到者。
	Evaluation    domain.PricingEvaluation
	HasEvaluation bool
	// HandoffReference 非空说明评价已入册但意图还没交出去（照 EvaluatePricingResult 那一格转述）。
	HandoffReference string
	// Candidates 只在适用冲突时有值：同时适用的每一版价卡的引用。
	Candidates []domain.VersionReference
	// ServiceProduct 是选卡用的服务产品（ADR-0382 决定三），在未配置与适用冲突两格上交回：消费侧说「哪个产品没有卡」「哪个
	// 产品上撞了几张」要用它。零值即没按产品选。
	ServiceProduct domain.ServiceProductReference
	// AmongCards 是 BUY 请求按供应商协议收窄后的候选卡，在未配置与适用冲突两格上交回：消费侧说「协议约定的卡里没有在用的」
	// 「协议约定的卡里撞了几张」要用它。空即没收窄。
	AmongCards []string
	// Missing 只在输入不可得时有值：缺的读口或事实，一条一件，文字给人读。
	Missing []string
	// ScopeTrail 是这次问到过的每一个销售价格来源各自的那一格，按询问顺序。只带一个范围时为空：
	// 那一格就是 Outcome 自己。排在停住的来源之后的没有问到，不在这里。
	ScopeTrail []SellPriceSourceStep
}

// SellPriceSourceStep 是有序范围列表里问到的一格（ADR-0380 决定三）。Kind 是这一格的结论：
// 没有在用卡、基础运费表没有这一格、或停住的那一格（适用冲突、输入不可得、附加费表缺档、已形成等）。
type SellPriceSourceStep struct {
	Scope domain.PricingScopeID
	Kind  string
}

const (
	SellPriceSourceNoCard           = "NO_CARD"
	SellPriceSourceBaseRateMissing  = "BASE_RATE_NOT_IN_TABLE"
	SellPriceSourceConflict         = "APPLICABILITY_CONFLICT"
	SellPriceSourceInputUnavailable = "INPUT_UNAVAILABLE"
	SellPriceSourceUndecided        = "UNDECIDED"
	SellPriceSourceStopped          = "STOPPED"
	SellPriceSourceSelected         = "SELECTED"
)

// FormEvaluationFromRequestDeps 是入口的依赖。除 Inputs 外都必备：回指读口守「同一请求一份评价」、解析读口是第 ① 步、
// 铸造口签评价标识、既有评价编排是第 ③ 步；ServiceProducts 是 SELL 请求选卡前读委托申报产品的那一口（ADR-0382 决定三）。
// 它必备而不是可缺：漏装了，申报了产品的委托会静默落到不声明产品的卡上，算出的价看不出错。Inputs 可缺席，是给还没装
// 消费侧解析器的调用方：缺席时入口答「输入不可得」并点名三只读口。生产装配装的是 adapters/transportfulfillment 的解析器
// （ADR-0171）。
type FormEvaluationFromRequestDeps struct {
	Evaluations     ports.EvaluationByRequestView
	PriceCards      ports.PriceCardInForceResolver
	Identity        ports.EvaluationIdentityFactory
	Evaluate        *EvaluatePricingHandler
	Inputs          ports.PricingInputResolver
	ServiceProducts ports.AcceptedServiceProductView
	// ShipmentMembers 只在有序列表上、包裹级请求撞上逐委托卡时用来探整票。可缺：缺了就不跳过这一格。
	// 生产装配在包裹销售评价消费侧接上；漏接会把基础运费表缺格的逐委托卡停成聚合方式不符。
	ShipmentMembers ports.ShipmentMemberView
	// SupplierCards 与 AmongPriceCards 只在 BUY 消费侧接上，一起接：前者在协议约定了几张卡时答这一段指向哪一张，后者只在
	// 那几张里选。可缺：缺了 BUY 照范围内全部在用卡选，一份协议约定几张卡或同范围另有别家的卡时答适用冲突。
	SupplierCards   ports.SupplierCostCardView
	AmongPriceCards ports.PriceCardInForceAmongResolver
}

// FormEvaluationFromRequestHandler 是「按评价请求形成评价」的编排。计算一步都不在这里；它只做解析、造快照、
// 铸标识、带回指、转交，与把既有编排的答案折成本入口的格。
type FormEvaluationFromRequestHandler struct {
	deps FormEvaluationFromRequestDeps
}

// NewFormEvaluationFromRequestHandler 构造期拒 nil：漏装一口在这里就报出来，而不是等第一封信封到达时在解引用处
// panic。Evaluate 收具体类型而不收接口，是让「交既有 EvaluatePricingHandler、不绕它」在结构上成立。
func NewFormEvaluationFromRequestHandler(deps FormEvaluationFromRequestDeps) (*FormEvaluationFromRequestHandler, error) {
	for _, dependency := range []struct {
		name    string
		missing bool
	}{
		{"evaluation by request view", deps.Evaluations == nil},
		{"price card in-force resolver", deps.PriceCards == nil},
		{"evaluation identity factory", deps.Identity == nil},
		{"evaluate pricing handler", deps.Evaluate == nil},
		{"accepted service product view", deps.ServiceProducts == nil},
	} {
		if dependency.missing {
			return nil, fmt.Errorf("%w: %s", ErrNilDependency, dependency.name)
		}
	}
	return &FormEvaluationFromRequestHandler{deps: deps}, nil
}

// UseShipmentMembers 接上按包裹读所属委托及当前有效成员的口。形成入口在包裹销售消费侧才需要它，BUY 那一路不接。
func (handler *FormEvaluationFromRequestHandler) UseShipmentMembers(view ports.ShipmentMemberView) {
	handler.deps.ShipmentMembers = view
}

// UseSupplierCostCards 接上 BUY 选卡的依据与收窄选卡口。两口一起接，缺一口等于没接。
func (handler *FormEvaluationFromRequestHandler) UseSupplierCostCards(
	cards ports.SupplierCostCardView,
	among ports.PriceCardInForceAmongResolver,
) {
	handler.deps.SupplierCards = cards
	handler.deps.AmongPriceCards = among
}

// missingInputReadPorts 是调用方没装 Inputs 时的点名。生产装配已经装上消费侧解析器；这一格留给测试和仍缺席的调用方。
var missingInputReadPorts = []string{
	"transport-fulfillment: no read-only view of the charge occurrence's member carried objects (evaluation subject)",
	"node-operations / parcel-shipment: no read port for measured or declared actual weight and dimensions (pricing weight)",
	"parcel-shipment: no read port for the origin / destination postal route (zone)",
}

// Handle 把一份评价请求推进到本入口的答案：受理 → 按回指找先到者（有则 `已存在`）→ SELL 请求读委托申报的服务产品 →
// ① 解析在用价卡（未配置 / 适用冲突各自成格）→ ② 造快照（没有读口或读口答不可得都是 `输入不可得`），记上选卡用的产品
// → 铸标识 → ③ 造评价请求、带回指、交 EvaluatePricingHandler。铸标识放在造快照之后：停在前几格的请求不该消耗一个谁都
// 不会引用的标识。
//
// 依赖故障不上抛而答 `未决` 并指名停在哪一口：消费者据此重投，与 EvaluatePricingHandler 对依赖故障的处置同形；
// 只有结构上到不了的答案才是 error。
func (handler *FormEvaluationFromRequestHandler) Handle(
	ctx context.Context,
	command FormEvaluationFromRequestCommand,
) (FormEvaluationFromRequestResult, error) {
	if !command.accepted() {
		return FormEvaluationFromRequestResult{Outcome: RequestEvaluationNotAccepted}, nil
	}

	existing, found, err := handler.deps.Evaluations.FindByRequestReference(ctx, command.Tenant, command.Request)
	if err != nil {
		return undecidedFormation(RequestEvaluationRegistryUnavailable), nil
	}
	if found {
		return FormEvaluationFromRequestResult{Outcome: RequestEvaluationExisting, Evaluation: existing, HasEvaluation: true}, nil
	}

	product, err := handler.declaredServiceProduct(ctx, command)
	if err != nil {
		return undecidedFormation(RequestServiceProductUnavailable), nil
	}
	if command.walksSellPriceSources() {
		return handler.formAcrossSellPriceSources(ctx, command, product)
	}
	return handler.formOneScope(ctx, command, product, nil)
}

// formOneScope 是原来的单范围形成：解析这一格的在用卡、造快照、铸标识、交既有评价编排。notes 只在有序列表问过
// 不止一格时有内容，写进解释、不进摘要。
func (handler *FormEvaluationFromRequestHandler) formOneScope(
	ctx context.Context,
	command FormEvaluationFromRequestCommand,
	product domain.ServiceProductReference,
	notes []string,
) (FormEvaluationFromRequestResult, error) {
	among, err := handler.supplierCardsAmong(ctx, command)
	if err != nil {
		return undecidedFormation(RequestSupplierCostCardsUnavailable), nil
	}
	var resolution ports.PriceCardInForceResolution
	if len(among) > 0 {
		resolution, err = handler.deps.AmongPriceCards.ResolveInForceAmong(ctx, command.Tenant, command.Scope, command.Direction, command.Purpose,
			command.BasisAt, product, among)
	} else {
		resolution, err = handler.deps.PriceCards.ResolveInForce(ctx, command.Tenant, command.Scope, command.Direction, command.Purpose,
			command.BasisAt, product)
	}
	if err != nil {
		return undecidedFormation(RequestPriceCardResolutionUnavailable), nil
	}
	switch resolution.Outcome {
	case ports.PriceCardVersionInForce:
	case ports.PriceCardNotConfigured:
		return FormEvaluationFromRequestResult{Outcome: RequestPriceCardNotConfigured, ServiceProduct: product, AmongCards: among}, nil
	case ports.PriceCardApplicabilityConflict:
		return FormEvaluationFromRequestResult{
			Outcome:        RequestPriceCardApplicabilityConflict,
			Candidates:     append([]domain.VersionReference(nil), resolution.Candidates...),
			ServiceProduct: product,
			AmongCards:     among,
		}, nil
	default:
		return FormEvaluationFromRequestResult{}, fmt.Errorf("%w: price card in-force outcome %d", ErrUnexpectedInForceOutcome, resolution.Outcome)
	}

	input, result, stopped := handler.resolveInput(ctx, command, resolution.Plan.Aggregation())
	if stopped {
		return result, nil
	}
	if product.Declared() {
		// 读口交来的产品已立得住、输入读口交来的快照已立得住，记不上就是结构上到不了的那一格——不折成「命令不成形」，那会让
		// 消费侧把它说成请求译错了。
		if input, err = input.WithServiceProduct(product); err != nil {
			return FormEvaluationFromRequestResult{}, fmt.Errorf("record service product %s on the pricing input: %w", product, err)
		}
	}

	id, err := handler.deps.Identity.MintEvaluationID(ctx)
	if err != nil {
		return undecidedFormation(RequestEvaluationIdentityUnavailable), nil
	}
	request, err := domain.NewEvaluationRequest(id, resolution.Plan, input, command.Evidence)
	if err != nil {
		return FormEvaluationFromRequestResult{Outcome: RequestEvaluationNotAccepted}, nil
	}
	request, err = request.WithRequestReference(command.Request)
	if err != nil {
		return FormEvaluationFromRequestResult{Outcome: RequestEvaluationNotAccepted}, nil
	}
	request = request.WithSellPriceSourceNotes(notes...)

	formed, err := handler.deps.Evaluate.Handle(ctx, EvaluatePricingCommand{Request: request})
	if err != nil {
		return FormEvaluationFromRequestResult{}, err
	}
	switch formed.Outcome() {
	case EvaluationRecorded:
		evaluation, _ := formed.Evaluation()
		return FormEvaluationFromRequestResult{
			Outcome:          RequestEvaluationFormed,
			Evaluation:       evaluation,
			HasEvaluation:    true,
			HandoffReference: formed.HandoffReference(),
		}, nil
	case EvaluationUndecided:
		// 含「同租户同回指第二份撞迁移 0010 的唯一索引、按新标识读不回先到者」那一格：编排答未决，重投时
		// 按回指命中 `已存在`。
		return undecidedFormation(RequestEvaluationFormationUndecided), nil
	default:
		return FormEvaluationFromRequestResult{}, fmt.Errorf("%w: %s", ErrUnexpectedFormationOutcome, formed.Outcome())
	}
}

// supplierCardsAmong 答一份 BUY 请求只在哪几张卡里选：请求上钉的供应商协议约定的那几张；约定了不止一张时，再按这一段的
// 事实收到其中一张——末端段认面单交易译出的价卡，干线段认路由上这一段那几腿挂的成本卡（依据怎么取见 SupplierCostCardView
// 的实现）。范围内同时在用的别家供应商的卡、这家没约定的卡，都不该进这份请求的候选：发生项已经钉了是哪份协议。
// 答空即不收窄：不是 BUY、没接两口、或请求上没钉卡。
func (handler *FormEvaluationFromRequestHandler) supplierCardsAmong(
	ctx context.Context,
	command FormEvaluationFromRequestCommand,
) ([]string, error) {
	if command.Direction != domain.PricingDirectionBuy || len(command.AgreedCards) == 0 ||
		handler.deps.SupplierCards == nil || handler.deps.AmongPriceCards == nil {
		return nil, nil
	}
	cards, err := handler.deps.SupplierCards.LoadSupplierCostCards(ctx, command.Tenant, command.Sources, command.AgreedCards)
	if err != nil {
		return nil, err
	}
	return cards.Among(), nil
}

// declaredServiceProduct 取 SELL·客户费用请求选卡用的服务产品：覆盖被评价包裹的已接受委托申报的那一个（ADR-0382 决定三）。
// 取委托的申报，不取商业解析——快照不带商业依据（ADR-0260 决定一）。BUY 请求按供应商协议的商业范围选卡，卡也声明不了产品，
// 答零值、一口都不问。结算的评价请求不带产品，产品只从小包托运这一口来。
func (handler *FormEvaluationFromRequestHandler) declaredServiceProduct(
	ctx context.Context,
	command FormEvaluationFromRequestCommand,
) (domain.ServiceProductReference, error) {
	if command.Direction != domain.PricingDirectionSell {
		return domain.ServiceProductReference{}, nil
	}
	parcel := command.Sources.Parcel
	if command.Sources.ShipmentReferenced() {
		parcel = command.Sources.Members[0]
	}
	if parcel == "" {
		return domain.ServiceProductReference{}, nil
	}
	return handler.deps.ServiceProducts.LoadAcceptedServiceProduct(ctx, command.Tenant, parcel)
}

// resolveInput 是第 ② 步。没接读口与读口答不可得落同一格，缺项来路不同：前者由本入口点名三只读口，后者照读口
// 的话转述、不替它补。stopped 为真时 result 就是入口的答案。
func (handler *FormEvaluationFromRequestHandler) resolveInput(
	ctx context.Context,
	command FormEvaluationFromRequestCommand,
	aggregation domain.AggregationMode,
) (domain.PricingInputSnapshot, FormEvaluationFromRequestResult, bool) {
	if handler.deps.Inputs == nil {
		return domain.PricingInputSnapshot{}, FormEvaluationFromRequestResult{
			Outcome: RequestPricingInputUnavailable,
			Missing: append([]string(nil), missingInputReadPorts...),
		}, true
	}
	resolved, err := handler.deps.Inputs.ResolvePricingInput(ctx, ports.PricingInputQuery{
		Tenant:      command.Tenant,
		Scope:       command.Scope,
		Purpose:     command.Purpose,
		BasisAt:     command.BasisAt,
		Sources:     command.Sources,
		Settlement:  command.Settlement,
		Aggregation: aggregation,
	})
	if err != nil {
		return domain.PricingInputSnapshot{}, undecidedFormation(RequestPricingInputResolutionUnavailable), true
	}
	switch resolved.Outcome {
	case ports.PricingInputResolved:
		return resolved.Input, FormEvaluationFromRequestResult{}, false
	case ports.PricingInputUnavailable:
		return domain.PricingInputSnapshot{}, FormEvaluationFromRequestResult{
			Outcome: RequestPricingInputUnavailable,
			Missing: append([]string(nil), resolved.Missing...),
		}, true
	default:
		// 封闭集之外照未决处置——读口装错了，形成与否未知，不静默当成可得。
		return domain.PricingInputSnapshot{}, undecidedFormation(RequestPricingInputResolutionUnavailable), true
	}
}

// accepted 是受理门：每一格都要在，方向与目的要配对——配错的一对不该被译成「未配置」（那会让人去登记一张本就
// 不该存在的卡），配对表由领域一处持有。来源引用里只查能拿去键事实的那一件：发生项（身份 + 版本）或包裹，二者
// 有一即可（ADR-0190 决定四）——BUY 请求经发生项找到成员，SELL 请求直接点名包裹，各带各的那一件。两者都没有的
// 请求，步 ② 无从键任何事实。费用项目与供应商协议是 SA 那一侧的钥匙，本入口不读它们的内容，缺了由输入读口按
// 自己的需要点名。
func (command FormEvaluationFromRequestCommand) accepted() bool {
	if command.Tenant.String() == "" || command.Request.String() == "" || command.Scope.String() == "" ||
		command.BasisAt.IsZero() {
		return false
	}
	if len(command.Scopes) > 0 {
		if command.Scopes[0] != command.Scope {
			return false
		}
		seen := make(map[domain.PricingScopeID]struct{}, len(command.Scopes))
		for _, scope := range command.Scopes {
			if scope.String() == "" {
				return false
			}
			if _, repeated := seen[scope]; repeated {
				return false
			}
			seen[scope] = struct{}{}
		}
		if len(command.Scopes) > 1 && !command.sellCustomerCharge() {
			return false
		}
	}
	if !command.Sources.OccurrenceReferenced() && !command.Sources.ParcelReferenced() && !command.Sources.ShipmentReferenced() {
		return false
	}
	if !command.Purpose.PairsWithDirection(command.Direction) {
		return false
	}
	return command.Evidence.Declared()
}

func undecidedFormation(reason FormEvaluationFromRequestUndecidedReason) FormEvaluationFromRequestResult {
	return FormEvaluationFromRequestResult{Outcome: RequestEvaluationUndecided, Reason: reason}
}
