package application

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// ErrUnexpectedClaimSave 说明索赔结算库交回了封闭集合以外的写入结果。
var ErrUnexpectedClaimSave = errors.New("settlement accounting: unexpected claim settlement save outcome")

// ClaimSettlementOutcome 是追偿金额编排的应用处理结果。金额各层独立不互推（应追偿、认可、到账、核销分层），本编排只造前
// 两层，真实资金归 UC-SA-005。赔给客户的归 ClaimCompensationHandler。
type ClaimSettlementOutcome uint8

const (
	ClaimSettlementOutcomeInvalid ClaimSettlementOutcome = iota
	ReceivableFormed
	ReceivableExisting
	ReceivableConflict
	RecoveryAcknowledged
	AcknowledgementExisting
	AcknowledgementConflict
	ClaimAdjustmentFormed
	ClaimAdjustmentExisting
	ClaimAdjustmentConflict
	ClaimAmountNotFormed
	ClaimNotAccepted
	ClaimUndecided
)

func (outcome ClaimSettlementOutcome) String() string {
	switch outcome {
	case ReceivableFormed:
		return "RECEIVABLE_FORMED"
	case ReceivableExisting:
		return "EXISTING_RECEIVABLE"
	case ReceivableConflict:
		return "RECEIVABLE_CONFLICT"
	case RecoveryAcknowledged:
		return "RECOVERY_ACKNOWLEDGED"
	case AcknowledgementExisting:
		return "EXISTING_ACKNOWLEDGEMENT"
	case AcknowledgementConflict:
		return "ACKNOWLEDGEMENT_CONFLICT"
	case ClaimAdjustmentFormed:
		return "CLAIM_ADJUSTMENT_FORMED"
	case ClaimAdjustmentExisting:
		return "EXISTING_CLAIM_ADJUSTMENT"
	case ClaimAdjustmentConflict:
		return "CLAIM_ADJUSTMENT_CONFLICT"
	case ClaimAmountNotFormed:
		return "CLAIM_AMOUNT_NOT_FORMED"
	case ClaimNotAccepted:
		return "SOURCE_NOT_ACCEPTED"
	case ClaimUndecided:
		return "CLAIM_UNDECIDED"
	default:
		return ""
	}
}

// ClaimUndecidedReason 指名提交停在哪一步等谁。金额规则目录未配置是实例半边的一格
// ——没有规则版本不形成金额，不默认限额。
type ClaimUndecidedReason uint8

const (
	ClaimUndecidedReasonNone ClaimUndecidedReason = iota
	ReceivableStoreUnavailable
	AcknowledgementStoreUnavailable
	ClaimAdjustmentStoreUnavailable
	ClaimRuleViewUnavailable
	ClaimRuleUnconfigured
	ClaimGrammarViewUnavailable
	ClaimGrammarUnconfigured
)

func (reason ClaimUndecidedReason) String() string {
	switch reason {
	case ReceivableStoreUnavailable:
		return "RECEIVABLE_STORE_UNAVAILABLE"
	case AcknowledgementStoreUnavailable:
		return "ACKNOWLEDGEMENT_STORE_UNAVAILABLE"
	case ClaimAdjustmentStoreUnavailable:
		return "CLAIM_ADJUSTMENT_STORE_UNAVAILABLE"
	case ClaimRuleViewUnavailable:
		return "CLAIM_RULE_VIEW_UNAVAILABLE"
	case ClaimRuleUnconfigured:
		return "CLAIM_RULE_UNCONFIGURED"
	case ClaimGrammarViewUnavailable:
		return "CLAIM_GRAMMAR_VIEW_UNAVAILABLE"
	case ClaimGrammarUnconfigured:
		return "CLAIM_GRAMMAR_UNCONFIGURED"
	default:
		return ""
	}
}

// FormReceivableCommand 携带一笔应追偿金额：责任条件满足即可独立形成，不等对方响应
// （AT-SA-149）。
type FormReceivableCommand struct {
	TenantID       domain.TenantID
	Receivable     string
	Matter         string
	Responsibility string
	Counterparty   string
	LegalEntity    string
	Currency       string
	AmountMinor    int64
	FormedAt       time.Time
}

