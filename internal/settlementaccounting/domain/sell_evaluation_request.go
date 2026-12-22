package domain

import (
	"errors"
	"fmt"
	"slices"
	"strconv"
	"time"
)

var ErrInvalidSellEvaluationRequest = errors.New("settlement accounting: invalid sell evaluation request")

// SellEvaluationRequestID 是 SELL 评价请求的铸造身份（ADR-0190 决定一）。与 EvaluationRequestID 分成两种类型：
// BUY 的请求身份一字不动，两种 ID 若共一个类型，SELL 消费门按回指读请求时拿 BUY 的 ID 来查也编译得过。
type SellEvaluationRequestID struct{ requiredValue }

func NewSellEvaluationRequestID(value string) (SellEvaluationRequestID, error) {
	required, err := newRequiredValue("sell evaluation request ID", value)
	return SellEvaluationRequestID{required}, err
}

// ParcelReference 指名一件包裹，取 parcel-shipment 的包裹标识原样。本上下文不解析它的形，只拿它当自然键的
// 一维与回查键。
type ParcelReference struct{ requiredValue }

func NewParcelReference(value string) (ParcelReference, error) {
	required, err := newRequiredValue("parcel reference", value)
	return ParcelReference{required}, err
}

// SellEvaluationRequestNaturalKey 是 SELL 评价请求的自然键：同一件包裹在同一计费时点只发起一次（ADR-0190 决定二
// 「一件一次」）。租户在登记册键上另带。它只守幂等——账户、币种、计价范围与来源事实都不进键：同一件包裹在同一
// 时点再来一次，带的成分即便不同也是重放，答`已存在`，不另起一份。
type SellEvaluationRequestNaturalKey struct {
	Parcel ParcelReference
	Moment ParcelBillingMoment
}

// SellEvaluationRequestSpec 是提交一份 SELL 评价请求所需的全部输入。
//
// SettlementCurrency 是登记请求时从结算账户行快照下来的结算币种。账户行是不可变元组（ADR-0158），快照与册上永远
// 一致；计价建快照时取请求上这一格，不必再跨上下文去读账户册。
//
// Source 是来源事实引用：`有效网络收寄已采用`那一格是收寄采用键，`有效交付已终局`那一格是终局键。两种键在本上下文
// 都只是引用，所以共一个类型；它是计价输入的来源事实，不是评价本身（SourceFactReference 头注）。
//
// Generation、Previous 与 ResumeBasis 是代次三格（ADR-0229 决定一）：同一件包裹在同一时点的请求按代次排成一条链，
// 续办出来的那一代指名前一代并带凭的依据。零值的 Generation 当首代读。
type SellEvaluationRequestSpec struct {
	ID                 SellEvaluationRequestID
	Parcel             ParcelReference
	Account            SettlementAccountID
	SettlementCurrency CurrencyCode
	PricingScope       EstimatePricingScope
	// PricingScopes 是合同声明的有序销售价格来源。空或一项时不看它，请求只带 PricingScope，与只认一个范围时相同。
	// 多于一项时第一项必须是 PricingScope。列表不进自然键。
	PricingScopes  []EstimatePricingScope
	Moment         ParcelBillingMoment
	Source         SourceFactReference
	PricingBasisAt time.Time
	Generation     int
	Previous       SellEvaluationRequestID
	ResumeBasis    ResumeBasis
}

// SellEvaluationRequest 是结算向 parcel-pricing 提出的一次 SELL·客户费用评价：哪件包裹、哪个结算账户与它的结算币种、
// 按哪个计价范围、在哪一计费时点、凭哪件来源事实、以哪一刻为计价基准。类型上没有金额、换算或价卡——那些整组归
// 评价（ADR-0190 决定一），请求只记「问了什么」。
type SellEvaluationRequest struct {
	id                 SellEvaluationRequestID
	naturalKey         SellEvaluationRequestNaturalKey
	account            SettlementAccountID
	settlementCurrency CurrencyCode
	pricingScope       EstimatePricingScope
	pricingScopes      []EstimatePricingScope
	source             SourceFactReference
	pricingBasisAt     time.Time
	generation         int
	previous           SellEvaluationRequestID
	resumeBasis        ResumeBasis
}

