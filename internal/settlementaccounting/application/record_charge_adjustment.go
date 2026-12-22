// record_charge_adjustment.go 是普通客户费用调整的**唯一创建用例**（UC-SA-002，CONTEXT
// 「调整类型与唯一所有权」表：计价纠错与商业让利归本用例）。赔付与索赔退款归 UC-SA-007、
// 供应商账单贷项归 UC-SA-004、代垫回收调整归 UC-SA-001，各有自己的册与用例。
//
// 本文件是包内唯一够得着 ports.ChargeAdjustmentStore 的地方，由
// internal/architecture 的 TestOnlyTheOwningUseCaseReachesTheChargeAdjustmentRegister
// 守着——种类封闭集只管「册上表达得出什么」，管不了「包里谁写它」，而 CONTEXT 那张表
// 通篇讲的是后者（ADR-0087 决定二）。
package application

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// RecordChargeAdjustmentOutcome 是一次调整登记的应用处理结果。`费用未确认`是专格——
// 答案已知（等费用确认后再来），既不是拒绝也不是未决（ADR-0029 按恢复动作分格）。
type RecordChargeAdjustmentOutcome uint8

const (
	RecordChargeAdjustmentOutcomeInvalid RecordChargeAdjustmentOutcome = iota
	ChargeAdjustmentRecordedOutcome
	ChargeAdjustmentReplayedOutcome
	AdjustmentChargeNotConfirmed
	AdjustmentNotAccepted
	AdjustmentUndecided
	// ChargeAdjustmentConflict：同一个调整标识下登的是另一笔内容（另一笔费用、种类、方向或金额）。不当重放交回——只看答复
	// 名字的调用方会以为这次的金额落了。
	ChargeAdjustmentConflict
	// AdjustmentExceedsCharge：这笔贷项落下之后，费用连同它的全部调整会成负数。一笔让利最多让到零。
	AdjustmentExceedsCharge
)

func (outcome RecordChargeAdjustmentOutcome) String() string {
	switch outcome {
	case ChargeAdjustmentRecordedOutcome:
		return "ADJUSTMENT_RECORDED"
	case ChargeAdjustmentReplayedOutcome:
		return "ALREADY_RECORDED"
	case AdjustmentChargeNotConfirmed:
		return "CHARGE_NOT_CONFIRMED"
	case AdjustmentNotAccepted:
		return "SOURCE_NOT_ACCEPTED"
	case ChargeAdjustmentConflict:
		return "ADJUSTMENT_CONFLICT"
	case AdjustmentExceedsCharge:
		return "ADJUSTMENT_EXCEEDS_CHARGE"
	case AdjustmentUndecided:
		return "ADJUSTMENT_UNDECIDED"
	default:
		return ""
	}
}

// AdjustmentUndecidedReason 指名登记停在哪一步等谁。
type AdjustmentUndecidedReason uint8

const (
	AdjustmentUndecidedReasonNone AdjustmentUndecidedReason = iota
	AdjustmentChargeStoreUnavailable
	AdjustmentRegisterUnavailable
)

func (reason AdjustmentUndecidedReason) String() string {
	switch reason {
	case AdjustmentChargeStoreUnavailable:
		return "CHARGE_STORE_UNAVAILABLE"
	case AdjustmentRegisterUnavailable:
		return "ADJUSTMENT_REGISTER_UNAVAILABLE"
	default:
		return ""
	}
}

// RecordChargeAdjustmentCommand 指名要对哪笔费用追加哪一笔调整。种类与依据分格由领域
// 的形成门判（纠错必挂新评价、让利必挂商业授权，有此无彼）；形成时点由时钟给出，不由
// 调用方声称——「差异在哪个页面、账期或流程中被发现」不决定调整何时形成。
type RecordChargeAdjustmentCommand struct {
	TenantID           domain.TenantID
	AdjustmentID       string
	ChargeID           string
	Kind               domain.AdjustmentKind
	Direction          domain.AdjustmentDirection
	Evaluation         string
	Authorization      string
	OriginalCurrency   string
	OriginalMinor      int64
	SettlementCurrency string
	SettlementMinor    int64
	Conversion         string
}

