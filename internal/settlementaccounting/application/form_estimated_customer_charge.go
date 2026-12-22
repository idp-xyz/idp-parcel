package application

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"time"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

var (
	// ErrUnexpectedSellEvaluationOutcome 说明采用快照带来了封闭集合以外的评价结果。
	ErrUnexpectedSellEvaluationOutcome = errors.New("settlement accounting: unexpected sell evaluation outcome")
	// ErrUnexpectedSellChargeFormation 说明形成编排对一份刚读到`已完成`的评价答了形成、零额与未决以外的结果：未受理（例如
	// 同币种两额不等、原币为零而结算币不为零，形成门拒）、不可计价或冲突。评价不可变，重投还是同一个答案，所以不作未决。
	// 合计为零不在此列，记`负向结束（零额）`（ADR-0306 决定二）。
	ErrUnexpectedSellChargeFormation = errors.New("settlement accounting: unexpected sell charge formation outcome")
	// ErrSellEvaluationRequestConcludedOtherwise 说明本编排刚在同一事务里读到`已提交`，记结论时册上却已是另一份结论。
	// 同一份评价算出的结论是确定的，撞上另一份只可能是映射册在两拍之间变了而两拍又并发；整笔回滚，不覆盖先到者。
	ErrSellEvaluationRequestConcludedOtherwise = errors.New("settlement accounting: sell evaluation request already carries another conclusion")
	// ErrUnexpectedSellRequestConclusionEffect 说明请求册交回了封闭集合以外的改记落点。
	ErrUnexpectedSellRequestConclusionEffect = errors.New("settlement accounting: unexpected sell evaluation request conclusion effect")
	// ErrSellEvaluationRequestMissing 说明评价回指了一份请求，SELL 请求册上却没有它。SELL·客户费用评价只按本上下文的
	// 请求形成，请求又先于请求信封在同一库提交，所以这不是可见性滞后，是两侧说法矛盾；按「不归本编排」入账会把矛盾
	// 静默吞掉、事后也无从重投。
	ErrSellEvaluationRequestMissing = errors.New("settlement accounting: sell evaluation refers to a request absent from the sell request register")
	// ErrSellEvaluationCurrencyMismatch 说明评价的结算币种与请求快照上的那一格不同。计价按请求上快照的结算币种形成评价
	// （ADR-0190 决定四），对不上就是计价侧没守住这一格；记`待判断`会把它永久藏在请求册上，所以上抛。
	ErrSellEvaluationCurrencyMismatch = errors.New("settlement accounting: sell evaluation settlement currency differs from the request snapshot")
)

// EstimatedCustomerChargeOutcome 是一份 SELL·客户费用评价已记录之后，结算这一侧的去向。
type EstimatedCustomerChargeOutcome uint8

const (
	EstimatedCustomerChargeOutcomeInvalid EstimatedCustomerChargeOutcome = iota
	// EstimatedCustomerChargeConcluded：请求册上记下了结论——`已形成`（连同费用）、`负向结束（零额）`（不建费用、不续办，
	// ADR-0306 决定二），或停下连同停因：`待判断`、`不可计价`、`冲突`、`未形成`（评价失败）。停下的请求等补登或运营续办
	// 另起下一代（ADR-0229 决定二）。
	EstimatedCustomerChargeConcluded
	// EstimatedCustomerChargeAlreadyConcluded：请求早已有结论，本次什么都不写（重放）。一份请求只下一次结论；补登之后
	// 再问是下一代的事，不改这一份。
	EstimatedCustomerChargeAlreadyConcluded
	// EstimatedCustomerChargeNoSellRequest：评价没有回指。这份评价不是为包裹计费时点形成的，不归本编排，零写入。回指了
	// 却在册上查不到是另一回事，见 ErrSellEvaluationRequestMissing。
	EstimatedCustomerChargeNoSellRequest
	// EstimatedCustomerChargeUndecided：某个依赖答不出，形成与否未知，整笔回滚等重投。
	EstimatedCustomerChargeUndecided
)

