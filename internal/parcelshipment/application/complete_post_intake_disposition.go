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

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// PostIntakeCompletionOutcome 是收尾登记的应用处理结果。
type PostIntakeCompletionOutcome uint8

const (
	PostIntakeCompletionOutcomeInvalid PostIntakeCompletionOutcome = iota
	PostIntakeCompletionRegistered
	// PostIntakeCompletionCorrected：这一版处置已经收过尾，这次换了结果种类、原件或时间，终局按新的一份立，前一版留着。
	PostIntakeCompletionCorrected
	PostIntakeCompletionAlreadyRegistered
	PostIntakeCompletionNoDisposition
	PostIntakeCompletionDispositionMoved
	// PostIntakeCompletionKindMismatch：登的结果不是现行处置会办成的样子（决定退运，不能登成丢失；要先改处置）。
	PostIntakeCompletionKindMismatch
	PostIntakeCompletionTimeNotAccepted
	PostIntakeCompletionFinalStands
	// PostIntakeCompletionRuleUnconfigured：接受时采用的规则包没有终局规则声明。
	PostIntakeCompletionRuleUnconfigured
	// PostIntakeCompletionRuleNotDeclared：有终局规则声明，但没有这种结果的一行——这个产品下它不形成终局。
	PostIntakeCompletionRuleNotDeclared
)

func (outcome PostIntakeCompletionOutcome) String() string {
	switch outcome {
	case PostIntakeCompletionRegistered:
		return "COMPLETION_REGISTERED"
	case PostIntakeCompletionCorrected:
		return "COMPLETION_CORRECTED"
	case PostIntakeCompletionAlreadyRegistered:
		return "ALREADY_REGISTERED"
	case PostIntakeCompletionNoDisposition:
		return "NO_DISPOSITION"
	case PostIntakeCompletionDispositionMoved:
		return "DISPOSITION_MOVED"
	case PostIntakeCompletionKindMismatch:
		return "OUTCOME_DOES_NOT_FIT_DISPOSITION"
	case PostIntakeCompletionTimeNotAccepted:
		return "OCCURRENCE_TIME_NOT_ACCEPTED"
	case PostIntakeCompletionFinalStands:
		return "FINAL_OUTCOME_STANDS"
	case PostIntakeCompletionRuleUnconfigured:
		return "FINAL_RULE_UNCONFIGURED"
	case PostIntakeCompletionRuleNotDeclared:
		return "FINAL_RULE_NOT_DECLARED"
	default:
		return ""
	}
}

// CompletePostIntakeDispositionCommand 登记一件包裹的现行处置办完了。决定不等于执行：退运决定之后货真退到、终止之后确实销毁或确认丢失，
// 才有终局。DispositionVersion 是登记人看到的现行那一版，之后又改过处置的不收。
type CompletePostIntakeDispositionCommand struct {
	Tenant             domain.TenantID
	Parcel             domain.DeclaredParcelID
	DispositionVersion int
	Outcome            domain.ResponsibilityOutcomeKind
	Evidence           domain.ExecutionEvidenceReference
	OccurredAt         time.Time
	RegisteredBy       domain.PostIntakeDispositionDeciderReference
}

type CompletePostIntakeDispositionResult struct {
	outcome PostIntakeCompletionOutcome
	final   ports.FinalOutcomeRecord
	formed  bool
	version int
}

func (result CompletePostIntakeDispositionResult) Outcome() PostIntakeCompletionOutcome {
	return result.outcome
}

// Final 在已登记、已更正、已登记过与终局成立时交回当前那一版终局。
func (result CompletePostIntakeDispositionResult) Final() (ports.FinalOutcomeRecord, bool) {
	return result.final, result.formed
}

// CurrentDisposition 是现行处置的版本；没有处置过为零。
func (result CompletePostIntakeDispositionResult) CurrentDisposition() int { return result.version }

type CompletePostIntakeDispositionDeps struct {
	Dispositions ports.PostIntakeDispositions
	Targets      ports.CurrentAcceptedParcelTargetView
	Finals       ports.FinalOutcomeStore
	Form         *FormParcelFinalHandler
	Completions  ports.PostIntakeCompletions
	// Revocations 与 Downstream 给登错结果种类的更正用：原来那一版失效，再按新种类形成。
	Revocations  ports.FinalOutcomeRevocations
	Downstream   ports.FinalOutcomeRevocationHandoff
	BoundaryLock ports.CancellationBoundaryLock
	Clock        ports.Clock
}

// CompletePostIntakeDispositionHandler 把处置办完这件事交给同一条终局采用路径：规则判断、取消先后、委托完成派生都在那里，这里只核它与现行处置
// 对不对得上，并记谁登的。
type CompletePostIntakeDispositionHandler struct {
	deps CompletePostIntakeDispositionDeps
}

func NewCompletePostIntakeDispositionHandler(deps CompletePostIntakeDispositionDeps) (*CompletePostIntakeDispositionHandler, error) {
	if deps.Dispositions == nil || deps.Targets == nil || deps.Finals == nil || deps.Form == nil ||
		deps.Completions == nil || deps.Revocations == nil || deps.Downstream == nil || deps.BoundaryLock == nil || deps.Clock == nil {
		return nil, errors.New("complete post-intake disposition: a dependency is missing")
	}
	return &CompletePostIntakeDispositionHandler{deps: deps}, nil
}