type RecordChargeAdjustmentResult struct {
	outcome       RecordChargeAdjustmentOutcome
	reason        AdjustmentUndecidedReason
	adjustment    domain.ChargeAdjustment
	hasAdjustment bool
	continuation  string
	// cause 与 field 只随`未受理`：哪一格不成立、为什么，给提交的人改单用。管理台原样示出，不据此分支。
	cause string
	field string
}

func (result RecordChargeAdjustmentResult) Outcome() RecordChargeAdjustmentOutcome {
	return result.outcome
}

// NotAcceptedCause 与 NotAcceptedField 只随`未受理`在场：前者一句中文原因，后者是请求里不成立的那一格（单格之过才有）。
func (result RecordChargeAdjustmentResult) NotAcceptedCause() string { return result.cause }
func (result RecordChargeAdjustmentResult) NotAcceptedField() string { return result.field }

func adjustmentNotAccepted(cause, field string) RecordChargeAdjustmentResult {
	return RecordChargeAdjustmentResult{outcome: AdjustmentNotAccepted, cause: cause, field: field}
}

// adjustmentRefusal 是形成那一步拒收时说给提交的人的那一句与那一格。
type adjustmentRefusal struct{ cause, field string }

func (refusal adjustmentRefusal) Error() string { return refusal.cause }

// UndecidedReason 只在`未决`时非零。
func (result RecordChargeAdjustmentResult) UndecidedReason() AdjustmentUndecidedReason {
	return result.reason
}

func (result RecordChargeAdjustmentResult) Adjustment() (domain.ChargeAdjustment, bool) {
	return result.adjustment, result.hasAdjustment
}

func (result RecordChargeAdjustmentResult) ContinuationReference() string {
	return result.continuation
}

type RecordChargeAdjustmentDeps struct {
	Charges     ports.CustomerChargeStore
	Adjustments ports.ChargeAdjustmentStore
	Clock       ports.Clock
	// Balances 与 Books 让调整落下之后重算客户作用域的已确认未结（与费用确认调用的是同一个函数）。生产装配必给；
	// 不给时不重算，只供不关心余额的单元测试用。
	Balances ports.OperationalBalanceAdvance
	Books    ports.CustomerReceiptBooks
	// PositionRaised 理由同 MapExternalFundsDeps 那一格：往下调的调整让可用余额变多时同事务交信。可空。
	PositionRaised ports.OperationalPositionRaisedHandoff
	// FinalOutcomes 答这笔费用此刻按哪份终局、按几成收。生产装配必给：计价纠错落下之后要把按终局计收的差额一并重算。
	FinalOutcomes ports.FinalOutcomeStandingView
}

type RecordChargeAdjustmentHandler struct {
	deps RecordChargeAdjustmentDeps
}

func NewRecordChargeAdjustmentHandler(deps RecordChargeAdjustmentDeps) *RecordChargeAdjustmentHandler {
	return &RecordChargeAdjustmentHandler{deps: deps}
}