// SubmitSellEvaluationRequest 形成一份 SELL 评价请求。每一格都必备：计价按（租户、计价范围、SELL、客户费用、计价基准
// 时点）选卡，缺范围或基准时点就选不了卡；缺结算币种，评价无从换算到结算币种；缺账户，形成的费用落不到结算身份上；
// 缺来源事实，评价的输入无从追溯。一份缺格的请求登进册，只会让按 ID 回读的消费者落空。
func SubmitSellEvaluationRequest(spec SellEvaluationRequestSpec) (SellEvaluationRequest, error) {
	if !spec.ID.valid() || !spec.Parcel.valid() || !spec.Account.valid() || !spec.SettlementCurrency.valid() ||
		!spec.PricingScope.valid() || !spec.Moment.valid() || !spec.Source.valid() || spec.PricingBasisAt.IsZero() {
		return SellEvaluationRequest{}, ErrInvalidSellEvaluationRequest
	}
	scopes, err := sellPriceScopes(spec.PricingScope, spec.PricingScopes)
	if err != nil {
		return SellEvaluationRequest{}, err
	}
	generation, err := normalizeLineage(spec.Generation, spec.Previous.valid(), spec.ResumeBasis)
	if err != nil {
		return SellEvaluationRequest{}, fmt.Errorf("%w: %w", ErrInvalidSellEvaluationRequest, err)
	}
	if spec.Previous.valid() && spec.Previous == spec.ID {
		return SellEvaluationRequest{}, fmt.Errorf("%w: a request cannot follow itself", ErrInvalidSellEvaluationRequest)
	}
	return SellEvaluationRequest{
		id:                 spec.ID,
		naturalKey:         SellEvaluationRequestNaturalKey{Parcel: spec.Parcel, Moment: spec.Moment},
		account:            spec.Account,
		settlementCurrency: spec.SettlementCurrency,
		pricingScope:       spec.PricingScope,
		pricingScopes:      scopes,
		source:             spec.Source,
		pricingBasisAt:     spec.PricingBasisAt.UTC(),
		generation:         generation,
		previous:           spec.Previous,
		resumeBasis:        spec.ResumeBasis,
	}, nil
}

// Resume 由这一份停下的请求起下一代（ADR-0229 决定二）：问的还是同一个问题——同一件包裹、同一结算账户与结算币种、同一
// 计价范围、同一时点、同一来源事实、同一计价基准时点——只换标识、代次加一、指名本份为前一代、记下凭的依据。不重走
// 包裹到结算账户那条链：账户与采用都是不可变元组，重走答的还是同一组；换了的只是计价或映射那一侧的登记。本份不被
// 改写。
func (request SellEvaluationRequest) Resume(id SellEvaluationRequestID, basis ResumeBasis) (SellEvaluationRequest, error) {
	return SubmitSellEvaluationRequest(SellEvaluationRequestSpec{
		ID:                 id,
		Parcel:             request.naturalKey.Parcel,
		Account:            request.account,
		SettlementCurrency: request.settlementCurrency,
		PricingScope:       request.pricingScope,
		PricingScopes:      append([]EstimatePricingScope(nil), request.pricingScopes...),
		Moment:             request.naturalKey.Moment,
		Source:             request.source,
		PricingBasisAt:     request.pricingBasisAt,
		Generation:         request.generation + 1,
		Previous:           request.id,
		ResumeBasis:        basis,
	})
}

func (request SellEvaluationRequest) ID() SellEvaluationRequestID { return request.id }

func (request SellEvaluationRequest) Parcel() ParcelReference { return request.naturalKey.Parcel }

func (request SellEvaluationRequest) Account() SettlementAccountID { return request.account }

func (request SellEvaluationRequest) SettlementCurrency() CurrencyCode {
	return request.settlementCurrency
}

func (request SellEvaluationRequest) PricingScope() EstimatePricingScope { return request.pricingScope }

