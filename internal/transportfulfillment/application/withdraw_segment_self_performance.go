package application

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// 解除自营声明：持「运段自营声明解除」授予的操作者撤回一段的一代自营声明。自营之下不形成发生项，解除不像解除采用那样被已形成的
// 发生项挡住，总是允许；解除之后这一段又回到「还没说成本从哪里来」，结算重新答成本不全。

// SelfPerformanceWithdrawalOutcome 是解除的应用结果。各格续办两两不同：不在册（这一段从没声明过）、代次不是当前（点名的那一代不是
// 段上最近那一代——回显最近那一代）、未受理（改请求）、未决（原样重交）。
type SelfPerformanceWithdrawalOutcome uint8

const (
	SelfPerformanceWithdrawalOutcomeInvalid SelfPerformanceWithdrawalOutcome = iota
	SelfPerformanceWithdrawn
	SelfPerformanceWithdrawalExisting
	SelfPerformanceWithdrawalNotFound
	SelfPerformanceWithdrawalGenerationNotCurrent
	SelfPerformanceWithdrawalNotAccepted
	SelfPerformanceWithdrawalUndecided
)

func (outcome SelfPerformanceWithdrawalOutcome) String() string {
	switch outcome {
	case SelfPerformanceWithdrawn:
		return "SELF_PERFORMANCE_WITHDRAWN"
	case SelfPerformanceWithdrawalExisting:
		return "EXISTING_SELF_PERFORMANCE_WITHDRAWAL"
	case SelfPerformanceWithdrawalNotFound:
		return "SELF_PERFORMANCE_NOT_FOUND"
	case SelfPerformanceWithdrawalGenerationNotCurrent:
		return "GENERATION_NOT_CURRENT"
	case SelfPerformanceWithdrawalNotAccepted:
		return "INPUT_NOT_ACCEPTED"
	case SelfPerformanceWithdrawalUndecided:
		return "SELF_PERFORMANCE_WITHDRAWAL_UNDECIDED"
	default:
		return ""
	}
}

// WithdrawSegmentSelfPerformanceCommand 携带一次解除：哪一段、解的是哪一代。代次由登记方点名而不由段推出，理由同解除采用。
type WithdrawSegmentSelfPerformanceCommand struct {
	TenantID   domain.TenantID
	Operator   string
	Segment    string
	Generation int
}

type SelfPerformanceWithdrawalResult struct {
	outcome        SelfPerformanceWithdrawalOutcome
	reason         SelfPerformanceUndecidedReason
	declaration    ports.SegmentSelfPerformanceRecord
	hasDeclaration bool
	continuation   string
	cause          string
	field          string
}

func (result SelfPerformanceWithdrawalResult) Outcome() SelfPerformanceWithdrawalOutcome {
	return result.outcome
}

func (result SelfPerformanceWithdrawalResult) UndecidedReason() SelfPerformanceUndecidedReason {
	return result.reason
}

// Declaration 在解除成立与重放时交回被解除的那一代（Withdrawal 在场）；在`代次不是当前`时交回段上最近那一代。
func (result SelfPerformanceWithdrawalResult) Declaration() (ports.SegmentSelfPerformanceRecord, bool) {
	return result.declaration, result.hasDeclaration
}

func (result SelfPerformanceWithdrawalResult) ContinuationReference() string {
	return result.continuation
}

func (result SelfPerformanceWithdrawalResult) NotAcceptedCause() string { return result.cause }
func (result SelfPerformanceWithdrawalResult) NotAcceptedField() string { return result.field }

func selfPerformanceWithdrawalNotAccepted(cause, field string) SelfPerformanceWithdrawalResult {
	return SelfPerformanceWithdrawalResult{outcome: SelfPerformanceWithdrawalNotAccepted, cause: cause, field: field}
}

func selfPerformanceWithdrawalUndecided(reason SelfPerformanceUndecidedReason, continuation string) SelfPerformanceWithdrawalResult {
	return SelfPerformanceWithdrawalResult{outcome: SelfPerformanceWithdrawalUndecided, reason: reason, continuation: continuation}
}

// WithdrawSegmentSelfPerformanceDeps 全部必备。SegmentLock 与声明、采用共用：解除与紧接着的再声明或采用排成先后。
type WithdrawSegmentSelfPerformanceDeps struct {
	SelfPerformances ports.SegmentSelfPerformanceStore
	SegmentLock      ports.ChargeOccurrenceScopeHold
	Clock            ports.Clock
}

type WithdrawSegmentSelfPerformanceHandler struct {
	deps WithdrawSegmentSelfPerformanceDeps
}

func NewWithdrawSegmentSelfPerformanceHandler(deps WithdrawSegmentSelfPerformanceDeps) *WithdrawSegmentSelfPerformanceHandler {
	return &WithdrawSegmentSelfPerformanceHandler{deps: deps}
}