// Handle 追加一笔调整：找回费用 → 未确认停专格 → 领域形成门 → 登记（同标识重放读回
// 原件不改写）。原费用一律不改——CONTEXT「原确认费用仍保留」，本编排连费用的写口都不碰。
func (handler *RecordChargeAdjustmentHandler) Handle(
	ctx context.Context,
	command RecordChargeAdjustmentCommand,
) (RecordChargeAdjustmentResult, error) {
	if strings.TrimSpace(command.TenantID.String()) == "" {
		return adjustmentNotAccepted("请求没带租户", ""), nil
	}
	adjustmentID, err := domain.NewChargeAdjustmentID(command.AdjustmentID)
	if err != nil {
		return adjustmentNotAccepted("没填调整标识", "adjustment"), nil
	}
	chargeID, err := domain.NewCustomerChargeID(command.ChargeID)
	if err != nil {
		return adjustmentNotAccepted("没填要调整的费用", "charge"), nil
	}
	key := ports.ChargeAdjustmentKey{TenantID: command.TenantID, Adjustment: adjustmentID}

	charge, found, err := handler.deps.Charges.FindByID(ctx, command.TenantID, chargeID)
	if err != nil {
		return RecordChargeAdjustmentResult{
			outcome:      AdjustmentUndecided,
			reason:       AdjustmentChargeStoreUnavailable,
			continuation: adjustmentContinuation("CHARGE_STORE_UNAVAILABLE", command.AdjustmentID),
		}, nil
	}
	if !found {
		// 指名了不存在的费用：提交矛盾，改单重来。
		return adjustmentNotAccepted("册上没有这笔费用："+command.ChargeID, "charge"), nil
	}
	if charge.Stage() != domain.ChargeConfirmed {
		// 调预估或暂估不是调整，是重新预估——CONTEXT 的调整明细只挂在已确认费用上。
		return RecordChargeAdjustmentResult{
			outcome:      AdjustmentChargeNotConfirmed,
			continuation: adjustmentContinuation("CHARGE_NOT_CONFIRMED", command.AdjustmentID, command.ChargeID),
		}, nil
	}

	adjustment, err := handler.form(command, adjustmentID, chargeID)
	if err != nil {
		return adjustmentFormRefused(err), nil
	}
	chargeCurrency, chargeMinor := charge.SettlementAmount()
	adjustmentCurrency, adjustmentMinor := adjustment.SettlementAmount()
	if adjustmentCurrency != chargeCurrency {
		// 调整进的是费用所在的那个结算作用域：结算币种与费用不同的调整落下之后不进任何余额，登记的人却看到「已登记」。
		return adjustmentNotAccepted("调整的结算币种要与这笔费用的结算币种（"+chargeCurrency.String()+"）相同", "settlementCurrency"), nil
	}

	// 应收方向的费用：先锁它的客户作用域，再读既有调整、落这一笔、重算——同一账户上的调整与确认排成一列，两笔各自
	// 不越界的贷项不会合起来把费用让成负数。
	scope, recompute, err := handler.lockCustomerScope(ctx, command.TenantID, charge)
	if errors.Is(err, errCustomerScopeLockUnavailable) {
		return handler.registerUndecided(command.AdjustmentID), nil
	}
	if err != nil {
		return RecordChargeAdjustmentResult{}, err
	}

	if existing, present, err := handler.deps.Adjustments.FindByKey(ctx, key); err != nil {
		return handler.registerUndecided(command.AdjustmentID), nil
	} else if present {
		return replayOrConflict(existing.Adjustment, adjustment), nil
	}

	recorded, err := handler.deps.Adjustments.ListByCharge(ctx, command.TenantID, chargeID)
	if err != nil {
		return handler.registerUndecided(command.AdjustmentID), nil
	}
	net := chargeMinor + signedAdjustment(adjustment.Direction(), adjustmentMinor)
	adjustments := make([]domain.ChargeAdjustment, 0, len(recorded)+1)
	for _, record := range recorded {
		adjustments = append(adjustments, record.Adjustment)
		if adjustment.Kind() == domain.PricingCorrection && record.Adjustment.Kind() == domain.FinalOutcomeRateAdjustment {
			// 纠错改的是计收基数，按终局计收的那一笔随后照新基数重算，不拿旧的那一笔来拒它。
			continue
		}
		_, minor := record.Adjustment.SettlementAmount()
		net += signedAdjustment(record.Adjustment.Direction(), minor)
	}
	if net < 0 {
		return RecordChargeAdjustmentResult{outcome: AdjustmentExceedsCharge}, nil
	}

	saved, err := handler.deps.Adjustments.Save(ctx, ports.ChargeAdjustmentRecord{
		Key:        key,
		Adjustment: adjustment,
		RecordedAt: handler.deps.Clock.Now(),
	})
	if err != nil {
		return handler.registerUndecided(command.AdjustmentID), nil
	}
	if saved == ports.ChargeAdjustmentAlreadyRecorded {
		// 重复触发返回原结果（CONTEXT 同节）；语义或范围不同的那一笔本就该另起标识。
		existing, present, err := handler.deps.Adjustments.FindByKey(ctx, key)
		if err != nil || !present {
			return handler.registerUndecided(command.AdjustmentID), nil
		}
		return replayOrConflict(existing.Adjustment, adjustment), nil
	}
	if adjustment.Kind() == domain.PricingCorrection {
		if _, err := handler.settleFinalOutcome(ctx, command.TenantID, charge, append(adjustments, adjustment)); err != nil {
			return RecordChargeAdjustmentResult{}, err
		}
	}
	if recompute {
		// 重算失败（账不平、余额没推进）作错误交回：装配点整笔回滚，调整与余额同生同灭。
		if _, err := recomputeCustomerScope(ctx, command.TenantID, scope, handler.deps.Balances, handler.deps.Books, handler.deps.Clock,
			handler.deps.PositionRaised); err != nil {
			return RecordChargeAdjustmentResult{}, fmt.Errorf("record charge adjustment: recompute: %w", err)
		}
	}
	return RecordChargeAdjustmentResult{
		outcome:       ChargeAdjustmentRecordedOutcome,
		adjustment:    adjustment,
		hasAdjustment: true,
	}, nil
}