func (outcome EstimatedCustomerChargeOutcome) String() string {
	switch outcome {
	case EstimatedCustomerChargeConcluded:
		return "SELL_REQUEST_CONCLUDED"
	case EstimatedCustomerChargeAlreadyConcluded:
		return "SELL_REQUEST_ALREADY_CONCLUDED"
	case EstimatedCustomerChargeNoSellRequest:
		return "NO_SELL_REQUEST"
	case EstimatedCustomerChargeUndecided:
		return "ESTIMATED_CUSTOMER_CHARGE_UNDECIDED"
	default:
		return ""
	}
}

// EstimatedCustomerChargeUndecidedReason 指名停在哪一个依赖上。
type EstimatedCustomerChargeUndecidedReason uint8

const (
	EstimatedCustomerChargeUndecidedReasonNone EstimatedCustomerChargeUndecidedReason = iota
	SellEvaluationRequestViewUnavailable
	FeeItemMappingViewUnavailable
	SellChargeFormationUndecided
	SellEvaluationRequestRegisterUnavailable
	// ConfirmationFollowUpUndecided：费用落下之后登确认事实或补记确认依据那一步没做成，整笔回滚重投（ADR-0336）。
	ConfirmationFollowUpUndecided
)

func (reason EstimatedCustomerChargeUndecidedReason) String() string {
	switch reason {
	case SellEvaluationRequestViewUnavailable:
		return "SELL_EVALUATION_REQUEST_VIEW_UNAVAILABLE"
	case FeeItemMappingViewUnavailable:
		return "FEE_ITEM_MAPPING_VIEW_UNAVAILABLE"
	case SellChargeFormationUndecided:
		return "SELL_CHARGE_FORMATION_UNDECIDED"
	case SellEvaluationRequestRegisterUnavailable:
		return "SELL_EVALUATION_REQUEST_REGISTER_UNAVAILABLE"
	case ConfirmationFollowUpUndecided:
		return "CONFIRMATION_FOLLOW_UP_UNDECIDED"
	default:
		return ""
	}
}

// FormEstimatedCustomerChargeCommand 是 SELL 消费门读回的那份采用快照。金额在快照上，但本编排不用它：形成编排按评价
// 引用自己再读一次（FormSellCustomerChargeCommand 头注「金额不在命令上」）。
type FormEstimatedCustomerChargeCommand struct {
	TenantID   domain.TenantID
	Evaluation ports.SellEvaluationAdoption
}

// EstimatedCustomerChargeResult 是本编排的结果。State 在`已记结论`与`早有结论`两格有意义，Charge 只在`已形成`时有，是头一笔。
// 未决时 cause 带着依赖原样答出的错误：原因枚举只说停在哪个依赖上，外键违例、空键这类重投不自愈的错误要靠原文才看得出。
type EstimatedCustomerChargeResult struct {
	outcome   EstimatedCustomerChargeOutcome
	state     domain.SellEvaluationRequestState
	charge    domain.CustomerChargeID
	stopCause domain.EvaluationStopCause
	reason    EstimatedCustomerChargeUndecidedReason
	cause     error
}

// StopCause 在`已记结论`与`早有结论`两格交回停下时的停因；`已形成`与其余各格第二个返回值为假。
func (result EstimatedCustomerChargeResult) StopCause() (domain.EvaluationStopCause, bool) {
	return result.stopCause, result.stopCause != domain.EvaluationStopCauseInvalid
}

func (result EstimatedCustomerChargeResult) Outcome() EstimatedCustomerChargeOutcome {
	return result.outcome
}

func (result EstimatedCustomerChargeResult) State() domain.SellEvaluationRequestState {
	return result.state
}

func (result EstimatedCustomerChargeResult) Charge() (domain.CustomerChargeID, bool) {
	return result.charge, result.state.RecordsFormedCharge()
}

func (result EstimatedCustomerChargeResult) UndecidedReason() EstimatedCustomerChargeUndecidedReason {
	return result.reason
}

func (result EstimatedCustomerChargeResult) UndecidedCause() error {
	return result.cause
}