// Withdraw 受理 → 取段锁 → 读点名那一代：已解除答重放，不在答代次不是当前或不在册 → 落解除。
//
// **本编排答`解除成立`以外的任一格时，装配必须整笔回滚**。
func (handler *WithdrawSegmentSelfPerformanceHandler) Withdraw(
	ctx context.Context,
	command WithdrawSegmentSelfPerformanceCommand,
) (SelfPerformanceWithdrawalResult, error) {
	if strings.TrimSpace(command.TenantID.String()) == "" {
		return selfPerformanceWithdrawalNotAccepted("请求没带租户", ""), nil
	}
	segmentRef, err := domain.NewFulfillmentSegmentReference(command.Segment)
	if err != nil {
		return selfPerformanceWithdrawalNotAccepted("运输段标识不成立", "segment"), nil
	}
	operator, err := domain.NewRegistrantReference(command.Operator)
	if err != nil {
		return selfPerformanceWithdrawalNotAccepted("操作人标识不成立", ""), nil
	}
	if command.Generation < 1 {
		return selfPerformanceWithdrawalNotAccepted("要点名解除的是第几代声明（从 1 数起）", "generation"), nil
	}
	scope, err := domain.SegmentOccurrenceScope(segmentRef)
	if err != nil {
		return selfPerformanceWithdrawalNotAccepted("这个运输段标识当不了费用发生的范围", "segment"), nil
	}
	continuation := commissionContinuation("SEGMENT_SELF_PERFORMANCE_WITHDRAWAL", command.TenantID.String(), segmentRef.String())
	if handler.deps.SegmentLock == nil {
		return SelfPerformanceWithdrawalResult{}, errors.New("transport fulfillment: segment self-performance withdrawal is wired without the segment lock")
	}
	if err := handler.deps.SegmentLock.HoldOccurrenceScope(ctx, command.TenantID, domain.ActualFulfillmentOccurrence, scope); err != nil {
		return selfPerformanceWithdrawalUndecided(SelfPerformanceSegmentLockUnavailable, continuation), nil
	}

	key := ports.SegmentSelfPerformanceKey{TenantID: command.TenantID, Segment: segmentRef}
	named, found, err := handler.deps.SelfPerformances.FindSelfPerformanceGeneration(ctx, key, command.Generation)
	if err != nil {
		return selfPerformanceWithdrawalUndecided(SelfPerformanceStoreUnavailable, continuation), nil
	}
	if found && !named.Current() {
		return SelfPerformanceWithdrawalResult{outcome: SelfPerformanceWithdrawalExisting, declaration: named, hasDeclaration: true}, nil
	}
	if !found {
		latest, declared, err := handler.deps.SelfPerformances.FindLatestSelfPerformance(ctx, key)
		if err != nil {
			return selfPerformanceWithdrawalUndecided(SelfPerformanceStoreUnavailable, continuation), nil
		}
		if !declared {
			return SelfPerformanceWithdrawalResult{outcome: SelfPerformanceWithdrawalNotFound}, nil
		}
		return SelfPerformanceWithdrawalResult{outcome: SelfPerformanceWithdrawalGenerationNotCurrent, declaration: latest, hasDeclaration: true}, nil
	}

	withdrawal, err := domain.WithdrawSegmentSelfPerformance(named.Declaration, named.Generation, operator)
	if err != nil {
		return SelfPerformanceWithdrawalResult{}, fmt.Errorf("withdraw self-performance of segment %s: %w", segmentRef, err)
	}
	record := ports.SegmentSelfPerformanceWithdrawalRecord{Key: key, Withdrawal: withdrawal, RecordedAt: handler.deps.Clock.Now().UTC()}
	saved, err := handler.deps.SelfPerformances.SaveSelfPerformanceWithdrawal(ctx, record)
	if err != nil {
		return selfPerformanceWithdrawalUndecided(SelfPerformanceStoreUnavailable, continuation), nil
	}
	switch saved {
	case ports.SelfPerformanceSaved:
		named.Withdrawal = &record
		return SelfPerformanceWithdrawalResult{outcome: SelfPerformanceWithdrawn, declaration: named, hasDeclaration: true}, nil
	case ports.SelfPerformanceAlreadyRegistered:
		again, found, err := handler.deps.SelfPerformances.FindSelfPerformanceGeneration(ctx, key, command.Generation)
		if err != nil || !found || again.Current() {
			return selfPerformanceWithdrawalUndecided(SelfPerformanceStoreUnavailable, continuation), nil
		}
		return SelfPerformanceWithdrawalResult{outcome: SelfPerformanceWithdrawalExisting, declaration: again, hasDeclaration: true}, nil
	default:
		return SelfPerformanceWithdrawalResult{}, fmt.Errorf("%w: %d", ErrUnexpectedSelfPerformanceSave, saved)
	}
}
