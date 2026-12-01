package domain

import (
	"errors"
	"fmt"
	"time"
)

var (
	ErrInvalidRoutePlan          = errors.New("network routing: invalid initial route plan")
	ErrInvalidNoCurrentRoute     = errors.New("network routing: invalid no-current-route judgment")
	ErrCandidateSpaceUndecided   = errors.New("network routing: candidate space still carries undecided candidates")
	ErrSelectedCandidateNotFound = errors.New("network routing: selected candidate is not a qualified member of the evaluated space")
	ErrUnknownPlannedLegKind     = errors.New("network routing: unknown planned leg kind")
)

// RoutePlanVersionID 是一个包裹级路由计划版本的标识。计划按包裹独立版本化，改路形成
// 新版本而不覆盖本版。
type RoutePlanVersionID struct{ requiredValue }

func NewRoutePlanVersionID(value string) (RoutePlanVersionID, error) {
	required, err := newRequiredValue("route plan version ID", value)
	return RoutePlanVersionID{required}, err
}

// PlanNodeReference 指名一个计划节点（网络节点的引用）。真实节点属实例半边
// （PAR-NET-02..06），机制只要求节点被指名。
type PlanNodeReference struct{ requiredValue }

func NewPlanNodeReference(value string) (PlanNodeReference, error) {
	required, err := newRequiredValue("plan node reference", value)
	return PlanNodeReference{required}, err
}

// ResponsiblePartyReference 指名一段计划履约段的已知责任方。
type ResponsiblePartyReference struct{ requiredValue }

func NewResponsiblePartyReference(value string) (ResponsiblePartyReference, error) {
	required, err := newRequiredValue("responsible party reference", value)
	return ResponsiblePartyReference{required}, err
}

// RouteStrategyReference 指名本次排序采用的路由策略版本。策略取值（权重、阈值、优先级）
// 属实例半边（PAR-NET-14）；「应用层不得自行发明固定权重」靠它可追溯。
type RouteStrategyReference struct{ requiredValue }

func NewRouteStrategyReference(value string) (RouteStrategyReference, error) {
	required, err := newRequiredValue("route strategy reference", value)
	return RouteStrategyReference{required}, err
}

// Valid 供应用层核对证据答复的完整性：没有策略引用的判断复算不了，与修订标识同一条
// 「答复缺件响亮上抛」的纪律。
func (reference RouteStrategyReference) Valid() bool {
	return reference.valid()
}

// WindowBasisReference 指名一个计划时间窗口的形成依据（服务日历、节点处理时间与衔接
// 缓冲的版本引用）。窗口不带依据就复算不了——计划内容清单点名要它。
type WindowBasisReference struct{ requiredValue }

func NewWindowBasisReference(value string) (WindowBasisReference, error) {
	required, err := newRequiredValue("window basis reference", value)
	return WindowBasisReference{required}, err
}

// PlannedTimeWindow 是计划节点或计划履约段的预计范围：最早/最迟边界加形成依据。它不是
// 尚未分配班次的精确时刻（CONTEXT 语言），所以是区间不是时点——一个 earliest==latest
// 的窗口合法但少见，倒挂的窗口不是一个范围。
type PlannedTimeWindow struct {
	earliest time.Time
	latest   time.Time
	basis    WindowBasisReference
}

func NewPlannedTimeWindow(earliest, latest time.Time, basis WindowBasisReference) (PlannedTimeWindow, error) {
	if earliest.IsZero() || latest.IsZero() || latest.Before(earliest) || !basis.valid() {
		return PlannedTimeWindow{}, ErrInvalidRoutePlan
	}
	return PlannedTimeWindow{earliest: earliest.UTC(), latest: latest.UTC(), basis: basis}, nil
}

func (window PlannedTimeWindow) Earliest() time.Time {
	return window.earliest
}

func (window PlannedTimeWindow) Latest() time.Time {
	return window.latest
}

func (window PlannedTimeWindow) Basis() WindowBasisReference {
	return window.basis
}