// SettleFinalOutcome 把一笔已确认费用调到它当前终局该收的数：读此刻的终局与比例，算差额，有差额才记一笔。没到过终局、比例还没登、
// 费用还没确认的都不动。由确认编排与终局变动那一路调用，人工登记口没有这一种。返回错误即调用方整笔回滚。
func (handler *RecordChargeAdjustmentHandler) SettleFinalOutcome(
	ctx context.Context,
	tenant domain.TenantID,
	chargeID domain.CustomerChargeID,
) error {
	charge, found, err := handler.deps.Charges.FindByID(ctx, tenant, chargeID)
	if err != nil {
		return fmt.Errorf("settle final outcome: %w", err)
	}
	if !found || charge.Stage() != domain.ChargeConfirmed {
		return nil
	}
	scope, recompute, err := handler.lockCustomerScope(ctx, tenant, charge)
	if err != nil {
		return fmt.Errorf("settle final outcome: %w", err)
	}
	recorded, err := handler.deps.Adjustments.ListByCharge(ctx, tenant, chargeID)
	if err != nil {
		return fmt.Errorf("settle final outcome: %w", err)
	}
	adjustments := make([]domain.ChargeAdjustment, 0, len(recorded))
	for _, record := range recorded {
		adjustments = append(adjustments, record.Adjustment)
	}
	settled, err := handler.settleFinalOutcome(ctx, tenant, charge, adjustments)
	if err != nil || !settled || !recompute {
		return err
	}
	if _, err := recomputeCustomerScope(ctx, tenant, scope, handler.deps.Balances, handler.deps.Books, handler.deps.Clock,
		handler.deps.PositionRaised); err != nil {
		return fmt.Errorf("settle final outcome: recompute: %w", err)
	}
	return nil
}