// AcknowledgeCommand 携带一次追偿认可：立场封闭二值（要求补充/审核中/拒绝/无响应
// 没有格），全额认可等额、部分认可小于额（领域把门）。
type AcknowledgeCommand struct {
	TenantID          domain.TenantID
	Acknowledgement   string
	Receivable        string
	Response          string
	Standing          domain.ResponseStanding
	AcknowledgedMinor int64
	AcknowledgedAt    time.Time
}

// AdjustClaimAmountCommand 携带一次追加调整：带原因与新责任依据，不改写原金额
// （AT-SA-152）。
type AdjustClaimAmountCommand struct {
	TenantID    domain.TenantID
	Adjustment  string
	TargetKind  domain.AdjustedAmountKind
	Target      string
	Reason      domain.ClaimAdjustmentReason
	Basis       string
	Direction   domain.AdjustmentDirection
	Currency    string
	AmountMinor int64
	Period      string
	FormedAt    time.Time
}

type ClaimSettlementResult struct {
	outcome         ClaimSettlementOutcome
	reason          ClaimUndecidedReason
	receivable      ports.ReceivableRecord
	acknowledgement ports.AcknowledgementRecord
	adjustment      ports.ClaimAdjustmentRecord
	composition     domain.AmountComposition
	hasComposition  bool
	hasRecord       bool
	continuation    string
	handoff         string
}

func (result ClaimSettlementResult) Outcome() ClaimSettlementOutcome {
	return result.outcome
}

// UndecidedReason 只在`未决`时非零。
func (result ClaimSettlementResult) UndecidedReason() ClaimUndecidedReason {
	return result.reason
}

func (result ClaimSettlementResult) Receivable() (ports.ReceivableRecord, bool) {
	return result.receivable, result.hasRecord && result.receivable.Key.Receivable.String() != ""
}

func (result ClaimSettlementResult) Acknowledgement() (ports.AcknowledgementRecord, bool) {
	return result.acknowledgement, result.hasRecord && result.acknowledgement.Key.Acknowledgement.String() != ""
}

func (result ClaimSettlementResult) Adjustment() (ports.ClaimAdjustmentRecord, bool) {
	return result.adjustment, result.hasRecord && result.adjustment.Key.Adjustment.String() != ""
}

func (result ClaimSettlementResult) Composition() (domain.AmountComposition, bool) {
	return result.composition, result.hasComposition
}

func (result ClaimSettlementResult) ContinuationReference() string {
	return result.continuation
}

// ClaimHandoffReference 非空说明记录已提交但意图还没交出去，重放会重发同一份。
func (result ClaimSettlementResult) ClaimHandoffReference() string {
	return result.handoff
}

type SettleClaimAmountsDeps struct {
	Receivables      ports.RecoveryReceivableStore
	Acknowledgements ports.RecoveryAcknowledgementStore
	Adjustments      ports.ClaimAmountAdjustmentStore
	Rules            ports.ClaimAmountRuleView
	Grammar          ports.AmountGrammarView
	Downstream       ports.ClaimSettlementHandoff
	Clock            ports.Clock
}

type SettleClaimAmountsHandler struct {
	deps SettleClaimAmountsDeps
}

func NewSettleClaimAmountsHandler(deps SettleClaimAmountsDeps) *SettleClaimAmountsHandler {
	return &SettleClaimAmountsHandler{deps: deps}
}

