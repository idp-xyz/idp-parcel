package application

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// 声明本段由本公司自营：持「运段自营声明」授予的操作者声明一个在册的实际履约段由租户自己的人与车完成。采用委托是向外部服务方的
// 请求，自营的段永远采用不了；不声明，签收包裹走过的这一段就一直答成本不全，毛利永远算不出来。声明与采用互斥，判在同一把段锁下。

// ErrUnexpectedSelfPerformanceSave 说明自营声明册交回了封闭集合以外的写入结果。
var ErrUnexpectedSelfPerformanceSave = errors.New("transport fulfillment: unexpected segment self-performance save outcome")

// SelfPerformanceDeclarationOutcome 是声明的应用结果。各格续办两两不同：已有（原样重放）、冲突（段上当前那一代写的是另一句依据——
// 回显它，要改先解除）、段不在册（核段标识）、段已采用委托（回显那一代采用，要改先解除采用）、已被解除（点名接在哪一代之后）、
// 未受理（改请求）、未决（原样重交）。
type SelfPerformanceDeclarationOutcome uint8

const (
	SelfPerformanceDeclarationOutcomeInvalid SelfPerformanceDeclarationOutcome = iota
	SelfPerformanceDeclared
	SelfPerformanceDeclarationExisting
	SelfPerformanceDeclarationConflict
	SelfPerformanceDeclarationSegmentNotFound
	SelfPerformanceDeclarationSegmentAdopted
	SelfPerformanceDeclarationAlreadyWithdrawn
	SelfPerformanceDeclarationNotAccepted
	SelfPerformanceDeclarationUndecided
)

func (outcome SelfPerformanceDeclarationOutcome) String() string {
	switch outcome {
	case SelfPerformanceDeclared:
		return "SELF_PERFORMANCE_DECLARED"
	case SelfPerformanceDeclarationExisting:
		return "EXISTING_SELF_PERFORMANCE"
	case SelfPerformanceDeclarationConflict:
		return "SELF_PERFORMANCE_CONFLICT"
	case SelfPerformanceDeclarationSegmentNotFound:
		return "SEGMENT_NOT_FOUND"
	case SelfPerformanceDeclarationSegmentAdopted:
		return "SEGMENT_COMMISSION_ADOPTED"
	case SelfPerformanceDeclarationAlreadyWithdrawn:
		return "SELF_PERFORMANCE_ALREADY_WITHDRAWN"
	case SelfPerformanceDeclarationNotAccepted:
		return "INPUT_NOT_ACCEPTED"
	case SelfPerformanceDeclarationUndecided:
		return "SELF_PERFORMANCE_UNDECIDED"
	default:
		return ""
	}
}

// SelfPerformanceUndecidedReason 指名声明或解除停在哪一口。
type SelfPerformanceUndecidedReason uint8

const (
	SelfPerformanceUndecidedReasonNone SelfPerformanceUndecidedReason = iota
	SelfPerformanceStoreUnavailable
	SelfPerformanceAdoptionStoreUnavailable
	SelfPerformanceSegmentStoreUnavailable
	SelfPerformanceSegmentLockUnavailable
)

func (reason SelfPerformanceUndecidedReason) String() string {
	switch reason {
	case SelfPerformanceStoreUnavailable:
		return "SELF_PERFORMANCE_STORE_UNAVAILABLE"
	case SelfPerformanceAdoptionStoreUnavailable:
		return "ADOPTION_STORE_UNAVAILABLE"
	case SelfPerformanceSegmentStoreUnavailable:
		return "SEGMENT_STORE_UNAVAILABLE"
	case SelfPerformanceSegmentLockUnavailable:
		return "OCCURRENCE_REGISTRY_UNAVAILABLE"
	default:
		return ""
	}
}

// DeclareSegmentSelfPerformanceCommand 携带一次声明。租户与操作者取自认证结果；依据必填。
type DeclareSegmentSelfPerformanceCommand struct {
	TenantID domain.TenantID
	Operator string
	Segment  string
	Basis    string
	// AfterGeneration 只在这一段的上一代声明已被解除时必填：新一代接在哪一代之后。首次声明为零。理由同采用委托的同名格：只凭
	// （段、依据）分不出解除之后那一次是新的决定，还是解除之前那一次被原样重交。
	AfterGeneration int
}

type SelfPerformanceDeclarationResult struct {
	outcome        SelfPerformanceDeclarationOutcome
	reason         SelfPerformanceUndecidedReason
	declaration    ports.SegmentSelfPerformanceRecord
	hasDeclaration bool
	adoption       ports.SegmentCommissionAdoptionRecord
	hasAdoption    bool
	continuation   string
	cause          string
	field          string
}

func (result SelfPerformanceDeclarationResult) Outcome() SelfPerformanceDeclarationOutcome {
	return result.outcome
}