// settleFinalOutcome 在调用方已锁住客户作用域时算差额并落一笔，答有没有落。标识由费用与这是第几笔派生。
func (handler *RecordChargeAdjustmentHandler) settleFinalOutcome(
	ctx context.Context,
	tenant domain.TenantID,
	charge domain.CustomerCharge,
	adjustments []domain.ChargeAdjustment,
) (bool, error) {
	if handler.deps.FinalOutcomes == nil {
		return false, nil
	}
	standing, found, err := handler.deps.FinalOutcomes.LoadFinalOutcomeStanding(ctx, tenant, charge.ID(), charge.FeeItem())
	if err != nil {
		return false, fmt.Errorf("settle final outcome: %w", err)
	}
	if !found {
		return false, nil
	}
	difference, err := domain.SettleFinalOutcome(charge, adjustments, standing.RateBps)
	if err != nil || difference == 0 {
		return false, err
	}
	ordinal := 1
	for _, adjustment := range adjustments {
		if adjustment.Kind() == domain.FinalOutcomeRateAdjustment {
			ordinal++
		}
	}
	id, err := domain.NewChargeAdjustmentID("FINAL-" + charge.ID().String() + "-" + strconv.Itoa(ordinal))
	if err != nil {
		return false, err
	}
	now := handler.deps.Clock.Now()
	adjustment, err := domain.FormFinalOutcomeAdjustment(id, charge, standing, difference, now.UTC().Truncate(time.Microsecond))
	if err != nil {
		return false, fmt.Errorf("settle final outcome: %w", err)
	}
	saved, err := handler.deps.Adjustments.Save(ctx, ports.ChargeAdjustmentRecord{
		Key: ports.ChargeAdjustmentKey{TenantID: tenant, Adjustment: id}, Adjustment: adjustment, RecordedAt: now,
	})
	if err != nil {
		return false, fmt.Errorf("settle final outcome: %w", err)
	}
	if saved != ports.ChargeAdjustmentSaved {
		return false, fmt.Errorf("settle final outcome: adjustment %s was already recorded", id)
	}
	return true, nil
}

// errCustomerScopeLockUnavailable 说明客户作用域的锁没取到。它是依赖读写不动，不是提交有错。
var errCustomerScopeLockUnavailable = errors.New("settlement accounting: customer scope lock unavailable")

// lockCustomerScope 给应收方向的费用锁住它的客户作用域。第二个返回值为假：这笔费用不进客户余额，或装配没给余额口，
// 不锁也不重算。同一事务里再锁一次是同一把锁。
func (handler *RecordChargeAdjustmentHandler) lockCustomerScope(
	ctx context.Context,
	tenant domain.TenantID,
	charge domain.CustomerCharge,
) (domain.SettlementScope, bool, error) {
	facts, _ := charge.ConfirmedFacts()
	if facts.Direction != domain.ChargeReceivable || handler.deps.Balances == nil || handler.deps.Books == nil {
		return domain.SettlementScope{}, false, nil
	}
	currency, _ := charge.SettlementAmount()
	scope, err := domain.NewSettlementScope(facts.ResponsibleEntity, facts.SettlementAccount, currency)
	if err != nil {
		return domain.SettlementScope{}, false, fmt.Errorf("record charge adjustment: settlement scope: %w", err)
	}
	if err := handler.deps.Balances.LockOperationalBalanceScope(ctx, tenant, scope); err != nil {
		return domain.SettlementScope{}, false, fmt.Errorf("%w: %w", errCustomerScopeLockUnavailable, err)
	}
	return scope, true, nil
}

// signedAdjustment 把一笔调整折成对费用金额的增减：借项加、贷项减。折法只在领域有一份。
func signedAdjustment(direction domain.AdjustmentDirection, minor int64) int64 {
	return direction.Signed(minor)
}

// replayOrConflict 判同一标识下库里那一份与这次要登的是不是同一笔：费用、种类、方向、依据与两格金额都相同即重放，
// 否则是冲突。两种都交回库里那一份，操作者看得到自己撞上的是什么。形成时刻不比——它是服务端每次给的。
func replayOrConflict(stored, submitted domain.ChargeAdjustment) RecordChargeAdjustmentResult {
	storedEvaluation, _ := stored.Evaluation()
	submittedEvaluation, _ := submitted.Evaluation()
	storedAuthorization, _ := stored.Authorization()
	submittedAuthorization, _ := submitted.Authorization()
	storedOriginalCurrency, storedOriginalMinor := stored.OriginalAmount()
	submittedOriginalCurrency, submittedOriginalMinor := submitted.OriginalAmount()
	storedCurrency, storedMinor := stored.SettlementAmount()
	submittedCurrency, submittedMinor := submitted.SettlementAmount()
	same := stored.Charge() == submitted.Charge() && stored.Kind() == submitted.Kind() && stored.Direction() == submitted.Direction() &&
		storedEvaluation == submittedEvaluation && storedAuthorization == submittedAuthorization &&
		storedOriginalCurrency == submittedOriginalCurrency && storedOriginalMinor == submittedOriginalMinor &&
		storedCurrency == submittedCurrency && storedMinor == submittedMinor
	outcome := ChargeAdjustmentConflict
	if same {
		outcome = ChargeAdjustmentReplayedOutcome
	}
	return RecordChargeAdjustmentResult{outcome: outcome, adjustment: stored, hasAdjustment: true}
}