// FormReceivable 形成一笔应追偿：责任条件满足即可独立形成（不等对方响应，AT-SA-149），
// 规则版本由视图核对；意图交追偿链。
func (handler *SettleClaimAmountsHandler) FormReceivable(
	ctx context.Context,
	command FormReceivableCommand,
) (ClaimSettlementResult, error) {
	receivableID, err := domain.NewRecoveryReceivableID(command.Receivable)
	if err != nil {
		return ClaimSettlementResult{outcome: ClaimNotAccepted}, nil
	}
	responsibility, err := domain.NewResponsibilityConclusionReference(command.Responsibility)
	if err != nil {
		return ClaimSettlementResult{outcome: ClaimNotAccepted}, nil
	}

	rule, configured, err := handler.deps.Rules.LoadClaimAmountRule(ctx, command.TenantID, responsibility)
	if err != nil {
		return claimUndecided(ClaimRuleViewUnavailable, command.Receivable), nil
	}
	if !configured {
		return claimUndecided(ClaimRuleUnconfigured, command.Receivable), nil
	}
	composition, stop, err := composeRegisteredAmount(
		ctx, handler.deps.Grammar, command.TenantID, domain.AmountGrammarClaimRule, rule.String(), command.AmountMinor)
	if err != nil {
		return ClaimSettlementResult{}, err
	}
	if stopped, ok := claimGrammarStop(stop, composition, command.Receivable); ok {
		return stopped, nil
	}

	formed := command
	formed.AmountMinor = composition.AmountMinor()
	receivable, err := receivableFrom(formed, receivableID, responsibility, rule)
	if err != nil {
		return ClaimSettlementResult{outcome: ClaimNotAccepted}, nil
	}

	key := ports.ReceivableKey{TenantID: command.TenantID, Receivable: receivableID}
	digest := receivableDigest(command)
	existing, found, err := handler.deps.Receivables.FindByKey(ctx, key)
	if err != nil {
		return claimUndecided(ReceivableStoreUnavailable, command.Receivable), nil
	}
	if found {
		switch domain.CompareStoredDigest(existing.ContentDigest, digest, unversionedReceivableDigest(command)) {
		case domain.DifferentPayload:
			return ClaimSettlementResult{outcome: ReceivableConflict}, nil
		case domain.UnknownPayloadShape:
			return claimUndecided(ReceivableStoreUnavailable, command.Receivable), nil
		}
		// 重放也再交一次：首次投递失败时留给调用方的就是「重放这条命令」，信封标识由应追偿认领，再交是同一份。
		return ClaimSettlementResult{
			outcome: ReceivableExisting, receivable: existing, hasRecord: true,
			handoff: handler.handOff(ctx, ports.ClaimSettlementIntent{Receivable: existing}, command.Receivable),
		}, nil
	}

	record := ports.ReceivableRecord{Key: key, ContentDigest: digest, Receivable: receivable, RecordedAt: handler.deps.Clock.Now()}
	saved, err := handler.deps.Receivables.Save(ctx, record)
	if err != nil {
		return claimUndecided(ReceivableStoreUnavailable, command.Receivable), nil
	}
	switch saved {
	case ports.ReceivableSaved:
		result := ClaimSettlementResult{
			outcome: ReceivableFormed, receivable: record, hasRecord: true,
			composition: composition, hasComposition: true,
		}
		result.handoff = handler.handOff(ctx, ports.ClaimSettlementIntent{Receivable: record}, command.Receivable)
		return result, nil
	case ports.ReceivableAlreadyFormed:
		winner, found, err := handler.deps.Receivables.FindByKey(ctx, key)
		if err != nil || !found {
			return claimUndecided(ReceivableStoreUnavailable, command.Receivable), nil
		}
		return ClaimSettlementResult{outcome: ReceivableExisting, receivable: winner, hasRecord: true}, nil
	default:
		return ClaimSettlementResult{}, fmt.Errorf("%w: %d", ErrUnexpectedClaimSave, saved)
	}
}