func (window PlannedTimeWindow) valid() bool {
	return !window.earliest.IsZero() && !window.latest.IsZero() &&
		!window.latest.Before(window.earliest) && window.basis.valid()
}

// PlannedLegKind 是计划履约段的种类（ADR-0217）。段链里先是若干节点间段，之后至多一段交付段。
//
// 种类是本上下文对计划内容的描述，不是运输履约的段服务动作：对象在执行哪一段、那一段是不是末端派送，仍由
// 控制事实登记方声明（ADR-0114 决定一），不由消费方拿种类去推。零值是节点间段——种类出现之前落库的计划只有
// 这一种段，读回时不必回填。
type PlannedLegKind uint8

const (
	// BetweenNodesLeg 起讫都是计划节点，按网络连接成段。
	BetweenNodesLeg PlannedLegKind = iota
	// DeliveryLeg 起于交付节点、止于交付范围，按交付节点服务日历上登记的派送时长成段。
	DeliveryLeg
)

func (kind PlannedLegKind) String() string {
	switch kind {
	case BetweenNodesLeg:
		return "BETWEEN_NODES"
	case DeliveryLeg:
		return "DELIVERY"
	default:
		return ""
	}
}

// PlannedLegKindFrom 逐格译回族内种类。空词也拒：种类缺席是旧行的读法，由调用方按「缺席即节点间段」
// 显式处理，不由一个空串兜成族内的一格。
func PlannedLegKindFrom(raw string) (PlannedLegKind, error) {
	switch raw {
	case "BETWEEN_NODES":
		return BetweenNodesLeg, nil
	case "DELIVERY":
		return DeliveryLeg, nil
	default:
		return BetweenNodesLeg, fmt.Errorf("%w: %q", ErrUnknownPlannedLegKind, raw)
	}
}

// PlannedLeg 是两个计划边界之间的逻辑移动段。外部不透明段（CONTEXT：外包合作方内部
// 网络不可可靠观察）与普通段同一形状——from 是已知交接点、to 是预期返回控制点，区别只在
// 「不虚构内部节点」这个事实由 opaque 标记声明。交付段的终点是交付范围（ADR-0217）：它
// 不是网络节点，所以不放进 to，另由 scope 持有，节点间段的 scope 恒缺席。
type PlannedLeg struct {
	kind        PlannedLegKind
	from        PlanNodeReference
	to          PlanNodeReference
	scope       ServiceAreaVersionReference
	responsible ResponsiblePartyReference
	window      PlannedTimeWindow
	opaque      bool
}

type PlannedLegSpec struct {
	From        PlanNodeReference
	To          PlanNodeReference
	Responsible ResponsiblePartyReference
	Window      PlannedTimeWindow
	Opaque      bool
}

// NewPlannedLeg 立一段节点间段。
func NewPlannedLeg(spec PlannedLegSpec) (PlannedLeg, error) {
	leg := PlannedLeg{
		kind:        BetweenNodesLeg,
		from:        spec.From,
		to:          spec.To,
		responsible: spec.Responsible,
		window:      spec.Window,
		opaque:      spec.Opaque,
	}
	if !leg.valid() {
		return PlannedLeg{}, ErrInvalidRoutePlan
	}
	return leg, nil
}

// DeliveryLegSpec 是交付段的构造输入（ADR-0217）。From 是交付节点；Scope 是解析收件地理所用的
// 服务区域版本，即交付范围；窗口起于离开交付节点的时刻、止于加上派送时长的时刻。
type DeliveryLegSpec struct {
	From        PlanNodeReference
	Scope       ServiceAreaVersionReference
	Responsible ResponsiblePartyReference
	Window      PlannedTimeWindow
}

// NewDeliveryLeg 立一段交付段。交付段没有不透明一格：末端外包而内部不可观察时，它要的是已知交接点
// 与返回控制边界，那是另一种形状，今天没有来源说它（ADR-0217 越权风险点）。
func NewDeliveryLeg(spec DeliveryLegSpec) (PlannedLeg, error) {
	leg := PlannedLeg{
		kind:        DeliveryLeg,
		from:        spec.From,
		scope:       spec.Scope,
		responsible: spec.Responsible,
		window:      spec.Window,
	}
	if !leg.valid() {
		return PlannedLeg{}, ErrInvalidRoutePlan
	}
	return leg, nil
}