// FormEstimatedCustomerChargeDeps 是本编排的依赖。Charges 是既有的形成编排本体：建费用、落预估都归它，本编排只
// 决定调不调它、拿什么费用标识与费用项目调。
type FormEstimatedCustomerChargeDeps struct {
	Requests    ports.SellEvaluationRequestView
	Conclusions ports.SellEvaluationRequestConclusionRecorder
	Mappings    ports.FeeItemMappingView
	Charges     *FormSellCustomerChargeHandler
	// FollowUp 在费用落下之后、记结论之前同笔调：登确认事实，已终局的补记确认依据（ADR-0336 决定一、二）。
	FollowUp EstimatedChargeFollowUp
	Clock    ports.Clock
	// 下面这一组一起装才处理代次链上已有的费用，只装一部分构造时即拒。全缺席时每一代只形成自己的预估，不看链上
	// 别的代：那只给不经过实测变化的单元测试用，生产装配必给。Successors 找这一代之后的各代，Serializer 让同一件
	// 包裹的各代形成排成一列，ChargeLock 让链上前一笔费用的阶段判断与它的确认排成一列。
	PriorCharges     ports.CustomerChargeStore
	Supersessions    ports.ChargeSupersessionStore
	ReweighAdoptions ports.ReweighAdjustmentAdoptionView
	Reweigh          *RecordChargeAdjustmentHandler
	Successors       ports.SellEvaluationRequestSuccessorView
	Serializer       ports.ParcelConfirmationSerializer
	ChargeLock       ports.ChargeStageLock
}

// FormEstimatedCustomerChargeHandler 是 ADR-0190 决定五的形成编排外层：SELL·客户费用评价已记录之后，按评价回指读回
// SELL 请求，经费用项目映射册把费用行按费用项目拆开，逐个项目以请求派生的费用标识调形成编排，再在请求册上记结论。
// 费用行与请求改记在调用方的同一事务里：外键要求费用先落，任一步失败整笔回滚。
type FormEstimatedCustomerChargeHandler struct {
	deps             FormEstimatedCustomerChargeDeps
	direct           DirectOperatingNotifier
	shipmentRequests shipmentSellChargeBook
}

// shipmentSellChargeBook 是委托级请求册的读与改记。不接时，回指一份委托级请求仍按「请求不在包裹册上」上抛——
// 包裹那一路的测试不必造一本空册。生产装配接上之后，评价回指先问包裹册，没有再问这一本。
type shipmentSellChargeBook interface {
	ports.ShipmentSellEvaluationRequestView
	ports.ShipmentSellEvaluationRequestConclusionRecorder
}

// UseShipmentRequests 接上委托级请求册。包裹费用的形成不读它。
func (handler *FormEstimatedCustomerChargeHandler) UseShipmentRequests(book shipmentSellChargeBook) {
	handler.shipmentRequests = book
}

func NewFormEstimatedCustomerChargeHandler(deps FormEstimatedCustomerChargeDeps) (*FormEstimatedCustomerChargeHandler, error) {
	if deps.Requests == nil || deps.Conclusions == nil || deps.Mappings == nil || deps.Charges == nil || deps.FollowUp == nil ||
		deps.Clock == nil {
		return nil, fmt.Errorf("%w: estimated customer charge", ErrNilDependency)
	}
	earlierChargeWiring := []bool{
		deps.PriorCharges != nil, deps.Supersessions != nil, deps.ReweighAdoptions != nil,
		deps.Reweigh != nil, deps.Successors != nil, deps.Serializer != nil, deps.ChargeLock != nil,
	}
	wired := 0
	for _, present := range earlierChargeWiring {
		if present {
			wired++
		}
	}
	if wired != 0 && wired != len(earlierChargeWiring) {
		return nil, fmt.Errorf("%w: estimated customer charge: the earlier-charge dependencies are wired in part", ErrNilDependency)
	}
	return &FormEstimatedCustomerChargeHandler{deps: deps}, nil
}