// PricingScopes 按合同声明的顺序交回销售价格来源。第二个返回值为假即这份请求只带一个范围（PricingScope），
// 没有另立一份列表。
func (request SellEvaluationRequest) PricingScopes() ([]EstimatePricingScope, bool) {
	if len(request.pricingScopes) < 2 {
		return nil, false
	}
	return append([]EstimatePricingScope(nil), request.pricingScopes...), true
}

// sellPriceScopes 核有序列表。空或一项就是只带一个范围，不另存。多于一项时第一项必须是主键上的那个范围，
// 同一范围不出现两次。
func sellPriceScopes(primary EstimatePricingScope, scopes []EstimatePricingScope) ([]EstimatePricingScope, error) {
	if len(scopes) < 2 {
		return nil, nil
	}
	if scopes[0] != primary {
		return nil, fmt.Errorf("%w: the first sell price source is not the request pricing scope", ErrInvalidSellEvaluationRequest)
	}
	seen := make(map[EstimatePricingScope]struct{}, len(scopes))
	for _, scope := range scopes {
		if !scope.valid() {
			return nil, fmt.Errorf("%w: sell price source", ErrInvalidSellEvaluationRequest)
		}
		if _, repeated := seen[scope]; repeated {
			return nil, fmt.Errorf("%w: one pricing scope appears twice", ErrInvalidSellEvaluationRequest)
		}
		seen[scope] = struct{}{}
	}
	return append([]EstimatePricingScope(nil), scopes...), nil
}

func (request SellEvaluationRequest) Moment() ParcelBillingMoment { return request.naturalKey.Moment }

func (request SellEvaluationRequest) Source() SourceFactReference { return request.source }

func (request SellEvaluationRequest) PricingBasisAt() time.Time { return request.pricingBasisAt }

func (request SellEvaluationRequest) NaturalKey() SellEvaluationRequestNaturalKey {
	return request.naturalKey
}

// Generation 是这份请求在它自然键上的代次，从一起数。
func (request SellEvaluationRequest) Generation() int { return request.generation }

// Previous 交回前一代的标识；首代第二个返回值为假。
func (request SellEvaluationRequest) Previous() (SellEvaluationRequestID, bool) {
	return request.previous, request.previous.valid()
}

// ResumeBasis 交回这一代凭的续办依据；原始那一拍发起的首代没有。
func (request SellEvaluationRequest) ResumeBasis() ResumeBasis { return request.resumeBasis }

// SellEvaluationRequestState 是请求册上的状态格（ADR-0190 决定五）。登记时是`已提交`；评价回来之后由形成那一半改记
// 其余各格之一：形成了预估客户费用是`已形成`，映不全是`待判断`（AT-SA-174），评价不可计价或
// 适用冲突各记一格；计价没形成评价、或形成的是一份失败的评价，记`未形成`（ADR-0229 决定三）；评价已完成而合计为零
// 记`负向结束（零额）`（ADR-0306 决定二）。停下的各格（`待判断`、`不可计价`、`冲突`、`未形成`）都带停因，状态是停因的
// 粗分；`已提交`、`已形成`与`负向结束（零额）`不带。状态留在册上，入账不重投之后仍可查。
type SellEvaluationRequestState uint8

const (
	SellEvaluationRequestStateInvalid SellEvaluationRequestState = iota
	SellRequestSubmitted
	SellRequestFormed
	SellRequestPendingJudgment
	SellRequestUnratable
	SellRequestConflict
	SellRequestNotFormed
	// SellRequestZeroTotal：评价已完成而合计为零。是结论不是停下——不带停因、不进续办队列，补登任何参数都不改这张卡对
	// 这件包裹给出的价格；也不带费用标识，零额不成行。
	SellRequestZeroTotal
)

func (state SellEvaluationRequestState) String() string {
	switch state {
	case SellRequestSubmitted:
		return "SUBMITTED"
	case SellRequestFormed:
		return "FORMED"
	case SellRequestPendingJudgment:
		return "PENDING_JUDGMENT"
	case SellRequestUnratable:
		return "UNRATABLE"
	case SellRequestConflict:
		return "CONFLICT"
	case SellRequestNotFormed:
		return "NOT_FORMED"
	case SellRequestZeroTotal:
		return "ZERO_TOTAL"
	default:
		return ""
	}
}