func (leg PlannedLeg) Kind() PlannedLegKind {
	return leg.kind
}

func (leg PlannedLeg) From() PlanNodeReference {
	return leg.from
}

// To 是节点间段的终点节点。交付段没有终点节点，交回零值；它的终点见 DeliveryScope。
func (leg PlannedLeg) To() PlanNodeReference {
	return leg.to
}

// DeliveryScope 交回交付段的交付范围；节点间段第二个返回值为假。
func (leg PlannedLeg) DeliveryScope() (ServiceAreaVersionReference, bool) {
	if leg.kind != DeliveryLeg {
		return ServiceAreaVersionReference{}, false
	}
	return leg.scope, true
}

func (leg PlannedLeg) Responsible() ResponsiblePartyReference {
	return leg.responsible
}

func (leg PlannedLeg) Window() PlannedTimeWindow {
	return leg.window
}

// Opaque 报告本段是否为外部不透明履约段——true 说的是「合作方内部不可可靠观察，本段
// 只表达已知交接点与返回控制边界」，不是段的质量差。
func (leg PlannedLeg) Opaque() bool {
	return leg.opaque
}

func (leg PlannedLeg) valid() bool {
	if !leg.from.valid() || !leg.responsible.valid() || !leg.window.valid() {
		return false
	}
	switch leg.kind {
	case BetweenNodesLeg:
		return leg.to.valid() && leg.from != leg.to && !leg.scope.valid()
	case DeliveryLeg:
		return leg.scope.valid() && !leg.to.valid() && !leg.opaque
	default:
		return false
	}
}

// InitialRoutePlanSpec 是形成一个包裹级初始路由计划所需的全部输入。
type InitialRoutePlanSpec struct {
	Key           InitialRouteJudgmentKey
	Version       RoutePlanVersionID
	Selected      CandidateID
	Candidates    []RouteCandidate
	Legs          []PlannedLeg
	Strategy      RouteStrategyReference
	ViewRevision  NetworkViewRevision
	JudgedAt      time.Time
	EffectiveFrom time.Time
	// CostCitations 是选中候选逐段的成本出处（票 routing-first-cut/10）：缺它不坏计划的
	// 结构，坏的是「这段为什么这么贵」的复算链——留痕与判断一并落，审计才能回原币与汇率上争。
	CostCitations []PlannedLegCostCitation
	// CustomsCitations 是本次判断全部候选的关务出处（票 routing-first-cut/12，ADR-0148
	// 决定一）：逐候选一条，出处随计划一并留痕——被选中的那条为什么过得去关务、被淘汰
	// 的那几条卡在哪一版目录上，复核者按判断标识与目录版本引用重算得回。
	CustomsCitations []CustomsApplicabilityCitation
}

// InitialRoutePlan 是针对一个明确包裹和服务目的、带版本和生效边界的未来路径意图
// （CONTEXT 语言）。它不是客户承诺、班次、装载或实际履约——那些对象这里根本造不出来。
type InitialRoutePlan struct {
	key           InitialRouteJudgmentKey
	version       RoutePlanVersionID
	selected      CandidateID
	candidates    []RouteCandidate
	legs          []PlannedLeg
	strategy      RouteStrategyReference
	viewRevision  NetworkViewRevision
	judgedAt      time.Time
	effectiveFrom time.Time
	costCitations []PlannedLegCostCitation
	customsCites  []CustomsApplicabilityCitation
}