// ErrPostIntakeCompletionUnsettled 说明这次没有形成答案：要整笔回滚、稍后原样再登。
var ErrPostIntakeCompletionUnsettled = errors.New("complete post-intake disposition: no answer was formed")

// completes 答一种去向可以收成哪几种结果。拦截、改送、继续都不是收尾：货还要往前走。
func completes(direction domain.PostIntakeDispositionDirection, kind domain.ResponsibilityOutcomeKind) bool {
	switch direction {
	case domain.PostIntakeReturn:
		return kind == domain.ReturnCompletedOutcome
	case domain.PostIntakeTerminateService:
		return kind == domain.ServiceTerminatedOutcome || kind == domain.ParcelLostOutcome
	default:
		return false
	}
}

// Handle 要环境事务：终局、登记留痕与终局信封同笔。
func (handler *CompletePostIntakeDispositionHandler) Handle(
	ctx context.Context,
	command CompletePostIntakeDispositionCommand,
) (CompletePostIntakeDispositionResult, error) {
	fail := func(err error) (CompletePostIntakeDispositionResult, error) {
		return CompletePostIntakeDispositionResult{}, fmt.Errorf("complete post-intake disposition: %w", err)
	}
	// 先取取消边界锁：处置决定、取消与终局采用都在这把锁里读写，读到的现行处置与当前终局才对得上。终局采用编排里再取是重入。
	if !lockCancellationBoundary(ctx, handler.deps.BoundaryLock, command.Tenant, command.Parcel) {
		return fail(ErrPostIntakeCompletionUnsettled)
	}
	head, found, err := handler.deps.Dispositions.FindCurrentPostIntakeDisposition(ctx, command.Tenant, command.Parcel)
	if err != nil {
		return fail(err)
	}
	answer := func(outcome PostIntakeCompletionOutcome) CompletePostIntakeDispositionResult {
		return CompletePostIntakeDispositionResult{outcome: outcome, version: headVersion(head, found)}
	}
	switch {
	case !found:
		return answer(PostIntakeCompletionNoDisposition), nil
	case head.Version() != command.DispositionVersion:
		return answer(PostIntakeCompletionDispositionMoved), nil
	case !completes(head.Direction(), command.Outcome):
		return answer(PostIntakeCompletionKindMismatch), nil
	}
	now := handler.deps.Clock.Now().UTC().Truncate(time.Microsecond)
	occurredAt := command.OccurredAt.UTC().Truncate(time.Microsecond)
	// 退运是决定之后才开始的，退到不会早于决定；丢失与销毁可以先发生、后补决定，所以只挡将来的时间。
	if occurredAt.IsZero() || occurredAt.After(now) ||
		(command.Outcome == domain.ReturnCompletedOutcome && occurredAt.Before(head.DecidedAt())) {
		return answer(PostIntakeCompletionTimeNotAccepted), nil
	}

	decision, err := domain.NewResponsibilityDecisionReference(
		"POST-INTAKE-DISPOSITION/" + command.Parcel.String() + "/" + strconv.Itoa(head.Version()))
	if err != nil {
		return fail(err)
	}
	current, hasFinal, err := handler.deps.Finals.FindCurrentFinal(ctx, command.Tenant, command.Parcel)
	if err != nil {
		return fail(err)
	}
	hasFinal = hasFinal && current.Finalized
	kindChanges := hasFinal && current.Key.Kind != command.Outcome
	if kindChanges && current.Final.Source().Decision() != decision {
		// 不交给终局采用去拒：那边会给这次登记落一条不采用记录，签收日后被撤销时同一笔登记就再也登不进来。
		result := answer(PostIntakeCompletionFinalStands)
		result.final, result.formed = current, true
		return result, nil
	}

	target, found, err := handler.deps.Targets.FindCurrentAcceptedByParcel(ctx, command.Tenant, command.Parcel)
	if err != nil {
		return fail(err)
	}
	if !found {
		return fail(fmt.Errorf("%w: parcel %q has a disposition but no accepted request", ErrPostIntakeCompletionUnsettled, command.Parcel))
	}
	version, err := completionVersion(head.Version(), command.Evidence, occurredAt)
	if err != nil {
		return fail(err)
	}
	if hasFinal && !kindChanges && current.Final.Source().Decision() == decision &&
		current.Final.Source().Execution() == command.Evidence && current.Final.Source().OccurredAt().Equal(occurredAt) {
		version = current.Key.Version
	} else if hasFinal {
		// 改回先前登过的那一份也是更正：那一版还在账上、却不是当前，照旧版本号登会被当成重到。
		_, registered, err := handler.deps.Finals.FindByKey(ctx, ports.FinalAdoptionKey{
			TenantID: command.Tenant, Parcel: command.Parcel, Kind: command.Outcome, Version: version,
		})
		if err != nil {
			return fail(err)
		}
		if registered {
			if version, err = restatedVersion(version, current.Final.Version()); err != nil {
				return fail(err)
			}
		}
	}
	spec := domain.ResponsibilityOutcomeSpec{
		Kind: command.Outcome, Parcel: command.Parcel, Decision: decision,
		Execution: command.Evidence, Version: version, OccurredAt: occurredAt,
	}
	if kindChanges {
		// 先问规则再让原来那一版失效：新种类没声明时照实答，原来的终局不动。
		outcome, err := domain.NewResponsibilityOutcome(spec)
		if err != nil {
			return fail(err)
		}
		judgment, configured, err := handler.deps.Form.deps.Rules.JudgeFinalOutcome(ctx, target.Identity(), outcome)
		switch {
		case err != nil:
			return fail(err)
		case !configured:
			return answer(PostIntakeCompletionRuleUnconfigured), nil
		case !judgment.Satisfied:
			return answer(PostIntakeCompletionRuleNotDeclared), nil
		}
		if err := handler.withdraw(ctx, current, command.Outcome, now); err != nil {
			return fail(err)
		}
	}
	formed, err := handler.deps.Form.Handle(ctx, FormParcelFinalCommand{
		Identity:          target.Identity(),
		ShipmentRequestID: target.ShipmentRequestID(),
		Outcome:           spec,
	})
	if err != nil {
		return fail(err)
	}
	if formed.FinalHandoffReference().String() != "" {
		return fail(fmt.Errorf("%w: final handoff %s", ErrPostIntakeCompletionUnsettled, formed.FinalHandoffReference()))
	}

	var result CompletePostIntakeDispositionResult
	switch formed.Outcome() {
	case ParcelFinalFormed:
		result = answer(PostIntakeCompletionRegistered)
		if kindChanges {
			result.outcome = PostIntakeCompletionCorrected
		}
	case ParcelFinalRederived:
		result = answer(PostIntakeCompletionCorrected)
	case ParcelFinalExistingResult:
		result = answer(PostIntakeCompletionAlreadyRegistered)
	case ParcelFinalUndecided:
		if kindChanges {
			// 原来那一版已在本事务里失效：没立起新的就整笔回滚。
			return fail(fmt.Errorf("%w: %s", ErrPostIntakeCompletionUnsettled, formed.UndecidedReason()))
		}
		switch formed.UndecidedReason() {
		case FinalRuleUnconfigured:
			return answer(PostIntakeCompletionRuleUnconfigured), nil
		case FinalRuleNotSatisfiedYet:
			return answer(PostIntakeCompletionRuleNotDeclared), nil
		default:
			return fail(fmt.Errorf("%w: %s", ErrPostIntakeCompletionUnsettled, formed.UndecidedReason()))
		}
	default:
		// 有有效取消、委托不在已接受：处置能做出来的包裹走不到这里，走到了就整笔回滚，不留一条不采用记录占住这次登记。
		return fail(fmt.Errorf("%w: final adoption answered %s", ErrPostIntakeCompletionUnsettled, formed.Outcome()))
	}
	result.final, result.formed = formed.Record()
	if result.outcome == PostIntakeCompletionAlreadyRegistered {
		return result, nil
	}
	if err := handler.deps.Completions.RecordPostIntakeCompletion(ctx, ports.PostIntakeCompletion{
		Key: result.final.Key, DecisionVersion: head.Version(), Evidence: command.Evidence.String(),
		OccurredAt: occurredAt, RegisteredBy: command.RegisteredBy, RegisteredAt: now,
	}); err != nil {
		return fail(err)
	}
	return result, nil
}