// CarriesStopCause 报告这一格是否必带停因：停下的各格带，`已提交`、`已形成`与`负向结束（零额）`不带。库上的 CHECK 守
// 同一条，适配器重建行时按它复核。
func (state SellEvaluationRequestState) CarriesStopCause() bool {
	switch state {
	case SellRequestPendingJudgment, SellRequestUnratable, SellRequestConflict, SellRequestNotFormed:
		return true
	default:
		return false
	}
}

// RecordsFormedCharge 报告这一格是否带形成的预估客户费用标识：只有`已形成`带，其余各格都不带。按包裹找当前有效的
// 预估客户费用就走这一对（状态、费用标识）；库上的 CHECK 守同一条。
func (state SellEvaluationRequestState) RecordsFormedCharge() bool {
	return state == SellRequestFormed
}

// SellEvaluationRequestStateFromName 把册上的状态词译回领域常量。词表外的拒：册上出现本上下文不认识的状态只可能是
// 适配器或迁移的 bug，读成某一格会让一份请求的去向看错。
func SellEvaluationRequestStateFromName(name string) (SellEvaluationRequestState, error) {
	for _, candidate := range []SellEvaluationRequestState{
		SellRequestSubmitted, SellRequestFormed, SellRequestPendingJudgment, SellRequestUnratable, SellRequestConflict,
		SellRequestNotFormed, SellRequestZeroTotal,
	} {
		if candidate.String() == name {
			return candidate, nil
		}
	}
	return SellEvaluationRequestStateInvalid, fmt.Errorf("%w: sell evaluation request state %q", ErrInvalidSellEvaluationRequest, name)
}

// estimatedCustomerChargePrefix 是由 SELL 请求派生的预估客户费用标识的类别段。它不是铸造前缀，但照样以 Prefix
// 结尾，让全仓标识前缀门禁替它守唯一：费用标识与各上下文铸造的标识在日志与工单里混看，撞名的代价一样。
const estimatedCustomerChargePrefix = "SELLCC"

// EstimatedCustomerChargeID 是这份请求的评价形成的头一笔预估客户费用的标识：类别段 `SELLCC`、一道横线、请求标识原文。
// 评价按费用项目各形成一笔，其余各笔见 EstimatedCustomerChargeIDAt。
//
// 派生而不铸造：同一封评价已记录信封重投、或两拍并发，算出的都是同一个标识，费用库主键（租户、费用标识）当场挡住
// 重复的一笔。拼接而不取指纹：请求标识由本上下文铸造、长度有界，拼出来仍有界，
// 读的人从费用标识一眼看得出它出自哪份请求。
func (request SellEvaluationRequest) EstimatedCustomerChargeID() CustomerChargeID {
	return CustomerChargeID{requiredValue{value: estimatedCustomerChargePrefix + "-" + request.id.String()}}
}

// EstimatedCustomerChargeIDAt 是第 ordinal 个费用项目那一笔的标识，从 1 数起；头一笔不带尾号，其余接一道横线与序号。
func (request SellEvaluationRequest) EstimatedCustomerChargeIDAt(ordinal int) CustomerChargeID {
	return numberedChargeID(request.EstimatedCustomerChargeID(), ordinal)
}

func numberedChargeID(first CustomerChargeID, ordinal int) CustomerChargeID {
	if ordinal <= 1 {
		return first
	}
	return CustomerChargeID{requiredValue{value: first.String() + "-" + strconv.Itoa(ordinal)}}
}