// FormInitialRoutePlan 立三类不变量：
//
//   - 判断身份、版本、策略与修订标识必备——审计清单点名它们，缺一项计划就复算不了；
//   - 被选候选必须是已评估空间里的合格成员（`AT-NR-001`「只形成一个当前有效计划并
//     保留所有候选依据」——选了一个不在册或已被淘汰的候选，依据链当场断裂）；
//   - 段链必须连续且至少一段节点间段：计划节点序列由节点间段推导，断链的「路径」不是一条路径。
//     交付段至多一段、只能在末尾、起于末个计划节点（ADR-0217）——交付之后没有下一段可接，
//     而起点对不上交付节点的交付段说的是另一条路。
func FormInitialRoutePlan(spec InitialRoutePlanSpec) (InitialRoutePlan, error) {
	if !spec.Key.MinimumIdentityEstablished() ||
		!spec.Version.valid() ||
		!spec.Strategy.valid() ||
		!spec.ViewRevision.valid() ||
		spec.JudgedAt.IsZero() ||
		spec.EffectiveFrom.IsZero() {
		return InitialRoutePlan{}, ErrInvalidRoutePlan
	}

	if len(spec.Candidates) == 0 {
		return InitialRoutePlan{}, ErrInvalidRoutePlan
	}
	selectedQualified := false
	seen := make(map[CandidateID]struct{}, len(spec.Candidates))
	for _, candidate := range spec.Candidates {
		if !candidate.id.valid() || !candidate.outcome.valid() {
			return InitialRoutePlan{}, ErrInvalidRoutePlan
		}
		if _, duplicated := seen[candidate.id]; duplicated {
			return InitialRoutePlan{}, ErrDuplicateRouteCandidate
		}
		seen[candidate.id] = struct{}{}
		if candidate.id == spec.Selected && candidate.outcome == CandidateQualified {
			selectedQualified = true
		}
	}
	if !spec.Selected.valid() || !selectedQualified {
		return InitialRoutePlan{}, ErrSelectedCandidateNotFound
	}

	// 段链至少一段；首段可以就是交付段——单节点线路的计划只有「从派送站交到交付范围」这一段，
	// 它的唯一计划节点是那个派送站。交付段只许在末尾，所以首段是交付段时它也是全部。
	if len(spec.Legs) == 0 {
		return InitialRoutePlan{}, ErrInvalidRoutePlan
	}
	for index, leg := range spec.Legs {
		if !leg.valid() {
			return InitialRoutePlan{}, ErrInvalidRoutePlan
		}
		if leg.kind == DeliveryLeg && index != len(spec.Legs)-1 {
			return InitialRoutePlan{}, ErrInvalidRoutePlan
		}
		if index > 0 && spec.Legs[index-1].to != leg.from {
			return InitialRoutePlan{}, ErrInvalidRoutePlan
		}
	}

	// 逐段成本出处（票 routing-first-cut/10）：序位必须落在段链上、互不重复、每格自洽。
	seenOrdinals := make(map[int]struct{}, len(spec.CostCitations))
	for _, citation := range spec.CostCitations {
		if !citation.valid() {
			return InitialRoutePlan{}, ErrInvalidRoutePlan
		}
		if citation.ordinal < 1 || citation.ordinal > len(spec.Legs) {
			return InitialRoutePlan{}, ErrInvalidRoutePlan
		}
		if _, duplicated := seenOrdinals[citation.ordinal]; duplicated {
			return InitialRoutePlan{}, ErrInvalidRoutePlan
		}
		seenOrdinals[citation.ordinal] = struct{}{}
	}

	// 关务出处（票 routing-first-cut/12）：候选必须落在本次已评估空间内、互不重复。出处
	// 缺席不坏计划（来源未接时如实没有），带一条指向空间外的候选就等于替一次没被评估的
	// 东西留痕。
	seenCustoms := make(map[CandidateID]struct{}, len(spec.CustomsCitations))
	for _, citation := range spec.CustomsCitations {
		if _, ok := seen[citation.Candidate()]; !ok {
			return InitialRoutePlan{}, ErrInvalidRoutePlan
		}
		if _, duplicated := seenCustoms[citation.Candidate()]; duplicated {
			return InitialRoutePlan{}, ErrInvalidRoutePlan
		}
		seenCustoms[citation.Candidate()] = struct{}{}
	}

	return InitialRoutePlan{
		key:           spec.Key,
		version:       spec.Version,
		selected:      spec.Selected,
		candidates:    append([]RouteCandidate(nil), spec.Candidates...),
		legs:          append([]PlannedLeg(nil), spec.Legs...),
		strategy:      spec.Strategy,
		viewRevision:  spec.ViewRevision,
		judgedAt:      spec.JudgedAt.UTC(),
		effectiveFrom: spec.EffectiveFrom.UTC(),
		costCitations: append([]PlannedLegCostCitation(nil), spec.CostCitations...),
		customsCites:  append([]CustomsApplicabilityCitation(nil), spec.CustomsCitations...),
	}, nil
}