// Handle 读请求 → 看评价结果 → 按费用项目拆开 → 逐份形成或结差额 → 记结论。
//
// 费用行分属几个费用项目就各形成一笔费用，合计与评价分毫不差：确认条件、归属日与分摊规则都按费用项目登，混成一笔就不知道照哪一项
// 办。链上已有费用的，按项目对项目办，见 planCharges。
//
// 请求已不是`已提交`就什么都不做：一份请求只下一次结论，重放在这里落定，不再碰费用库。各种评价结果的去向（停因记在
// 结论上，ADR-0229 决定三）：
//   - 待判断、金额未声明（卡没声明金额取整，租户取值缺席）、费用行映不全或某个费用项目合起来是负数（AT-SA-174）——一律记
//     `待判断`，各带各的停因，不建占位费用，入账不重投。卡与映射是租户取值，补登之后由「参数已登记」按停因另起下一代。
//   - 不可计价、冲突——照记那一格（AT-SA-175：不形成任何费用行，不转待判断反复重试）。
//   - 失败——记`未形成`，停因是评价失败。评价不可变，重投也不会变。
//   - 已完成而合计为零——形成门不成行，记`负向结束（零额）`，不带停因（ADR-0306 决定二）。判在币种核对与映射之后：币种
//     对不上仍是矛盾，映射不全仍记`待判断`——零额由形成门一处判，本编排不碰金额。链上前一笔费用还没确认的，同时记它被替代
//     而没有后继；已确认的走差额，不在此列。
//
// 两侧说法矛盾的格上抛错误、不入账：回指的请求不在册上，结算币种对不上请求快照。
func (handler *FormEstimatedCustomerChargeHandler) Handle(
	ctx context.Context,
	command FormEstimatedCustomerChargeCommand,
) (EstimatedCustomerChargeResult, error) {
	adoption := command.Evaluation
	if adoption.Request.String() == "" {
		return EstimatedCustomerChargeResult{outcome: EstimatedCustomerChargeNoSellRequest}, nil
	}
	key := ports.SellEvaluationRequestKey{TenantID: command.TenantID, Request: adoption.Request}
	record, found, err := handler.deps.Requests.FindByID(ctx, key)
	if err != nil {
		return undecidedEstimatedCharge(SellEvaluationRequestViewUnavailable, err), nil
	}
	if !found {
		if handler.shipmentRequests != nil {
			return handler.formShipmentCharge(ctx, command)
		}
		return EstimatedCustomerChargeResult{}, fmt.Errorf("%w: request %s", ErrSellEvaluationRequestMissing, adoption.Request)
	}
	if record.State != domain.SellRequestSubmitted {
		return EstimatedCustomerChargeResult{
			outcome:   EstimatedCustomerChargeAlreadyConcluded,
			state:     record.State,
			charge:    record.FormedCharge,
			stopCause: record.StopCause,
		}, nil
	}

	switch adoption.Outcome {
	case ports.SellEvaluationCompleted:
	case ports.SellEvaluationPending:
		return handler.stop(ctx, key, pendingJudgmentCauseOf(adoption.PendingCause), adoption.SourceTrail)
	case ports.SellEvaluationAmountUndeclared:
		return handler.stop(ctx, key, domain.StopAmountRoundingUndeclared, adoption.SourceTrail)
	case ports.SellEvaluationUnratable:
		return handler.stop(ctx, key, domain.StopEvaluationUnratable, adoption.SourceTrail)
	case ports.SellEvaluationConflict:
		return handler.stop(ctx, key, domain.StopEvaluationConflict, adoption.SourceTrail)
	case ports.SellEvaluationNotFormed:
		return handler.stop(ctx, key, domain.StopEvaluationFailed, adoption.SourceTrail)
	default:
		return EstimatedCustomerChargeResult{}, fmt.Errorf("%w: %d", ErrUnexpectedSellEvaluationOutcome, adoption.Outcome)
	}

	if adoption.SettlementCurrency != record.Request.SettlementCurrency() {
		return EstimatedCustomerChargeResult{}, fmt.Errorf("%w: request %s wants %s, evaluation %s carries %s",
			ErrSellEvaluationCurrencyMismatch, adoption.Request, record.Request.SettlementCurrency(), adoption.Evaluation, adoption.SettlementCurrency)
	}
	earlier, settled, result, err := handler.earlierCharges(ctx, command, record)
	if err != nil || settled {
		return result, err
	}
	var (
		portions  []domain.FeeItemPortion
		feeItemOf map[string]domain.FeeItemReference
	)
	if adoption.SettlementMinor == 0 && slices.ContainsFunc(earlier, confirmedCharge) {
		// 复核为零而已有确认过的费用：不看费用行，已确认的各笔都结到零，未确认的被替代而没有后继。
		if len(earlier) == 1 {
			portions = []domain.FeeItemPortion{{FeeItem: earlier[0].FeeItem(), OriginalMinor: adoption.OriginalMinor}}
		}
	} else {
		var divided bool
		portions, feeItemOf, divided, err = handler.divideByFeeItem(ctx, command.TenantID, adoption)
		if err != nil {
			return undecidedEstimatedCharge(FeeItemMappingViewUnavailable, err), nil
		}
		if !divided {
			return handler.stop(ctx, key, domain.StopFeeItemMappingIncomplete, adoption.SourceTrail)
		}
	}
	plan := planCharges(earlier, portions, record.Request.EstimatedCustomerChargeIDAt)
	if result, stopped, err := handler.settleConfirmed(ctx, command, plan.settle); err != nil || stopped {
		return result, err
	}
	usedScope, err := usedSellPriceScope(adoption.PricingScope)
	if err != nil {
		return EstimatedCustomerChargeResult{}, err
	}
	for _, formation := range plan.form {
		zero, undecided, err := handler.formPortion(ctx, command, formation.charge, formation.portion.FeeItem, feeItemOf, record.Request.PricingBasisAt())
		if err != nil {
			return EstimatedCustomerChargeResult{}, err
		}
		if undecided != nil {
			return *undecided, nil
		}
		if zero {
			// 复核结果整体取代预估，复核为零就按零收：链上仍未确认的费用同样被替代、不再确认，只是没有新预估可指为后继。
			// 不记的话那些旧预估仍能按旧金额确认。它们的行锁在 earlierCharges 里已取到，同一事务内。
			for _, charge := range earlier {
				if err := handler.deps.Supersessions.SaveSupersessionWithoutSuccessor(
					ctx, command.TenantID, charge.ID(), handler.deps.Clock.Now()); err != nil {
					return EstimatedCustomerChargeResult{}, err
				}
			}
			return handler.concludeAndNotice(ctx, command.TenantID, record.Request.Parcel(), key, domain.NewZeroTotalSellEvaluationRequestConclusion())
		}
		// 已形成那一格也跟进：费用行早已在册而请求仍是`已提交`时才走到这里，那一笔的事实与依据有没有落不知道，跟进同键重放
		// 无害。
		if err := handler.deps.FollowUp.AfterEstimatedChargeFormed(ctx, command.TenantID, record.Request, formation.charge, usedScope); err != nil {
			if errors.Is(err, ErrConfirmationFollowUpUnavailable) {
				return undecidedEstimatedCharge(ConfirmationFollowUpUndecided, err), nil
			}
			return EstimatedCustomerChargeResult{}, err
		}
		if formation.replaces.String() != "" {
			if err := handler.deps.Supersessions.SaveSupersession(
				ctx, command.TenantID, formation.replaces, formation.charge, handler.deps.Clock.Now()); err != nil {
				return EstimatedCustomerChargeResult{}, err
			}
		}
	}
	for _, charge := range plan.dropped {
		if err := handler.deps.Supersessions.SaveSupersessionWithoutSuccessor(ctx, command.TenantID, charge, handler.deps.Clock.Now()); err != nil {
			return EstimatedCustomerChargeResult{}, err
		}
	}
	conclusion, err := domain.NewFormedSellEvaluationRequestConclusion(plan.live[0], plan.live[1:]...)
	if err != nil {
		return EstimatedCustomerChargeResult{}, err
	}
	if len(plan.form) == 0 && len(plan.dropped) == 0 {
		// 只结了差额：调整落下时已重算过，不必再按包裹选料。
		return handler.conclude(ctx, key, conclusion)
	}
	return handler.concludeAndNotice(ctx, command.TenantID, record.Request.Parcel(), key, conclusion)
}