// Acknowledge 登记一次追偿认可：认可依附既有应追偿（无中生有拒），立场封闭二值与
// 额度关系由 AcknowledgeRecovery 把门；认可≠到账（真实资金归 UC-SA-005）。
func (handler *SettleClaimAmountsHandler) Acknowledge(
	ctx context.Context,
	command AcknowledgeCommand,
) (ClaimSettlementResult, error) {
	acknowledgementID, err := domain.NewAcknowledgementID(command.Acknowledgement)
	if err != nil {
		return ClaimSettlementResult{outcome: ClaimNotAccepted}, nil
	}
	receivableID, err := domain.NewRecoveryReceivableID(command.Receivable)
	if err != nil {
		return ClaimSettlementResult{outcome: ClaimNotAccepted}, nil
	}
	response, err := domain.NewCounterpartyResponseReference(command.Response)
	if err != nil {
		return ClaimSettlementResult{outcome: ClaimNotAccepted}, nil
	}

	receivableRecord, found, err := handler.deps.Receivables.FindByKey(ctx,
		ports.ReceivableKey{TenantID: command.TenantID, Receivable: receivableID})
	if err != nil {
		return claimUndecided(ReceivableStoreUnavailable, command.Receivable), nil
	}
	if !found {
		// 没有应追偿就没有可认可的范围。
		return ClaimSettlementResult{outcome: ClaimNotAccepted}, nil
	}

	acknowledgement, err := domain.AcknowledgeRecovery(
		receivableRecord.Receivable, acknowledgementID, response,
		command.Standing, command.AcknowledgedMinor, command.AcknowledgedAt)
	if err != nil {
		return ClaimSettlementResult{outcome: ClaimNotAccepted}, nil
	}

	key := ports.AcknowledgementKey{TenantID: command.TenantID, Acknowledgement: acknowledgementID}
	digest := acknowledgeDigest(command)
	existing, recorded, err := handler.deps.Acknowledgements.FindByKey(ctx, key)
	if err != nil {
		return claimUndecided(AcknowledgementStoreUnavailable, command.Acknowledgement), nil
	}
	if recorded {
		switch domain.CompareStoredDigest(existing.ContentDigest, digest, unversionedAcknowledgeDigest(command)) {
		case domain.DifferentPayload:
			return ClaimSettlementResult{outcome: AcknowledgementConflict}, nil
		case domain.UnknownPayloadShape:
			return claimUndecided(AcknowledgementStoreUnavailable, command.Acknowledgement), nil
		}
		return ClaimSettlementResult{outcome: AcknowledgementExisting, acknowledgement: existing, hasRecord: true}, nil
	}

	record := ports.AcknowledgementRecord{Key: key, ContentDigest: digest, Acknowledgement: acknowledgement, RecordedAt: handler.deps.Clock.Now()}
	saved, err := handler.deps.Acknowledgements.Save(ctx, record)
	if err != nil {
		return claimUndecided(AcknowledgementStoreUnavailable, command.Acknowledgement), nil
	}
	switch saved {
	case ports.AcknowledgementSaved:
		result := ClaimSettlementResult{outcome: RecoveryAcknowledged, acknowledgement: record, hasRecord: true}
		result.handoff = handler.handOff(ctx, ports.ClaimSettlementIntent{Acknowledgement: record}, command.Acknowledgement)
		return result, nil
	case ports.AcknowledgementAlreadyRecorded:
		winner, found, err := handler.deps.Acknowledgements.FindByKey(ctx, key)
		if err != nil || !found {
			return claimUndecided(AcknowledgementStoreUnavailable, command.Acknowledgement), nil
		}
		return ClaimSettlementResult{outcome: AcknowledgementExisting, acknowledgement: winner, hasRecord: true}, nil
	default:
		return ClaimSettlementResult{}, fmt.Errorf("%w: %d", ErrUnexpectedClaimSave, saved)
	}
}