func (result SelfPerformanceDeclarationResult) UndecidedReason() SelfPerformanceUndecidedReason {
	return result.reason
}

// Declaration 在声明成立、已有与冲突时交回段上那一代当前声明；在`已被解除`时交回最近那一代（带它的解除）。
func (result SelfPerformanceDeclarationResult) Declaration() (ports.SegmentSelfPerformanceRecord, bool) {
	return result.declaration, result.hasDeclaration
}

// Adoption 只在`段已采用委托`时有值：段上那一代当前采用。
func (result SelfPerformanceDeclarationResult) Adoption() (ports.SegmentCommissionAdoptionRecord, bool) {
	return result.adoption, result.hasAdoption
}

func (result SelfPerformanceDeclarationResult) ContinuationReference() string {
	return result.continuation
}

// NotAcceptedCause 与 NotAcceptedField 只随`未受理`在场。
func (result SelfPerformanceDeclarationResult) NotAcceptedCause() string { return result.cause }
func (result SelfPerformanceDeclarationResult) NotAcceptedField() string { return result.field }

func selfPerformanceDeclarationNotAccepted(cause, field string) SelfPerformanceDeclarationResult {
	return SelfPerformanceDeclarationResult{outcome: SelfPerformanceDeclarationNotAccepted, cause: cause, field: field}
}

func selfPerformanceDeclarationUndecided(reason SelfPerformanceUndecidedReason, continuation string) SelfPerformanceDeclarationResult {
	return SelfPerformanceDeclarationResult{outcome: SelfPerformanceDeclarationUndecided, reason: reason, continuation: continuation}
}

// DeclareSegmentSelfPerformanceDeps 全部必备。SegmentLock 是这一段实际履约范围的发生项锁，与采用委托共用：两者互斥，各自在锁下读对方。
type DeclareSegmentSelfPerformanceDeps struct {
	SelfPerformances ports.SegmentSelfPerformanceStore
	Adoptions        ports.SegmentCurrentAdoptionView
	Segments         ports.FulfillmentSegmentView
	SegmentLock      ports.ChargeOccurrenceScopeHold
	Clock            ports.Clock
}

type DeclareSegmentSelfPerformanceHandler struct {
	deps DeclareSegmentSelfPerformanceDeps
}

func NewDeclareSegmentSelfPerformanceHandler(deps DeclareSegmentSelfPerformanceDeps) *DeclareSegmentSelfPerformanceHandler {
	return &DeclareSegmentSelfPerformanceHandler{deps: deps}
}