// formPortion 形成归到一个费用项目的那一笔预估。合计为零时第一个返回值为真；答不出时第二个非空，调用方照答。
func (handler *FormEstimatedCustomerChargeHandler) formPortion(
	ctx context.Context,
	command FormEstimatedCustomerChargeCommand,
	charge domain.CustomerChargeID,
	feeItem domain.FeeItemReference,
	feeItemOf map[string]domain.FeeItemReference,
	occurredAt time.Time,
) (bool, *EstimatedCustomerChargeResult, error) {
	formed, err := handler.deps.Charges.Handle(ctx, FormSellCustomerChargeCommand{
		TenantID:   command.TenantID,
		Charge:     charge.String(),
		FeeItem:    feeItem.String(),
		FeeItemOf:  feeItemOf,
		Evaluation: command.Evaluation.Evaluation.String(),
		FormedAt:   handler.deps.Clock.Now(),
		// 计价基准时点就是责任起点或终局的生效时点（ADR-0190 决定二），即这笔费用的来源发生时点。
		SourceOccurredAt: occurredAt,
	})
	if err != nil {
		return false, nil, err
	}
	switch formed.Outcome() {
	case SellChargeFormed, SellChargeAlreadyFormed:
		return false, nil, nil
	case SellChargeZeroTotal:
		return true, nil, nil
	case SellChargeUndecided:
		undecided := undecidedEstimatedCharge(SellChargeFormationUndecided, fmt.Errorf("sell charge formation: %s", formed.UndecidedReason()))
		return false, &undecided, nil
	default:
		return false, nil, fmt.Errorf("%w: %s", ErrUnexpectedSellChargeFormation, formed.Outcome())
	}
}