// Adjust 形成一次追加调整：目标按类别在各自库核对存在（无中生有拒），带原因与新责任
// 依据不改写原金额（AT-SA-152）；意图随调整交下游。
func (handler *SettleClaimAmountsHandler) Adjust(
	ctx context.Context,
	command AdjustClaimAmountCommand,
) (ClaimSettlementResult, error) {
	adjustment, err := adjustmentSpecFrom(command)
	if err != nil {
		return ClaimSettlementResult{outcome: ClaimNotAccepted}, nil
	}

	targetExists, undecided := handler.targetExists(ctx, command)
	if undecided != nil {
		return *undecided, nil
	}
	if !targetExists {
		// 调整不出无中生有的金额：目标金额必须已经存在。
		return ClaimSettlementResult{outcome: ClaimNotAccepted}, nil
	}

	key := ports.ClaimAdjustmentKey{TenantID: command.TenantID, Adjustment: adjustment.ID()}
	digest := claimAdjustDigest(command)
	existing, found, err := handler.deps.Adjustments.FindByKey(ctx, key)
	if err != nil {
		return claimUndecided(ClaimAdjustmentStoreUnavailable, command.Adjustment), nil
	}
	if found {
		switch domain.CompareStoredDigest(existing.ContentDigest, digest, unversionedClaimAdjustDigest(command)) {
		case domain.DifferentPayload:
			return ClaimSettlementResult{outcome: ClaimAdjustmentConflict}, nil
		case domain.UnknownPayloadShape:
			return claimUndecided(ClaimAdjustmentStoreUnavailable, command.Adjustment), nil
		}
		return ClaimSettlementResult{outcome: ClaimAdjustmentExisting, adjustment: existing, hasRecord: true}, nil
	}

	record := ports.ClaimAdjustmentRecord{Key: key, ContentDigest: digest, Adjustment: adjustment, RecordedAt: handler.deps.Clock.Now()}
	saved, err := handler.deps.Adjustments.Save(ctx, record)
	if err != nil {
		return claimUndecided(ClaimAdjustmentStoreUnavailable, command.Adjustment), nil
	}
	switch saved {
	case ports.ClaimAdjustmentSaved:
		result := ClaimSettlementResult{outcome: ClaimAdjustmentFormed, adjustment: record, hasRecord: true}
		result.handoff = handler.handOff(ctx, ports.ClaimSettlementIntent{Adjustment: record}, command.Adjustment)
		return result, nil
	case ports.ClaimAdjustmentAlreadyFormed:
		winner, found, err := handler.deps.Adjustments.FindByKey(ctx, key)
		if err != nil || !found {
			return claimUndecided(ClaimAdjustmentStoreUnavailable, command.Adjustment), nil
		}
		return ClaimSettlementResult{outcome: ClaimAdjustmentExisting, adjustment: winner, hasRecord: true}, nil
	default:
		return ClaimSettlementResult{}, fmt.Errorf("%w: %d", ErrUnexpectedClaimSave, saved)
	}
}

// targetExists 按目标类别在各自库核对目标金额存在。
func (handler *SettleClaimAmountsHandler) targetExists(
	ctx context.Context,
	command AdjustClaimAmountCommand,
) (bool, *ClaimSettlementResult) {
	switch command.TargetKind {
	case domain.AdjustsRecoveryReceivable:
		receivableID, err := domain.NewRecoveryReceivableID(command.Target)
		if err != nil {
			return false, nil
		}
		_, found, err := handler.deps.Receivables.FindByKey(ctx, ports.ReceivableKey{TenantID: command.TenantID, Receivable: receivableID})
		if err != nil {
			undecided := claimUndecided(ReceivableStoreUnavailable, command.Target)
			return false, &undecided
		}
		return found, nil
	case domain.AdjustsAcknowledgement:
		acknowledgementID, err := domain.NewAcknowledgementID(command.Target)
		if err != nil {
			return false, nil
		}
		_, found, err := handler.deps.Acknowledgements.FindByKey(ctx, ports.AcknowledgementKey{TenantID: command.TenantID, Acknowledgement: acknowledgementID})
		if err != nil {
			undecided := claimUndecided(AcknowledgementStoreUnavailable, command.Target)
			return false, &undecided
		}
		return found, nil
	default:
		return false, nil
	}
}

func receivableFrom(
	command FormReceivableCommand,
	receivableID domain.RecoveryReceivableID,
	responsibility domain.ResponsibilityConclusionReference,
	rule domain.AmountRuleVersionReference,
) (domain.RecoveryReceivable, error) {
	spec := domain.RecoveryReceivableSpec{
		ID:             receivableID,
		Responsibility: responsibility,
		RuleVersion:    rule,
		AmountMinor:    command.AmountMinor,
		FormedAt:       command.FormedAt,
	}
	var err error
	if spec.Matter, err = domain.NewRecoveryMatterReference(command.Matter); err != nil {
		return domain.RecoveryReceivable{}, err
	}
	if spec.Counterparty, err = domain.NewRecoveryCounterpartyReference(command.Counterparty); err != nil {
		return domain.RecoveryReceivable{}, err
	}
	if spec.LegalEntity, err = domain.NewLegalEntityReference(command.LegalEntity); err != nil {
		return domain.RecoveryReceivable{}, err
	}
	if spec.Currency, err = domain.NewCurrencyCode(command.Currency); err != nil {
		return domain.RecoveryReceivable{}, err
	}
	return domain.FormRecoveryReceivable(spec)
}