// withdraw 令登错种类的那一版终局失效并交出失效信封，与随后形成的新终局同一事务。
func (handler *CompletePostIntakeDispositionHandler) withdraw(
	ctx context.Context,
	current ports.FinalOutcomeRecord,
	replacement domain.ResponsibilityOutcomeKind,
	at time.Time,
) error {
	revocation := ports.FinalOutcomeRevocation{
		Key: current.Key, FinalVersion: current.Final.Version(), Reason: "COMPLETION-KIND-CORRECTED/" + replacement.String(),
		RevokedAt: at, RecordedAt: at,
	}
	revoked, err := handler.deps.Revocations.RevokeCurrentFinal(ctx, revocation)
	if err != nil {
		return err
	}
	if !revoked {
		return ErrPostIntakeCompletionUnsettled
	}
	return handler.deps.Downstream.HandOffFinalOutcomeRevocation(ctx, revocation)
}

// completionVersion 由处置版本、原件与时间推出责任结果版本：原样重登得同一版（答已登记过），换了原件或时间是更正、得新一版。
func completionVersion(disposition int, evidence domain.ExecutionEvidenceReference, occurredAt time.Time) (domain.ResponsibilityOutcomeVersion, error) {
	digest := sha256.Sum256([]byte(strings.Join([]string{
		strconv.Itoa(disposition), evidence.String(), occurredAt.Format(time.RFC3339Nano),
	}, "\x00")))
	return domain.NewResponsibilityOutcomeVersion("PID-" + strconv.Itoa(disposition) + "-" + hex.EncodeToString(digest[:8]))
}