// divideByFeeItem 把全部费用代码经映射册映到费用项目，再把评价按项目拆开，每个项目一份。任一代码没登记、没有费用行，或拆不开
// （见 domain.SplitByFeeItem），第三个返回值为假——拿价格代码当费用项目，是在替租户登映射。
func (handler *FormEstimatedCustomerChargeHandler) divideByFeeItem(
	ctx context.Context,
	tenant domain.TenantID,
	adoption ports.SellEvaluationAdoption,
) ([]domain.FeeItemPortion, map[string]domain.FeeItemReference, bool, error) {
	itemOf := map[string]domain.FeeItemReference{}
	for _, line := range adoption.ChargeLines {
		code := line.Code.String()
		if _, asked := itemOf[code]; asked {
			continue
		}
		mapping, found, err := handler.deps.Mappings.FindFeeItemMapping(ctx, tenant, line.Code)
		if err != nil {
			return nil, nil, false, err
		}
		if !found {
			return nil, nil, false, nil
		}
		itemOf[code] = mapping.FeeItem()
	}
	portions, divided := domain.SplitByFeeItem(adoption.ChargeLines, itemOf, adoption.OriginalMinor, adoption.SettlementMinor)
	return portions, itemOf, divided, nil
}

// pendingJudgmentCauseOf 取读口分出的那一格待判断；读口没分（零值）或交来的不是待判断的一格，落笼统那一格（理由在
// domain.EvaluationStopCause.PendingJudgmentOfEvaluation 头注）。BUY 那一路同用。
func pendingJudgmentCauseOf(cause domain.EvaluationStopCause) domain.EvaluationStopCause {
	if cause.PendingJudgmentOfEvaluation() {
		return cause
	}
	return domain.StopEvaluationPendingJudgment
}

// stop 记一个停因作结论，状态格由停因推出。问到过的来源各自的那一格随结论记下。
func (handler *FormEstimatedCustomerChargeHandler) stop(
	ctx context.Context,
	key ports.SellEvaluationRequestKey,
	cause domain.EvaluationStopCause,
	trail []ports.SellPriceSourceStep,
) (EstimatedCustomerChargeResult, error) {
	conclusion, err := domain.NewStoppedSellEvaluationRequestConclusion(cause, handler.deps.Clock.Now())
	if err != nil {
		return EstimatedCustomerChargeResult{}, err
	}
	conclusion, err = conclusionWithSourceStops(conclusion, trail, cause)
	if err != nil {
		return EstimatedCustomerChargeResult{}, err
	}
	return handler.conclude(ctx, key, conclusion)
}

func usedSellPriceScope(value string) (domain.EstimatePricingScope, error) {
	if value == "" {
		return domain.EstimatePricingScope{}, nil
	}
	scope, err := domain.NewEstimatePricingScope(value)
	if err != nil {
		return domain.EstimatePricingScope{}, fmt.Errorf("sell evaluation pricing scope: %w", err)
	}
	return scope, nil
}