func (plan InitialRoutePlan) Key() InitialRouteJudgmentKey {
	return plan.key
}

func (plan InitialRoutePlan) Version() RoutePlanVersionID {
	return plan.version
}

func (plan InitialRoutePlan) SelectedCandidate() CandidateID {
	return plan.selected
}

// Candidates 交回全部被评估候选（含淘汰依据）的拷贝——「保留所有候选依据」是计划内容
// 清单的硬句，复核者要看到没被选中的那些为什么落选。
func (plan InitialRoutePlan) Candidates() []RouteCandidate {
	return append([]RouteCandidate(nil), plan.candidates...)
}

// Legs 交回整条段链（含交付段）。引用的序位按它数（PlannedLegReference）。
func (plan InitialRoutePlan) Legs() []PlannedLeg {
	return append([]PlannedLeg(nil), plan.legs...)
}

// NodeLegs 交回段链里的节点间段。计划节点、已执行前缀与运输准备只认这一部分（ADR-0217）：交付段
// 之后没有可控节点，也没有一条网络连接可备班次。交付段只在末尾，所以这是段链的前缀，序位不变。
func (plan InitialRoutePlan) NodeLegs() []PlannedLeg {
	count := len(plan.legs)
	if count > 0 && plan.legs[count-1].kind == DeliveryLeg {
		count--
	}
	return append([]PlannedLeg(nil), plan.legs[:count]...)
}

// LegAt 按序位取段，序位自首段起计、首段为 1（PlannedLegReference 的同一口径）。越界答「没有」
// 而不 panic：引用指到段链之外是一个业务答案（版本对上、段不存在），窄读口据此答未找到。
func (plan InitialRoutePlan) LegAt(ordinal int) (PlannedLeg, bool) {
	if ordinal < 1 || ordinal > len(plan.legs) {
		return PlannedLeg{}, false
	}
	return plan.legs[ordinal-1], true
}

// CostCitations 交回逐段成本出处留痕的拷贝（票 routing-first-cut/10）。缺口径的一版
// 计划回来是空列表——出处是取数侧合成时才有的内容，不是计划结构的必备件。
func (plan InitialRoutePlan) CostCitations() []PlannedLegCostCitation {
	return append([]PlannedLegCostCitation(nil), plan.costCitations...)
}

// CustomsCitations 交回全部候选的关务出处留痕拷贝（票 routing-first-cut/12）。来源未接
// 的一版计划回来是空列表，与逐段成本出处同一形状约定。
func (plan InitialRoutePlan) CustomsCitations() []CustomsApplicabilityCitation {
	return append([]CustomsApplicabilityCitation(nil), plan.customsCites...)
}

// PlannedLegCostCitation 是选中候选某一段的成本出处（票 routing-first-cut/10，ADR-0148 决定四）：
// 哪一次评价、按哪份方案出的价、内部段还带政策引用，以及全精度比较金额——取整只发生在合成
// 那一步（决定四.3），留痕留取整前的值，争议才回得到原币与汇率上。包裹事实出自客户声明还是物理事实也在这里标明：
// 同一段在不同判断点按不同来源出价，出处不标就看不出这笔价是按声明估的还是按实测算的。
type PlannedLegCostCitation struct {
	ordinal            int
	evaluationID       string
	planReference      string
	policyReference    string
	hasPolicy          bool
	comparisonAmount   string
	comparisonCurrency string
	factsBasis         ParcelFactsBasis
}