// sellRequestStateOf 是停因到 SELL 请求册状态格的粗分：各种`待判断`（评价待判断及其细分、卡没声明金额取整、映射不全）
// 与迁移留下的那一格并作`待判断`，不可计价与评价冲突各一格，计价没形成评价与评价失败并作`未形成`。BUY 一侧独有的
// 停因与发起之前的停因在这本册上不出现，交回无效。
func sellRequestStateOf(cause EvaluationStopCause) SellEvaluationRequestState {
	if !cause.OccursIn(SellEvaluationDirection) || cause.Stage() == StopBeforeRequest {
		return SellEvaluationRequestStateInvalid
	}
	switch cause {
	case StopEvaluationPendingJudgment, StopAmountRoundingUndeclared, StopFeeItemMappingIncomplete,
		StopEvaluationCatalogueUnresolved, StopEvaluationSeriesUnresolved, StopEvaluationRateNotFound,
		StopEvaluationInputIncomplete, StopPendingJudgmentCauseUnrecorded,
		StopReweighAdjustmentNotAdopted, StopReweighAdjustmentExceedsCharge:
		return SellRequestPendingJudgment
	case StopEvaluationUnratable:
		return SellRequestUnratable
	case StopEvaluationConflict:
		return SellRequestConflict
	case StopEvaluationFailed, StopPriceCardNotConfigured, StopPriceCardApplicabilityConflict, StopPricingInputUnavailable:
		return SellRequestNotFormed
	default:
		return SellEvaluationRequestStateInvalid
	}
}

// SellRequestStateOf 是同一张粗分表的导出口，供适配器重建册上的行时核状态格与停因配不配。
func SellRequestStateOf(cause EvaluationStopCause) SellEvaluationRequestState {
	return sellRequestStateOf(cause)
}

// SellEvaluationRequestConclusion 是给一份请求下的结论：`已形成`连同按费用项目各一笔的客户费用标识，`负向结束（零额）`，或停下
// 连同停因。停下时状态格由停因推出，不另收——分开收就能写出「不可计价却记着映射不全」。库上的 CHECK 守同一组配对。
// `已提交`不是结论：那是登记时的起点，结论不会把请求改回去。
type SellEvaluationRequestConclusion struct {
	state       SellEvaluationRequestState
	charge      CustomerChargeID
	further     []CustomerChargeID
	cause       EvaluationStopCause
	stoppedAt   time.Time
	sourceStops []SellPriceSourceStop
}

// SellPriceSourceStop 是一份停下的请求问到过的一个销售价格来源自己的那一格（ADR-0380 决定三）。
// 停因是这一格落空或停住的原因，不是请求答出来的那一格的复本。排在停住的来源之后的没有问到，不在这里。
type SellPriceSourceStop struct {
	scope EstimatePricingScope
	cause EvaluationStopCause
}

// NewSellPriceSourceStop 收下一个问到过的来源和它自己的停因。发起之前的停因不收：那一拍还没有请求，也就没有来源列表。
func NewSellPriceSourceStop(scope EstimatePricingScope, cause EvaluationStopCause) (SellPriceSourceStop, error) {
	if !scope.valid() || !cause.OccursIn(SellEvaluationDirection) || cause.Stage() == StopBeforeRequest {
		return SellPriceSourceStop{}, fmt.Errorf("%w: sell price source stop", ErrInvalidSellEvaluationRequest)
	}
	return SellPriceSourceStop{scope: scope, cause: cause}, nil
}

func (stop SellPriceSourceStop) Scope() EstimatePricingScope { return stop.scope }
func (stop SellPriceSourceStop) Cause() EvaluationStopCause  { return stop.cause }

// NewFormedSellEvaluationRequestConclusion 是`已形成`那一格，必须带费用标识；一次计价分属几个费用项目时有几笔，各不相同。
func NewFormedSellEvaluationRequestConclusion(charge CustomerChargeID, further ...CustomerChargeID) (SellEvaluationRequestConclusion, error) {
	seen := map[CustomerChargeID]bool{}
	for _, formed := range append([]CustomerChargeID{charge}, further...) {
		if !formed.valid() || seen[formed] {
			return SellEvaluationRequestConclusion{}, fmt.Errorf("%w: a formed conclusion needs its charges, each once", ErrInvalidSellEvaluationRequest)
		}
		seen[formed] = true
	}
	return SellEvaluationRequestConclusion{state: SellRequestFormed, charge: charge, further: slices.Clone(further)}, nil
}