// form 把命令交给领域的形成门。三个引用各自可缺：缺哪个该拒由种类决定，判据在领域里，
// 这里不预判——预判一次就等于把同一条判据抄成了两份。
func (handler *RecordChargeAdjustmentHandler) form(
	command RecordChargeAdjustmentCommand,
	adjustmentID domain.ChargeAdjustmentID,
	chargeID domain.CustomerChargeID,
) (domain.ChargeAdjustment, error) {
	spec := domain.ChargeAdjustmentSpec{
		ID:        adjustmentID,
		Charge:    chargeID,
		Kind:      command.Kind,
		Direction: command.Direction,
		// 截到微秒：库里的时刻只到微秒，登记的人与随后读回的人该看到同一个形成时刻。
		FormedAt: handler.deps.Clock.Now().UTC().Truncate(time.Microsecond),
	}
	var err error
	if strings.TrimSpace(command.Evaluation) != "" {
		if spec.Evaluation, err = domain.NewSellEvaluationReference(command.Evaluation); err != nil {
			return domain.ChargeAdjustment{}, err
		}
	}
	if strings.TrimSpace(command.Authorization) != "" {
		if spec.Authorization, err = domain.NewCommercialAuthorizationReference(command.Authorization); err != nil {
			return domain.ChargeAdjustment{}, err
		}
	}
	if strings.TrimSpace(command.Conversion) != "" {
		if spec.Conversion, err = domain.NewConversionStepReference(command.Conversion); err != nil {
			return domain.ChargeAdjustment{}, err
		}
	}
	if spec.OriginalCurrency, err = domain.NewCurrencyCode(command.OriginalCurrency); err != nil {
		return domain.ChargeAdjustment{}, adjustmentRefusal{"没填原币币种", "originalCurrency"}
	}
	if spec.SettlementCurrency, err = domain.NewCurrencyCode(command.SettlementCurrency); err != nil {
		return domain.ChargeAdjustment{}, adjustmentRefusal{"没填结算币种", "settlementCurrency"}
	}
	spec.OriginalMinor = command.OriginalMinor
	spec.SettlementMinor = command.SettlementMinor
	return domain.FormChargeAdjustment(spec)
}

// adjustmentFormRefused 把形成那一步的拒收译成给提交的人的那一句。领域的形成门只交回「不成立」与「缺换算依据」两种，
// 前者说的是门上那几条判据本身，不在这里逐条重判——重判一次就等于把同一条判据抄成了两份。
func adjustmentFormRefused(err error) RecordChargeAdjustmentResult {
	var refusal adjustmentRefusal
	switch {
	case errors.As(err, &refusal):
		return adjustmentNotAccepted(refusal.cause, refusal.field)
	case errors.Is(err, domain.ErrConversionStepMissing):
		return adjustmentNotAccepted("原币与结算币种不同，要带换算依据", "conversion")
	default:
		return adjustmentNotAccepted("调整没过形成门：两格金额都要为正；计价纠错只挂新评价、商业让利只挂商业授权；"+
			"同币种时原币金额与结算金额要相等", "")
	}
}

func (handler *RecordChargeAdjustmentHandler) registerUndecided(id string) RecordChargeAdjustmentResult {
	return RecordChargeAdjustmentResult{
		outcome:      AdjustmentUndecided,
		reason:       AdjustmentRegisterUnavailable,
		continuation: adjustmentContinuation("ADJUSTMENT_REGISTER_UNAVAILABLE", id),
	}
}

func adjustmentContinuation(parts ...string) string {
	digest := sha256.Sum256([]byte(strings.Join(parts, "\x00")))
	return "CONT-" + hex.EncodeToString(digest[:8])
}