// concludeAndNotice 先记结论，结论落定后再按这件包裹选料。结论还没记成已形成时，费用对不上包裹，选料会看成没有客户侧。
func (handler *FormEstimatedCustomerChargeHandler) concludeAndNotice(
	ctx context.Context,
	tenant domain.TenantID,
	parcel domain.ParcelReference,
	key ports.SellEvaluationRequestKey,
	conclusion domain.SellEvaluationRequestConclusion,
) (EstimatedCustomerChargeResult, error) {
	result, err := handler.conclude(ctx, key, conclusion)
	if err != nil || result.Outcome() != EstimatedCustomerChargeConcluded || handler.direct == nil {
		return result, err
	}
	if err := handler.direct.AfterParcel(ctx, tenant, parcel); err != nil {
		return EstimatedCustomerChargeResult{}, err
	}
	return result, nil
}

// conclude 在请求册上记结论。另有结论不覆盖，作错误整笔回滚——见 ErrSellEvaluationRequestConcludedOtherwise。
func (handler *FormEstimatedCustomerChargeHandler) conclude(
	ctx context.Context,
	key ports.SellEvaluationRequestKey,
	conclusion domain.SellEvaluationRequestConclusion,
) (EstimatedCustomerChargeResult, error) {
	effect, err := handler.deps.Conclusions.RecordConclusion(ctx, key, conclusion)
	if err != nil {
		return undecidedEstimatedCharge(SellEvaluationRequestRegisterUnavailable, err), nil
	}
	charge, _ := conclusion.FormedCharge()
	stopCause, _ := conclusion.StopCause()
	switch effect {
	case ports.SellEvaluationRequestConcluded, ports.SellEvaluationRequestConclusionReplayed:
		return EstimatedCustomerChargeResult{
			outcome:   EstimatedCustomerChargeConcluded,
			state:     conclusion.State(),
			charge:    charge,
			stopCause: stopCause,
		}, nil
	case ports.SellEvaluationRequestConcludedOtherwise:
		return EstimatedCustomerChargeResult{}, fmt.Errorf("%w: request %s, wanted %s", ErrSellEvaluationRequestConcludedOtherwise, key.Request, conclusion.State())
	default:
		return EstimatedCustomerChargeResult{}, fmt.Errorf("%w: %d", ErrUnexpectedSellRequestConclusionEffect, effect)
	}
}

func undecidedEstimatedCharge(reason EstimatedCustomerChargeUndecidedReason, cause error) EstimatedCustomerChargeResult {
	return EstimatedCustomerChargeResult{outcome: EstimatedCustomerChargeUndecided, reason: reason, cause: cause}
}