// PlannedLegCostCitationSpec 是逐段成本出处的构造输入。Ordinal 与 PlannedLegReference 同一口径：
// 自首段起计、首段为 1。
type PlannedLegCostCitationSpec struct {
	Ordinal            int
	EvaluationID       string
	PlanReference      string
	PolicyReference    string
	HasPolicy          bool
	ComparisonAmount   string
	ComparisonCurrency string
	// FactsBasis 必填，且只能是出了价的几格：没有出价的依据（定不下用哪条实测、一项事实也没有）不会有成本出处。
	FactsBasis ParcelFactsBasis
}

func NewPlannedLegCostCitation(spec PlannedLegCostCitationSpec) (PlannedLegCostCitation, error) {
	if spec.Ordinal < 1 || spec.EvaluationID == "" || spec.PlanReference == "" ||
		spec.ComparisonAmount == "" || spec.ComparisonCurrency == "" || !spec.FactsBasis.PricesACandidate() {
		return PlannedLegCostCitation{}, ErrInvalidRoutePlan
	}
	if spec.HasPolicy && spec.PolicyReference == "" {
		return PlannedLegCostCitation{}, ErrInvalidRoutePlan
	}
	return PlannedLegCostCitation{
		ordinal:            spec.Ordinal,
		evaluationID:       spec.EvaluationID,
		planReference:      spec.PlanReference,
		policyReference:    spec.PolicyReference,
		hasPolicy:          spec.HasPolicy,
		comparisonAmount:   spec.ComparisonAmount,
		comparisonCurrency: spec.ComparisonCurrency,
		factsBasis:         spec.FactsBasis,
	}, nil
}

func (citation PlannedLegCostCitation) Ordinal() int          { return citation.ordinal }
func (citation PlannedLegCostCitation) EvaluationID() string  { return citation.evaluationID }
func (citation PlannedLegCostCitation) PlanReference() string { return citation.planReference }
func (citation PlannedLegCostCitation) ComparisonAmount() string {
	return citation.comparisonAmount
}
func (citation PlannedLegCostCitation) ComparisonCurrency() string {
	return citation.comparisonCurrency
}

// FactsBasis 报出这一段按哪一种包裹事实出的价。
func (citation PlannedLegCostCitation) FactsBasis() ParcelFactsBasis { return citation.factsBasis }

// PolicyReference 报出内部段的政策引用；外包段没有政策，第二个返回值为假。
func (citation PlannedLegCostCitation) PolicyReference() (string, bool) {
	if !citation.hasPolicy {
		return "", false
	}
	return citation.policyReference, true
}

func (citation PlannedLegCostCitation) valid() bool {
	if citation.ordinal < 1 || citation.evaluationID == "" || citation.planReference == "" ||
		citation.comparisonAmount == "" || citation.comparisonCurrency == "" || !citation.factsBasis.PricesACandidate() {
		return false
	}
	return !citation.hasPolicy || citation.policyReference != ""
}

// Nodes 按节点间段推导有序计划节点序列。节点不单独存一份：两份就可能各说各话，而段链连续
// 由构造期保证。交付范围不是计划节点，不进序列；只有交付段的计划，序列就是交付段起点那一个节点。
func (plan InitialRoutePlan) Nodes() []PlanNodeReference {
	legs := plan.NodeLegs()
	nodes := make([]PlanNodeReference, 0, len(legs)+1)
	nodes = append(nodes, plan.legs[0].from)
	for _, leg := range legs {
		nodes = append(nodes, leg.to)
	}
	return nodes
}

// NodeSequence 是 Nodes 的字符串形态，供已执行前缀与冻结判断用（JudgeExecutedPrefix 按名字切前缀）。
func (plan InitialRoutePlan) NodeSequence() []string {
	nodes := plan.Nodes()
	sequence := make([]string, 0, len(nodes))
	for _, node := range nodes {
		sequence = append(sequence, node.String())
	}
	return sequence
}