func adjustmentSpecFrom(command AdjustClaimAmountCommand) (domain.ClaimAmountAdjustment, error) {
	spec := domain.ClaimAmountAdjustmentSpec{
		TargetKind:  command.TargetKind,
		Reason:      command.Reason,
		Direction:   command.Direction,
		AmountMinor: command.AmountMinor,
		FormedAt:    command.FormedAt,
	}
	var err error
	if spec.ID, err = domain.NewClaimAmountAdjustmentID(command.Adjustment); err != nil {
		return domain.ClaimAmountAdjustment{}, err
	}
	if spec.Target, err = domain.NewAdjustedAmountReference(command.Target); err != nil {
		return domain.ClaimAmountAdjustment{}, err
	}
	if spec.Basis, err = domain.NewResponsibilityConclusionReference(command.Basis); err != nil {
		return domain.ClaimAmountAdjustment{}, err
	}
	if spec.Currency, err = domain.NewCurrencyCode(command.Currency); err != nil {
		return domain.ClaimAmountAdjustment{}, err
	}
	if spec.Period, err = domain.NewBillingPeriodReference(command.Period); err != nil {
		return domain.ClaimAmountAdjustment{}, err
	}
	return domain.FormClaimAmountAdjustment(spec)
}

func claimGrammarStop(
	stop grammarLookup,
	composition domain.AmountComposition,
	subject string,
) (ClaimSettlementResult, bool) {
	switch stop {
	case grammarViewUnavailable:
		return claimUndecided(ClaimGrammarViewUnavailable, subject), true
	case grammarUnconfigured:
		return claimUndecided(ClaimGrammarUnconfigured, subject), true
	case grammarNotFormed:
		return ClaimSettlementResult{
			outcome: ClaimAmountNotFormed, composition: composition, hasComposition: true,
		}, true
	case grammarRejected:
		return ClaimSettlementResult{outcome: ClaimNotAccepted}, true
	default:
		return ClaimSettlementResult{}, false
	}
}

func claimUndecided(reason ClaimUndecidedReason, subject string) ClaimSettlementResult {
	return ClaimSettlementResult{
		outcome:      ClaimUndecided,
		reason:       reason,
		continuation: claimContinuation(reason.String(), subject),
	}
}

// handOff 把记录交给追偿链。投递失败不翻
// 结果，留续办引用重放时重发同一份。
func (handler *SettleClaimAmountsHandler) handOff(
	ctx context.Context,
	intent ports.ClaimSettlementIntent,
	subject string,
) string {
	if err := handler.deps.Downstream.HandOffClaimSettlement(ctx, intent); err == nil {
		return ""
	}
	return claimContinuation("CLAIM_SETTLEMENT_HANDOFF", subject)
}

func claimContinuation(parts ...string) string {
	digest := sha256.Sum256([]byte(strings.Join(parts, "\x00")))
	return "CONT-" + hex.EncodeToString(digest[:8])
}

func receivableDigest(command FormReceivableCommand) string {
	return settlementCanonicalDigest(domain.CanonicalizeReceivablePayload(
		command.Matter, command.Responsibility, command.Counterparty, command.LegalEntity, command.Currency, command.AmountMinor, command.FormedAt))
}

func acknowledgeDigest(command AcknowledgeCommand) string {
	return settlementCanonicalDigest(domain.CanonicalizeAcknowledgeReceivablePayload(
		command.Receivable, command.Response, int64(command.Standing), command.AcknowledgedMinor, command.AcknowledgedAt))
}

func claimAdjustDigest(command AdjustClaimAmountCommand) string {
	return settlementCanonicalDigest(domain.CanonicalizeAdjustClaimAmountPayload(
		int64(command.TargetKind), command.Target, int64(command.Reason), command.Basis, int64(command.Direction),
		command.Currency, command.AmountMinor, command.Period, command.FormedAt))
}