// Declare 受理 → 取段锁 → 段上有当前声明就按摘要分已有与冲突 → 解除过就核新一代接在哪一代之后 → 段上有当前采用即拒 → 段在册 →
// 领域判 → 落声明。自营之下不形成发生项：形成那一路判的是「段有没有当前采用」，自营的段答没有采用、不写未形成，所以这里不交门铃。
//
// **本编排答`声明成立`以外的任一格时，装配必须整笔回滚**：其余各格都不该留下写入。
func (handler *DeclareSegmentSelfPerformanceHandler) Declare(
	ctx context.Context,
	command DeclareSegmentSelfPerformanceCommand,
) (SelfPerformanceDeclarationResult, error) {
	if strings.TrimSpace(command.TenantID.String()) == "" {
		return selfPerformanceDeclarationNotAccepted("请求没带租户", ""), nil
	}
	segmentRef, err := domain.NewFulfillmentSegmentReference(command.Segment)
	if err != nil {
		return selfPerformanceDeclarationNotAccepted("运输段标识不成立", "segment"), nil
	}
	operator, err := domain.NewRegistrantReference(command.Operator)
	if err != nil {
		return selfPerformanceDeclarationNotAccepted("操作人标识不成立", ""), nil
	}
	if strings.TrimSpace(command.Basis) == "" || strings.IndexByte(command.Basis, 0) >= 0 {
		return selfPerformanceDeclarationNotAccepted("要写明这一段为什么由本公司自营", "basis"), nil
	}
	if command.AfterGeneration < 0 {
		return selfPerformanceDeclarationNotAccepted("接在哪一代之后要从 1 数起", "afterGeneration"), nil
	}
	scope, err := domain.SegmentOccurrenceScope(segmentRef)
	if err != nil {
		return selfPerformanceDeclarationNotAccepted("这个运输段标识当不了费用发生的范围", "segment"), nil
	}
	digest, err := domain.CanonicalizeSegmentSelfPerformancePayload(command.Basis)
	if err != nil {
		return SelfPerformanceDeclarationResult{}, err
	}
	continuation := commissionContinuation("SEGMENT_SELF_PERFORMANCE", command.TenantID.String(), segmentRef.String())
	if handler.deps.SegmentLock == nil {
		return SelfPerformanceDeclarationResult{}, errors.New("transport fulfillment: segment self-performance declaration is wired without the segment lock")
	}
	if err := handler.deps.SegmentLock.HoldOccurrenceScope(ctx, command.TenantID, domain.ActualFulfillmentOccurrence, scope); err != nil {
		return selfPerformanceDeclarationUndecided(SelfPerformanceSegmentLockUnavailable, continuation), nil
	}

	key := ports.SegmentSelfPerformanceKey{TenantID: command.TenantID, Segment: segmentRef}
	latest, declared, err := handler.deps.SelfPerformances.FindLatestSelfPerformance(ctx, key)
	if err != nil {
		return selfPerformanceDeclarationUndecided(SelfPerformanceStoreUnavailable, continuation), nil
	}
	if declared && latest.Current() {
		return answerFromStoredSelfPerformance(latest, digest, continuation), nil
	}
	generation := 1
	switch {
	case !declared && command.AfterGeneration != 0:
		return selfPerformanceDeclarationNotAccepted("这一段从没声明过自营，不该带接在哪一代之后", "afterGeneration"), nil
	case declared && command.AfterGeneration != latest.Generation:
		return SelfPerformanceDeclarationResult{outcome: SelfPerformanceDeclarationAlreadyWithdrawn, declaration: latest, hasDeclaration: true}, nil
	case declared:
		generation = latest.Generation + 1
	}

	adoption, adopted, err := handler.deps.Adoptions.FindBySegment(ctx, ports.SegmentCommissionAdoptionKey{TenantID: command.TenantID, Segment: segmentRef})
	if err != nil {
		return selfPerformanceDeclarationUndecided(SelfPerformanceAdoptionStoreUnavailable, continuation), nil
	}
	if adopted {
		return SelfPerformanceDeclarationResult{outcome: SelfPerformanceDeclarationSegmentAdopted, adoption: adoption, hasAdoption: true}, nil
	}
	segment, found, err := handler.deps.Segments.FindByKey(ctx, ports.FulfillmentSegmentKey{TenantID: command.TenantID, Segment: segmentRef})
	if err != nil {
		return selfPerformanceDeclarationUndecided(SelfPerformanceSegmentStoreUnavailable, continuation), nil
	}
	if !found {
		return SelfPerformanceDeclarationResult{outcome: SelfPerformanceDeclarationSegmentNotFound}, nil
	}
	declaration, err := domain.DeclareSegmentSelfPerformance(segment.Segment, command.Basis, operator)
	if err != nil {
		return selfPerformanceDeclarationNotAccepted("这一段还没有成立，谈不上由谁履约", "segment"), nil
	}
	record := ports.SegmentSelfPerformanceRecord{
		Key: key, ContentDigest: digest, Declaration: declaration, RecordedAt: handler.deps.Clock.Now().UTC(), Generation: generation,
	}
	saved, err := handler.deps.SelfPerformances.SaveSelfPerformance(ctx, record)
	if err != nil {
		return selfPerformanceDeclarationUndecided(SelfPerformanceStoreUnavailable, continuation), nil
	}
	switch saved {
	case ports.SelfPerformanceSaved:
		return SelfPerformanceDeclarationResult{outcome: SelfPerformanceDeclared, declaration: record, hasDeclaration: true}, nil
	case ports.SelfPerformanceAlreadyRegistered:
		// 锁下不该有并发的另一笔先落；真撞上了，按在册那一代作答，与没有并发时同一个判法。
		winner, found, err := handler.deps.SelfPerformances.FindLatestSelfPerformance(ctx, key)
		if err != nil || !found || !winner.Current() {
			return selfPerformanceDeclarationUndecided(SelfPerformanceStoreUnavailable, continuation), nil
		}
		return answerFromStoredSelfPerformance(winner, digest, continuation), nil
	default:
		return SelfPerformanceDeclarationResult{}, fmt.Errorf("%w: %d", ErrUnexpectedSelfPerformanceSave, saved)
	}
}

// answerFromStoredSelfPerformance 按段上当前那一代作答：同一句依据是重放，异是冲突——一段此刻至多一份当前声明，不按最后到达顶替；
// 认不出摘要形状答未决。
func answerFromStoredSelfPerformance(stored ports.SegmentSelfPerformanceRecord, digest, continuation string) SelfPerformanceDeclarationResult {
	switch domain.CompareStoredDigest(stored.ContentDigest, digest, "") {
	case domain.SamePayload:
		return SelfPerformanceDeclarationResult{outcome: SelfPerformanceDeclarationExisting, declaration: stored, hasDeclaration: true}
	case domain.DifferentPayload:
		return SelfPerformanceDeclarationResult{outcome: SelfPerformanceDeclarationConflict, declaration: stored, hasDeclaration: true}
	default:
		return selfPerformanceDeclarationUndecided(SelfPerformanceStoreUnavailable, continuation)
	}
}