func (plan InitialRoutePlan) Strategy() RouteStrategyReference {
	return plan.strategy
}

func (plan InitialRoutePlan) ViewRevision() NetworkViewRevision {
	return plan.viewRevision
}

func (plan InitialRoutePlan) JudgedAt() time.Time {
	return plan.judgedAt
}

func (plan InitialRoutePlan) EffectiveFrom() time.Time {
	return plan.effectiveFrom
}

// NoCurrentRouteJudgment 是「无当前有效路由」的领域判断（CONTEXT 语言：已接受包裹当前
// 不存在已生效且适用的路由计划时形成的明确判断）。它阻止需要下一跳依据的后续装载，但
// 不取消委托也不形成终局失败——那些决定属拥有服务变更权的上下文。
type NoCurrentRouteJudgment struct {
	key          InitialRouteJudgmentKey
	candidates   []RouteCandidate
	strategy     RouteStrategyReference
	viewRevision NetworkViewRevision
	judgedAt     time.Time
}

type NoCurrentRouteJudgmentSpec struct {
	Key          InitialRouteJudgmentKey
	Candidates   []RouteCandidate
	Strategy     RouteStrategyReference
	ViewRevision NetworkViewRevision
	JudgedAt     time.Time
}

// FormNoCurrentRouteJudgment 只在候选空间闭合且全部确定性淘汰时成立（`AT-NR-005`）：
// 「必须证明不存在尚未评估、证据未知或版本失配的可能候选」——一个证据未知的候选在场，
// 结论只能是未决，不是无路由；空候选空间分不清是排除还是装配失败，同样拒绝。
func FormNoCurrentRouteJudgment(spec NoCurrentRouteJudgmentSpec) (NoCurrentRouteJudgment, error) {
	if !spec.Key.MinimumIdentityEstablished() ||
		!spec.Strategy.valid() ||
		!spec.ViewRevision.valid() ||
		spec.JudgedAt.IsZero() {
		return NoCurrentRouteJudgment{}, ErrInvalidNoCurrentRoute
	}
	if len(spec.Candidates) == 0 {
		return NoCurrentRouteJudgment{}, ErrCandidateSpaceNotEstablished
	}
	seen := make(map[CandidateID]struct{}, len(spec.Candidates))
	for _, candidate := range spec.Candidates {
		if !candidate.id.valid() || !candidate.outcome.valid() {
			return NoCurrentRouteJudgment{}, ErrInvalidNoCurrentRoute
		}
		if _, duplicated := seen[candidate.id]; duplicated {
			return NoCurrentRouteJudgment{}, ErrDuplicateRouteCandidate
		}
		seen[candidate.id] = struct{}{}
		if candidate.outcome != CandidateEliminated {
			return NoCurrentRouteJudgment{}, ErrCandidateSpaceUndecided
		}
	}
	return NoCurrentRouteJudgment{
		key:          spec.Key,
		candidates:   append([]RouteCandidate(nil), spec.Candidates...),
		strategy:     spec.Strategy,
		viewRevision: spec.ViewRevision,
		judgedAt:     spec.JudgedAt.UTC(),
	}, nil
}

func (judgment NoCurrentRouteJudgment) Key() InitialRouteJudgmentKey {
	return judgment.key
}

// Candidates 交回逐候选淘汰依据的拷贝——`AT-NR-005`「保存逐候选淘汰依据；不创建默认
// 或占位路线」的可查半边。
func (judgment NoCurrentRouteJudgment) Candidates() []RouteCandidate {
	return append([]RouteCandidate(nil), judgment.candidates...)
}

func (judgment NoCurrentRouteJudgment) Strategy() RouteStrategyReference {
	return judgment.strategy
}

func (judgment NoCurrentRouteJudgment) ViewRevision() NetworkViewRevision {
	return judgment.viewRevision
}

func (judgment NoCurrentRouteJudgment) JudgedAt() time.Time {
	return judgment.judgedAt
}