// ReweighDifferenceOutcome 是已确认费用按新评价结算差额的结果。为零不形成调整。
type ReweighDifferenceOutcome uint8

const (
	ReweighDifferenceOutcomeInvalid ReweighDifferenceOutcome = iota
	ReweighDifferenceNone
	ReweighDifferenceRecorded
	ReweighDifferenceReplayed
	ReweighDifferenceExceedsCharge
	ReweighDifferenceNotAccepted
	ReweighDifferenceUndecided
)

func (outcome ReweighDifferenceOutcome) String() string {
	switch outcome {
	case ReweighDifferenceNone:
		return "NO_DIFFERENCE"
	case ReweighDifferenceRecorded:
		return "ADJUSTMENT_RECORDED"
	case ReweighDifferenceReplayed:
		return "ALREADY_RECORDED"
	case ReweighDifferenceExceedsCharge:
		return "ADJUSTMENT_EXCEEDS_CHARGE"
	case ReweighDifferenceNotAccepted:
		return "SOURCE_NOT_ACCEPTED"
	case ReweighDifferenceUndecided:
		return "ADJUSTMENT_UNDECIDED"
	case ReweighDifferenceOutcomeInvalid:
		return ""
	default:
		return ""
	}
}

// ReweighDifferenceCommand 用新评价的两格金额对一笔已确认费用结算差额。调整标识由评价标识派生，同一份评价重投是同一笔。
// 一份评价按费用项目对几笔费用结差额时，Ordinal 是这笔费用排第几，从 1 数起，第二笔起标识带上它；不给即 1。
type ReweighDifferenceCommand struct {
	TenantID           domain.TenantID
	ChargeID           string
	Evaluation         string
	OriginalCurrency   string
	OriginalMinor      int64
	SettlementCurrency string
	SettlementMinor    int64
	Conversion         string
	Ordinal            int
}

func (command ReweighDifferenceCommand) adjustmentID() string {
	if command.Ordinal <= 1 {
		return "REWEIGH-" + command.Evaluation
	}
	return "REWEIGH-" + command.Evaluation + "-" + strconv.Itoa(command.Ordinal)
}

// SettleReweigh 只经本用例写调整册。差额怎么算归领域的 SettleReweighDifference，这里只编排：读费用、锁客户作用域、
// 读既有调整、交领域算、照结果经 Handle 落一笔。贷项会不会把费用让成负数仍看全部调整，那一道在 Handle 里。
func (handler *RecordChargeAdjustmentHandler) SettleReweigh(
	ctx context.Context,
	command ReweighDifferenceCommand,
) (ReweighDifferenceOutcome, error) {
	_, difference, stopped, err := handler.reweighDifference(ctx, command)
	if err != nil || stopped != ReweighDifferenceOutcomeInvalid {
		return stopped, err
	}
	if !difference.Needed {
		return ReweighDifferenceNone, nil
	}
	return handler.recordReweigh(ctx, command, difference)
}

// ReweighFits 只问不写：这笔差额落下去会不会把费用让成负数。会就答 ReweighDifferenceExceedsCharge，不会答
// ReweighDifferenceNone，读不动或指名有错照 SettleReweigh 的那几格答。几笔费用要一起结清、又不许结到一半停下时，先逐笔问过再写。
func (handler *RecordChargeAdjustmentHandler) ReweighFits(
	ctx context.Context,
	command ReweighDifferenceCommand,
) (ReweighDifferenceOutcome, error) {
	net, difference, stopped, err := handler.reweighDifference(ctx, command)
	if err != nil || stopped != ReweighDifferenceOutcomeInvalid {
		return stopped, err
	}
	if difference.Needed && net+difference.Direction.Signed(difference.SettlementMinor) < 0 {
		return ReweighDifferenceExceedsCharge, nil
	}
	return ReweighDifferenceNone, nil
}