// formShipmentCharge 把一份回指委托级请求的评价收成客户费用。主体是委托：费用标识从那份请求派生，不改包裹费用的主键。
// 不走包裹的确认跟进，也不按件派生直接成本——成员变化不在这里重算。
func (handler *FormEstimatedCustomerChargeHandler) formShipmentCharge(
	ctx context.Context,
	command FormEstimatedCustomerChargeCommand,
) (EstimatedCustomerChargeResult, error) {
	adoption := command.Evaluation
	requestID, err := domain.NewShipmentSellEvaluationRequestID(adoption.Request.String())
	if err != nil {
		return EstimatedCustomerChargeResult{}, fmt.Errorf("%w: request %s", ErrSellEvaluationRequestMissing, adoption.Request)
	}
	key := ports.ShipmentSellEvaluationRequestKey{TenantID: command.TenantID, Request: requestID}
	record, found, err := handler.shipmentRequests.FindByID(ctx, key)
	if err != nil {
		return undecidedEstimatedCharge(SellEvaluationRequestViewUnavailable, err), nil
	}
	if !found {
		return EstimatedCustomerChargeResult{}, fmt.Errorf("%w: request %s", ErrSellEvaluationRequestMissing, adoption.Request)
	}
	if record.State != domain.SellRequestSubmitted {
		return EstimatedCustomerChargeResult{
			outcome:   EstimatedCustomerChargeAlreadyConcluded,
			state:     record.State,
			charge:    record.FormedCharge,
			stopCause: record.StopCause,
		}, nil
	}
	switch adoption.Outcome {
	case ports.SellEvaluationCompleted:
	case ports.SellEvaluationPending:
		return handler.concludeShipment(ctx, key, pendingJudgmentCauseOf(adoption.PendingCause))
	case ports.SellEvaluationAmountUndeclared:
		return handler.concludeShipment(ctx, key, domain.StopAmountRoundingUndeclared)
	case ports.SellEvaluationUnratable:
		return handler.concludeShipment(ctx, key, domain.StopEvaluationUnratable)
	case ports.SellEvaluationConflict:
		return handler.concludeShipment(ctx, key, domain.StopEvaluationConflict)
	case ports.SellEvaluationNotFormed:
		return handler.concludeShipment(ctx, key, domain.StopEvaluationFailed)
	default:
		return EstimatedCustomerChargeResult{}, fmt.Errorf("%w: %d", ErrUnexpectedSellEvaluationOutcome, adoption.Outcome)
	}
	if adoption.SettlementCurrency != record.Request.SettlementCurrency() {
		return EstimatedCustomerChargeResult{}, fmt.Errorf("%w: request %s wants %s, evaluation %s carries %s",
			ErrSellEvaluationCurrencyMismatch, adoption.Request, record.Request.SettlementCurrency(), adoption.Evaluation, adoption.SettlementCurrency)
	}
	portions, feeItemOf, divided, err := handler.divideByFeeItem(ctx, command.TenantID, adoption)
	if err != nil {
		return undecidedEstimatedCharge(FeeItemMappingViewUnavailable, err), nil
	}
	if !divided {
		return handler.concludeShipment(ctx, key, domain.StopFeeItemMappingIncomplete)
	}
	charges := make([]domain.CustomerChargeID, 0, len(portions))
	for index, portion := range portions {
		charge := record.Request.EstimatedCustomerChargeIDAt(index + 1)
		zero, undecided, err := handler.formPortion(ctx, command, charge, portion.FeeItem, feeItemOf, record.Request.PricingBasisAt())
		if err != nil {
			return EstimatedCustomerChargeResult{}, err
		}
		if undecided != nil {
			return *undecided, nil
		}
		if zero {
			return handler.recordShipmentConclusion(ctx, key, domain.NewZeroTotalSellEvaluationRequestConclusion())
		}
		charges = append(charges, charge)
	}
	conclusion, err := domain.NewFormedSellEvaluationRequestConclusion(charges[0], charges[1:]...)
	if err != nil {
		return EstimatedCustomerChargeResult{}, err
	}
	return handler.recordShipmentConclusion(ctx, key, conclusion)
}

func (handler *FormEstimatedCustomerChargeHandler) concludeShipment(
	ctx context.Context,
	key ports.ShipmentSellEvaluationRequestKey,
	cause domain.EvaluationStopCause,
) (EstimatedCustomerChargeResult, error) {
	conclusion, err := domain.NewStoppedSellEvaluationRequestConclusion(cause, handler.deps.Clock.Now())
	if err != nil {
		return EstimatedCustomerChargeResult{}, err
	}
	return handler.recordShipmentConclusion(ctx, key, conclusion)
}

func (handler *FormEstimatedCustomerChargeHandler) recordShipmentConclusion(
	ctx context.Context,
	key ports.ShipmentSellEvaluationRequestKey,
	conclusion domain.SellEvaluationRequestConclusion,
) (EstimatedCustomerChargeResult, error) {
	effect, err := handler.shipmentRequests.RecordConclusion(ctx, key, conclusion)
	if err != nil {
		return undecidedEstimatedCharge(SellEvaluationRequestRegisterUnavailable, err), nil
	}
	charge, _ := conclusion.FormedCharge()
	stopCause, _ := conclusion.StopCause()
	switch effect {
	case ports.SellEvaluationRequestConcluded, ports.SellEvaluationRequestConclusionReplayed:
		return EstimatedCustomerChargeResult{
			outcome:   EstimatedCustomerChargeConcluded,
			state:     conclusion.State(),
			charge:    charge,
			stopCause: stopCause,
		}, nil
	case ports.SellEvaluationRequestConcludedOtherwise:
		return EstimatedCustomerChargeResult{}, fmt.Errorf("%w: request %s, wanted %s", ErrSellEvaluationRequestConcludedOtherwise, key.Request, conclusion.State())
	default:
		return EstimatedCustomerChargeResult{}, fmt.Errorf("%w: %d", ErrUnexpectedSellRequestConclusionEffect, effect)
	}
}