// NewZeroTotalSellEvaluationRequestConclusion 是`负向结束（零额）`那一格（ADR-0306 决定二）：不带费用标识，也不带停因。
func NewZeroTotalSellEvaluationRequestConclusion() SellEvaluationRequestConclusion {
	return SellEvaluationRequestConclusion{state: SellRequestZeroTotal}
}

// NewStoppedSellEvaluationRequestConclusion 是停下的那几格：停因必须是能出现在 SELL 请求册上的计价或采用那两段之一。
// 迁移留下的那一格不收：它只说「当时没记」，编排此刻知道是哪一种，就记哪一种。stoppedAt 是记下停因的时刻，续办队列
// 按它定先后。
func NewStoppedSellEvaluationRequestConclusion(cause EvaluationStopCause, stoppedAt time.Time) (SellEvaluationRequestConclusion, error) {
	state := sellRequestStateOf(cause)
	if state == SellEvaluationRequestStateInvalid || cause == StopPendingJudgmentCauseUnrecorded {
		return SellEvaluationRequestConclusion{}, fmt.Errorf("%w: %q is not a stop cause of a sell request", ErrInvalidSellEvaluationRequest, cause.String())
	}
	if stoppedAt.IsZero() {
		return SellEvaluationRequestConclusion{}, fmt.Errorf("%w: a stop needs its moment", ErrInvalidSellEvaluationRequest)
	}
	return SellEvaluationRequestConclusion{state: state, cause: cause, stoppedAt: stoppedAt.UTC()}, nil
}

// StoppedAt 是记下停因的时刻；`已形成`与`负向结束（零额）`为零值。
func (conclusion SellEvaluationRequestConclusion) StoppedAt() time.Time { return conclusion.stoppedAt }

func (conclusion SellEvaluationRequestConclusion) State() SellEvaluationRequestState {
	return conclusion.state
}

// FormedCharge 交回`已形成`时的头一笔费用标识；其余各格第二个返回值为假。
func (conclusion SellEvaluationRequestConclusion) FormedCharge() (CustomerChargeID, bool) {
	return conclusion.charge, conclusion.state.RecordsFormedCharge()
}

// FurtherCharges 交回`已形成`时头一笔以外的各笔费用，按记下的次序。只有一个费用项目时为空。
func (conclusion SellEvaluationRequestConclusion) FurtherCharges() []CustomerChargeID {
	return slices.Clone(conclusion.further)
}

// StopCause 交回停下时的停因；`已形成`与`负向结束（零额）`第二个返回值为假。
func (conclusion SellEvaluationRequestConclusion) StopCause() (EvaluationStopCause, bool) {
	return conclusion.cause, conclusion.cause != EvaluationStopCauseInvalid
}

// WithSourceStops 交回记下问到过的每一个来源各自那一格的副本。只收停下的结论：已形成与零额没有来源停因。
func (conclusion SellEvaluationRequestConclusion) WithSourceStops(stops []SellPriceSourceStop) (SellEvaluationRequestConclusion, error) {
	if _, stopped := conclusion.StopCause(); !stopped {
		return SellEvaluationRequestConclusion{}, fmt.Errorf("%w: source stops belong on a stopped conclusion", ErrInvalidSellEvaluationRequest)
	}
	conclusion.sourceStops = append([]SellPriceSourceStop(nil), stops...)
	return conclusion, nil
}

// SourceStops 按询问顺序交回问到过的来源各自的停因。没有另记时为空：请求只带一个范围，停因就是结论上的那一格。
func (conclusion SellEvaluationRequestConclusion) SourceStops() []SellPriceSourceStop {
	return append([]SellPriceSourceStop(nil), conclusion.sourceStops...)
}

// Same 比两份结论的状态格、费用标识与停因。册上已是同一份结论时，再记一次是重放。
func (conclusion SellEvaluationRequestConclusion) Same(
	state SellEvaluationRequestState,
	charge CustomerChargeID,
	cause EvaluationStopCause,
	further ...CustomerChargeID,
) bool {
	return conclusion.state == state && conclusion.charge.String() == charge.String() && conclusion.cause == cause &&
		slices.Equal(conclusion.further, further)
}