// reweighDifference 锁住客户作用域、读既有调整、算差额，并交回费用连同全部调整的净额（不含按终局计收：它随纠错重算）。停在半路时交回停在哪一格，
// 算得出是 ReweighDifferenceOutcomeInvalid。
func (handler *RecordChargeAdjustmentHandler) reweighDifference(
	ctx context.Context,
	command ReweighDifferenceCommand,
) (int64, domain.ReweighDifference, ReweighDifferenceOutcome, error) {
	none := domain.ReweighDifference{}
	chargeID, err := domain.NewCustomerChargeID(command.ChargeID)
	if err != nil {
		return 0, none, ReweighDifferenceNotAccepted, nil
	}
	charge, found, err := handler.deps.Charges.FindByID(ctx, command.TenantID, chargeID)
	if err != nil {
		return 0, none, ReweighDifferenceUndecided, nil
	}
	if !found || charge.Stage() != domain.ChargeConfirmed {
		return 0, none, ReweighDifferenceNotAccepted, nil
	}
	chargeCurrency, net := charge.SettlementAmount()
	if command.SettlementCurrency != chargeCurrency.String() {
		return 0, none, ReweighDifferenceNotAccepted, nil
	}
	// 读既有调整之前先锁：差额是照读到的净额算的，不排队的话另一笔计价纠错落在读与写之间，差额就算错了。
	if _, _, err := handler.lockCustomerScope(ctx, command.TenantID, charge); errors.Is(err, errCustomerScopeLockUnavailable) {
		return 0, none, ReweighDifferenceUndecided, nil
	} else if err != nil {
		return 0, none, ReweighDifferenceOutcomeInvalid, err
	}
	recorded, err := handler.deps.Adjustments.ListByCharge(ctx, command.TenantID, chargeID)
	if err != nil {
		return 0, none, ReweighDifferenceUndecided, nil
	}
	adjustments := make([]domain.ChargeAdjustment, 0, len(recorded))
	for _, record := range recorded {
		adjustments = append(adjustments, record.Adjustment)
		if record.Adjustment.Kind() == domain.FinalOutcomeRateAdjustment {
			continue
		}
		_, minor := record.Adjustment.SettlementAmount()
		net += signedAdjustment(record.Adjustment.Direction(), minor)
	}
	return net, domain.SettleReweighDifference(charge, adjustments, domain.ReweighEvaluation{
		OriginalCurrency:   command.OriginalCurrency,
		OriginalMinor:      command.OriginalMinor,
		SettlementCurrency: command.SettlementCurrency,
		SettlementMinor:    command.SettlementMinor,
		Conversion:         command.Conversion,
	}), ReweighDifferenceOutcomeInvalid, nil
}

func (handler *RecordChargeAdjustmentHandler) recordReweigh(
	ctx context.Context,
	command ReweighDifferenceCommand,
	difference domain.ReweighDifference,
) (ReweighDifferenceOutcome, error) {
	result, err := handler.Handle(ctx, RecordChargeAdjustmentCommand{
		TenantID:           command.TenantID,
		AdjustmentID:       command.adjustmentID(),
		ChargeID:           command.ChargeID,
		Kind:               domain.PricingCorrection,
		Direction:          difference.Direction,
		Evaluation:         command.Evaluation,
		OriginalCurrency:   difference.OriginalCurrency,
		OriginalMinor:      difference.OriginalMinor,
		SettlementCurrency: command.SettlementCurrency,
		SettlementMinor:    difference.SettlementMinor,
		Conversion:         difference.Conversion,
	})
	if err != nil {
		return ReweighDifferenceOutcomeInvalid, err
	}
	switch result.Outcome() {
	case ChargeAdjustmentRecordedOutcome:
		return ReweighDifferenceRecorded, nil
	case ChargeAdjustmentReplayedOutcome:
		return ReweighDifferenceReplayed, nil
	case AdjustmentExceedsCharge:
		return ReweighDifferenceExceedsCharge, nil
	case AdjustmentUndecided:
		return ReweighDifferenceUndecided, nil
	default:
		return ReweighDifferenceNotAccepted, nil
	}
}
