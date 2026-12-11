package application

import (
	"context"
	"errors"
	"fmt"
	"time"

	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

var (
	// ErrUnexpectedAdoptionSave 说明采用册交回了封闭集合以外的写入结果。
	ErrUnexpectedAdoptionSave = errors.New("transport fulfillment: unexpected segment commission adoption save outcome")
	// ErrAdoptedCommissionVanished 说明标开始那一笔没落上、读回时委托却不在册了。委托只增不删，读不回是库里的数据违约，
	// 不是登记方能改的输入。
	ErrAdoptedCommissionVanished = errors.New("transport fulfillment: the adopted commission is no longer registered")
)

// CommissionAdoptionOutcome 是「履约段采用运输委托」的应用处理结果（ADR-0204）。前置条件不满足的各格都是业务答案，续办
// 两两不同：段不在册（核段标识，或等控制事实把段立起来）、委托不在册（去提交委托或改引用）、委托在这一段开始之前已取消
// （另起委托）、委托在这一段开始之后才登记取消（两份事实按业务时间相抵：先更正取消或更正控制事实）、服务方不符（指错了
// 委托或服务方）、段没有当前参与（段上的控制事实都被更正撤回了，先处理更正）、段早于委托提交就已开始（两份事实里有一份
// 时刻填错了），折成一格登记方就只能去猜（ADR-0029）。他租户名下的同名段与委托按本租户的键读不回，同落「不在册」那一格。
type CommissionAdoptionOutcome uint8

const (
	CommissionAdoptionOutcomeInvalid CommissionAdoptionOutcome = iota
	CommissionAdopted
	CommissionAdoptionExisting
	CommissionAdoptionConflict
	CommissionAdoptionSegmentNotFound
	CommissionAdoptionCommissionNotFound
	CommissionNotAdoptable
	CommissionAdoptionCancelledAfterStart
	CommissionAdoptionProviderMismatch
	CommissionAdoptionSegmentWithoutParticipation
	CommissionAdoptionSegmentStartedBeforeCommission
	CommissionAdoptionNotAccepted
	CommissionAdoptionUndecided
	// CommissionAdoptionAlreadyWithdrawn：这一段的上一代采用已被解除，而请求没有点名、或点错了新一代接在哪一代之后（ADR-0232 决定一）。
	// 回显那一次解除：多半是解除之前那一次采用请求被原样重交，不该在解除之后悄悄落成新一代。
	CommissionAdoptionAlreadyWithdrawn
	// CommissionAdoptionSegmentSelfPerformed：这一段正声明着本公司自营（回显那一代声明）。自营与外包互斥，要改先解除自营声明。
	CommissionAdoptionSegmentSelfPerformed
)

func (outcome CommissionAdoptionOutcome) String() string {
	switch outcome {
	case CommissionAdopted:
		return "COMMISSION_ADOPTED"
	case CommissionAdoptionExisting:
		return "EXISTING_ADOPTION"
	case CommissionAdoptionConflict:
		return "ADOPTION_CONFLICT"
	case CommissionAdoptionSegmentNotFound:
		return "SEGMENT_NOT_FOUND"
	case CommissionAdoptionCommissionNotFound:
		return "COMMISSION_NOT_FOUND"
	case CommissionNotAdoptable:
		return "COMMISSION_NOT_ADOPTABLE"
	case CommissionAdoptionCancelledAfterStart:
		return "COMMISSION_CANCELLED_AFTER_START"
	case CommissionAdoptionProviderMismatch:
		return "PROVIDER_MISMATCH"
	case CommissionAdoptionSegmentWithoutParticipation:
		return "SEGMENT_WITHOUT_EFFECTIVE_PARTICIPATION"
	case CommissionAdoptionSegmentStartedBeforeCommission:
		return "SEGMENT_STARTED_BEFORE_COMMISSION"
	case CommissionAdoptionNotAccepted:
		return "INPUT_NOT_ACCEPTED"
	case CommissionAdoptionUndecided:
		return "ADOPTION_UNDECIDED"
	case CommissionAdoptionAlreadyWithdrawn:
		return "ADOPTION_ALREADY_WITHDRAWN"
	case CommissionAdoptionSegmentSelfPerformed:
		return "SEGMENT_SELF_PERFORMED"
	default:
		return ""
	}
}

// CommissionAdoptionUndecidedReason 指名采用停在哪一步等谁。
type CommissionAdoptionUndecidedReason uint8

const (
	CommissionAdoptionUndecidedReasonNone CommissionAdoptionUndecidedReason = iota
	CommissionAdoptionStoreUnavailable
	CommissionAdoptionSegmentStoreUnavailable
	CommissionAdoptionCommissionStoreUnavailable
	// CommissionAdoptionDoorbellUnavailable：采用成立了，可交给补形成的那封门铃此刻入不了队；整笔回滚，连线不留。
	CommissionAdoptionDoorbellUnavailable
	// CommissionAdoptionSegmentLockUnavailable：取不到这一段的段锁，判不了它是不是正声明着自营。
	CommissionAdoptionSegmentLockUnavailable
	CommissionAdoptionSelfPerformanceStoreUnavailable
)

func (reason CommissionAdoptionUndecidedReason) String() string {
	switch reason {
	case CommissionAdoptionStoreUnavailable:
		return "ADOPTION_STORE_UNAVAILABLE"
	case CommissionAdoptionSegmentStoreUnavailable:
		return "SEGMENT_STORE_UNAVAILABLE"
	case CommissionAdoptionCommissionStoreUnavailable:
		return "COMMISSION_STORE_UNAVAILABLE"
	case CommissionAdoptionDoorbellUnavailable:
		return "DOORBELL_UNAVAILABLE"
	case CommissionAdoptionSegmentLockUnavailable:
		return "OCCURRENCE_REGISTRY_UNAVAILABLE"
	case CommissionAdoptionSelfPerformanceStoreUnavailable:
		return "SELF_PERFORMANCE_STORE_UNAVAILABLE"
	default:
		return ""
	}
}

// AdoptSegmentCommissionCommand 携带一次采用声明：哪一段、在哪一份委托下、由哪一家履约。服务方由登记方声明、与委托的服务
// 提供方核对，不从委托抄过来——抄过来就核不出指错了委托。
type AdoptSegmentCommissionCommand struct {
	TenantID   domain.TenantID
	Segment    string
	Commission string
	Provider   string
	// AfterGeneration 是新一代接在哪一代之后，只在这一段的上一代采用已被解除时必填（ADR-0232 决定一）；首次采用为零。
	AfterGeneration int
	// AdoptedBy 是作出采用决定的操作者，可缺，只进审计（ADR-0303 复核记录）：不进内容摘要，另一位操作者原样重交仍是已有。
	AdoptedBy string
}

type CommissionAdoptionResult struct {
	outcome            CommissionAdoptionOutcome
	reason             CommissionAdoptionUndecidedReason
	adoption           ports.SegmentCommissionAdoptionRecord
	hasAdoption        bool
	commission         ports.TransportCommissionRecord
	hasCommission      bool
	commissionProvider domain.ServiceProviderReference
	segmentStartBasis  domain.ParticipationBasisReference
	segmentStartedAt   time.Time
	continuation       string
	withdrawal         ports.SegmentCommissionAdoptionWithdrawalRecord
	hasWithdrawal      bool
	selfPerformance    ports.SegmentSelfPerformanceRecord
	// cause 与 field 只随`未受理`：哪一格不成立、为什么，给提交的人改单用。管理台原样示出，不据此分支。
	cause string
	field string
}

// NotAcceptedCause 与 NotAcceptedField 只随`未受理`在场：前者一句中文原因，后者是请求里不成立的那一格（输入层面的拒绝才有）。
func (result CommissionAdoptionResult) NotAcceptedCause() string { return result.cause }
func (result CommissionAdoptionResult) NotAcceptedField() string { return result.field }

func commissionAdoptionNotAccepted(cause, field string) CommissionAdoptionResult {
	return CommissionAdoptionResult{outcome: CommissionAdoptionNotAccepted, cause: cause, field: field}
}

func (result CommissionAdoptionResult) Outcome() CommissionAdoptionOutcome {
	return result.outcome
}

// UndecidedReason 只在`未决`时非零。
func (result CommissionAdoptionResult) UndecidedReason() CommissionAdoptionUndecidedReason {
	return result.reason
}

// Adoption 在采用成立、已有采用与采用冲突时交回在册那一份连线——冲突时是段上已有的那一份，不是这次送来的。
func (result CommissionAdoptionResult) Adoption() (ports.SegmentCommissionAdoptionRecord, bool) {
	return result.adoption, result.hasAdoption
}

// Commission 在采用成立时交回委托此刻的样子：已开始，开始依据是已采用各段首个参与里最早的那一条；在`取消晚于开始`时交回
// 在册那一份已取消的委托，登记方拿它的取消时刻与 SegmentStart 对照。
func (result CommissionAdoptionResult) Commission() (ports.TransportCommissionRecord, bool) {
	return result.commission, result.hasCommission
}

// SegmentStart 只在`取消晚于开始`时有值：这一段的首个当前参与——它的入场时刻不晚于委托的取消时刻，两份事实相抵的就是这一对。
func (result CommissionAdoptionResult) SegmentStart() (domain.ParticipationBasisReference, time.Time, bool) {
	return result.segmentStartBasis, result.segmentStartedAt, result.outcome == CommissionAdoptionCancelledAfterStart
}

// CommissionProvider 只在`服务方不符`时有值：委托的服务提供方。登记方据此决定改服务方还是改指委托。
func (result CommissionAdoptionResult) CommissionProvider() (domain.ServiceProviderReference, bool) {
	return result.commissionProvider, result.outcome == CommissionAdoptionProviderMismatch
}

func (result CommissionAdoptionResult) ContinuationReference() string {
	return result.continuation
}

// Withdrawal 只在`已被解除`时有值：这一段最近那一次解除。
func (result CommissionAdoptionResult) Withdrawal() (ports.SegmentCommissionAdoptionWithdrawalRecord, bool) {
	return result.withdrawal, result.hasWithdrawal
}

// SelfPerformance 只在`段已声明自营`时有值：段上那一代当前声明。
func (result CommissionAdoptionResult) SelfPerformance() (ports.SegmentSelfPerformanceRecord, bool) {
	return result.selfPerformance, result.outcome == CommissionAdoptionSegmentSelfPerformed
}

// AdoptSegmentCommissionDeps 全部必备。Doorbell 是采用成立时交给实际履约补形成的那封门铃（ADR-0231 决定一）。
type AdoptSegmentCommissionDeps struct {
	Adoptions        ports.SegmentCommissionAdoptionStore
	Segments         ports.FulfillmentSegmentView
	Commissions      ports.TransportCommissionStore
	StartAdvancement ports.TransportCommissionStartAdvancement
	Doorbell         ports.SegmentCommissionAdoptionHandoff
	// CommissionHold 在读委托之前取它「开始」的锁，与解除采用排先后（ADR-0232 决定六）。必备：缺了它，一笔判「不动」的采用与一笔把
	// 开始撤回的解除并发时，会留下段挂在一份已回到已提交的委托上。
	CommissionHold ports.TransportCommissionStartHold
	// Withdrawals 读这一段最近一次解除，判新一代该接在哪一代之后（ADR-0232 决定一）。必备：缺了它，解除之后那一次旧采用请求原样
	// 重交就会悄悄落成新一代、让委托重新开始。
	Withdrawals ports.SegmentCommissionAdoptionWithdrawalStore
	// SegmentLock 是这一段实际履约范围的发生项锁，与自营声明共用；SelfPerformances 在锁下读这一段有没有当前自营声明。两者必备：缺了
	// 锁，一笔采用与一笔自营声明并发时各读不到对方，段上会同时挂着外包与自营。
	SegmentLock      ports.ChargeOccurrenceScopeHold
	SelfPerformances ports.SegmentSelfPerformanceView
	Clock            ports.Clock
}

type AdoptSegmentCommissionHandler struct {
	deps AdoptSegmentCommissionDeps
}

func NewAdoptSegmentCommissionHandler(deps AdoptSegmentCommissionDeps) *AdoptSegmentCommissionHandler {
	return &AdoptSegmentCommissionHandler{deps: deps}
}

// Adopt 登记一次采用（ADR-0204）：声明过构造门 → 取段锁 → 按（租户、段）分已有与冲突 → 段正声明着自营即拒 → 这一段解除过就核新一代
// 接在哪一代之后（ADR-0232 决定一）→ 段在册 → 取委托的开始锁、委托在册 → 领域判服务方、取消、
// 首个参与与开始先后 → 落连线 → 把委托的开始写成已采用各段首个参与里最早的那一条（尚未开始的标开始，开始晚于这一段的
// 前移，其余不动）。
//
// 已有与冲突判在两项读之前：那一格答的是「这一段采用的是谁」，段与委托此后变成什么样都不改它——委托事后被另一段先开始了，
// 原样重放仍是原连线。
//
// 连线先落、委托后写：同一段的两份采用并发到达时，后到者在落连线那一步就撞上主键，什么都没写；委托与取消或另一段的采用并发
// 时，写开始那一笔的 WHERE 只认还配得上这次写的行，没写上就读回、按此刻的委托重判一遍——重判与首判是同一个领域函数，并发
// 窗口里的答法因此与没有并发时一致。**本编排答`采用成立`以外的任一格时，装配必须整笔回滚**：其余各格都不该留下任何写入，
// 而读回发现委托刚被取消的两格，连线已经落了。
//
// 采用成立时同一笔交一封门铃（ADR-0231 决定一）：段上在采用之前已结束的参与，自动形成那一路判的时候段还没采用委托，答的是「段没有
// 采用连线」，没有东西回头再问；门铃让派发进程把它们逐件交回同一个形成后半。只交门铃、不在这一笔里形成：形成要回问 party-commercial，
// 读不动时采用不该跟着失败（ADR-0207 决定七前半句）。门铃入不了队答未决、整笔回滚——采用落了而门铃没交，那几件就又没人管了。
// 已有与冲突两格不交：门铃在采用成立的那一笔里已经交过。
func (handler *AdoptSegmentCommissionHandler) Adopt(
	ctx context.Context,
	command AdoptSegmentCommissionCommand,
) (CommissionAdoptionResult, error) {
	segmentRef, err := domain.NewFulfillmentSegmentReference(command.Segment)
	if err != nil {
		return commissionAdoptionNotAccepted("运输段标识不成立", "segment"), nil
	}
	commissionRef, err := domain.NewTransportCommissionReference(command.Commission)
	if err != nil {
		return commissionAdoptionNotAccepted("运输委托标识不成立", "commission"), nil
	}
	provider, err := domain.NewServiceProviderReference(command.Provider)
	if err != nil {
		return commissionAdoptionNotAccepted("服务方标识不成立", "provider"), nil
	}
	adoptedBy, err := domain.OptionalRegistrantReference(command.AdoptedBy)
	if err != nil {
		return commissionAdoptionNotAccepted("采用人标识不成立", "adoptedBy"), nil
	}
	digest, err := domain.CanonicalizeSegmentCommissionAdoptionPayload(command.Commission, command.Provider)
	if err != nil {
		return CommissionAdoptionResult{}, err
	}
	scope, err := domain.SegmentOccurrenceScope(segmentRef)
	if err != nil {
		return commissionAdoptionNotAccepted("这个运输段标识当不了费用发生的范围", "segment"), nil
	}
	if handler.deps.SegmentLock == nil || handler.deps.SelfPerformances == nil {
		return CommissionAdoptionResult{}, errors.New("transport fulfillment: segment commission adoption is wired without the segment lock or the self-performance register")
	}
	// 段锁先于委托的开始锁，与解除采用同一次序，不成环。
	if err := handler.deps.SegmentLock.HoldOccurrenceScope(ctx, command.TenantID, domain.ActualFulfillmentOccurrence, scope); err != nil {
		return commissionAdoptionUndecided(CommissionAdoptionSegmentLockUnavailable, command.Segment), nil
	}

	key := ports.SegmentCommissionAdoptionKey{TenantID: command.TenantID, Segment: segmentRef}
	existing, found, err := handler.deps.Adoptions.FindBySegment(ctx, key)
	if err != nil {
		return commissionAdoptionUndecided(CommissionAdoptionStoreUnavailable, command.Segment), nil
	}
	if found {
		return answerFromStoredCommissionAdoption(existing, digest, command.Segment), nil
	}
	selfPerformance, declared, err := handler.deps.SelfPerformances.FindLatestSelfPerformance(ctx, ports.SegmentSelfPerformanceKey{TenantID: command.TenantID, Segment: segmentRef})
	if err != nil {
		return commissionAdoptionUndecided(CommissionAdoptionSelfPerformanceStoreUnavailable, command.Segment), nil
	}
	if declared && selfPerformance.Current() {
		return CommissionAdoptionResult{outcome: CommissionAdoptionSegmentSelfPerformed, selfPerformance: selfPerformance}, nil
	}
	generation, refused, err := handler.nextGeneration(ctx, key, command)
	if err != nil || refused.outcome != CommissionAdoptionOutcomeInvalid {
		return refused, err
	}

	segment, found, err := handler.deps.Segments.FindByKey(ctx, ports.FulfillmentSegmentKey{TenantID: command.TenantID, Segment: segmentRef})
	if err != nil {
		return commissionAdoptionUndecided(CommissionAdoptionSegmentStoreUnavailable, command.Segment), nil
	}
	if !found {
		return CommissionAdoptionResult{outcome: CommissionAdoptionSegmentNotFound}, nil
	}
	commissionKey := ports.TransportCommissionKey{TenantID: command.TenantID, Commission: commissionRef}
	if handler.deps.CommissionHold == nil {
		return CommissionAdoptionResult{}, errors.New("transport fulfillment: segment commission adoption is wired without the commission start hold")
	}
	if err := handler.deps.CommissionHold.HoldCommissionStart(ctx, commissionKey); err != nil {
		return commissionAdoptionUndecided(CommissionAdoptionCommissionStoreUnavailable, command.Segment), nil
	}
	commission, found, err := handler.deps.Commissions.FindByKey(ctx, commissionKey)
	if err != nil {
		return commissionAdoptionUndecided(CommissionAdoptionCommissionStoreUnavailable, command.Segment), nil
	}
	if !found {
		return CommissionAdoptionResult{outcome: CommissionAdoptionCommissionNotFound}, nil
	}

	adoption, adopted, change, err := domain.AdoptCommissionForSegment(segment.Segment, commission.Commission, provider)
	if err != nil {
		return refusedCommissionAdoption(err, segment.Segment, commission), nil
	}

	now := handler.deps.Clock.Now()
	// 号格取自刚读到的委托（ADR-0355 决定十一）：采用册不存它，答复里的委托引用照它带号。
	numbering := commission.DocumentNumber
	record := ports.SegmentCommissionAdoptionRecord{
		Key: key, ContentDigest: digest, Adoption: adoption, RecordedAt: now, Generation: generation, AdoptedBy: adoptedBy,
		CommissionDocumentNumber: &numbering,
	}
	saved, err := handler.deps.Adoptions.Save(ctx, record)
	if err != nil {
		return commissionAdoptionUndecided(CommissionAdoptionStoreUnavailable, command.Segment), nil
	}
	switch saved {
	case ports.AdoptionSaved:
	case ports.AdoptionAlreadyRegistered:
		// 同一段并发首交的输家照样按摘要分已有与冲突：先到者采用的可能是另一份委托，读回赢家就答「已有」会把冲突吞掉。
		winner, found, err := handler.deps.Adoptions.FindBySegment(ctx, key)
		if err != nil || !found {
			return commissionAdoptionUndecided(CommissionAdoptionStoreUnavailable, command.Segment), nil
		}
		return answerFromStoredCommissionAdoption(winner, digest, command.Segment), nil
	default:
		return CommissionAdoptionResult{}, fmt.Errorf("%w: %d", ErrUnexpectedAdoptionSave, saved)
	}

	current := commission
	// 每一次没写上都说明委托在读与写之间被另一笔改过：首次开始没标上，是另一段先开始了它或它先被取消了；前移没落上，是另一段
	// 已把开始带到不晚于这一次。前者重判后至多再前移一次，后者重判即不动，所以三轮必定收口，再多就是委托册违约。
	for attempt := 0; attempt < maxCommissionStartAttempts; attempt++ {
		next := current
		next.Commission = adopted
		next.RecordedAt = now
		var written bool
		switch change {
		case domain.CommissionStartKept:
			return handler.ringAdopted(ctx, record, current, command.Segment)
		case domain.CommissionStartMarked:
			written, err = handler.deps.Commissions.Replace(ctx, next)
		case domain.CommissionStartAdvanced:
			written, err = handler.deps.StartAdvancement.AdvanceStart(ctx, next)
		default:
			return CommissionAdoptionResult{}, fmt.Errorf("%w: start change %d", ErrUnexpectedCommissionSave, change)
		}
		if err != nil {
			return commissionAdoptionUndecided(CommissionAdoptionCommissionStoreUnavailable, command.Segment), nil
		}
		if written {
			return handler.ringAdopted(ctx, record, next, command.Segment)
		}
		var found bool
		current, found, err = handler.deps.Commissions.FindByKey(ctx, commissionKey)
		if err != nil {
			return commissionAdoptionUndecided(CommissionAdoptionCommissionStoreUnavailable, command.Segment), nil
		}
		if !found {
			return CommissionAdoptionResult{}, fmt.Errorf("%w: %s", ErrAdoptedCommissionVanished, commissionRef)
		}
		// 先被取消的就采用不成，连线已落，靠装配整笔回滚撤掉；按业务时间分「开始之前取消」与「开始之后才登记取消」两格，与
		// 没有并发时同一个判法。
		_, adopted, change, err = domain.AdoptCommissionForSegment(segment.Segment, current.Commission, provider)
		if err != nil {
			return refusedCommissionAdoption(err, segment.Segment, current), nil
		}
	}
	return CommissionAdoptionResult{}, fmt.Errorf("%w: commission %s start not settled after %d attempts", ErrUnexpectedCommissionSave, commissionRef, maxCommissionStartAttempts)
}

// ringAdopted 交采用成立的那封门铃，再答`采用成立`。
func (handler *AdoptSegmentCommissionHandler) ringAdopted(
	ctx context.Context,
	record ports.SegmentCommissionAdoptionRecord,
	commission ports.TransportCommissionRecord,
	subject string,
) (CommissionAdoptionResult, error) {
	if err := handler.deps.Doorbell.HandOffSegmentCommissionAdoption(ctx, ports.SegmentCommissionAdoptedIntent{Record: record}); err != nil {
		return commissionAdoptionUndecided(CommissionAdoptionDoorbellUnavailable, subject), nil
	}
	return CommissionAdoptionResult{outcome: CommissionAdopted, adoption: record, hasAdoption: true, commission: commission, hasCommission: true}, nil
}

// nextGeneration 判这一次采用是这一段的第几代：从没解除过是第一代，请求不必点名；上一代已解除，请求必须点名接在那一代之后，缺了或
// 点错答`已被解除`并回显那一次解除，不落新一代——只凭（段、委托、服务方）分不出解除之后那一次是新的决定，还是解除之前那一次被原样
// 重交（ADR-0232 决定一）。
func (handler *AdoptSegmentCommissionHandler) nextGeneration(
	ctx context.Context,
	key ports.SegmentCommissionAdoptionKey,
	command AdoptSegmentCommissionCommand,
) (int, CommissionAdoptionResult, error) {
	if handler.deps.Withdrawals == nil {
		return 0, CommissionAdoptionResult{}, errors.New("transport fulfillment: segment commission adoption is wired without the withdrawal register")
	}
	latest, withdrawn, err := handler.deps.Withdrawals.FindLatestWithdrawal(ctx, key)
	if err != nil {
		return 0, commissionAdoptionUndecided(CommissionAdoptionStoreUnavailable, command.Segment), nil
	}
	if !withdrawn {
		if command.AfterGeneration != 0 {
			return 0, commissionAdoptionNotAccepted("这一段从没解除过采用，不该带接在哪一代之后", "afterGeneration"), nil
		}
		return 1, CommissionAdoptionResult{}, nil
	}
	if command.AfterGeneration != latest.Withdrawal.Generation() {
		return 0, CommissionAdoptionResult{outcome: CommissionAdoptionAlreadyWithdrawn, withdrawal: latest, hasWithdrawal: true}, nil
	}
	return latest.Withdrawal.Generation() + 1, CommissionAdoptionResult{}, nil
}

// maxCommissionStartAttempts 是写委托开始的轮数上限，理由见 Adopt 里那一轮循环的注释。
const maxCommissionStartAttempts = 3

// refusedCommissionAdoption 把领域判不过的那一格翻成答复。`取消晚于开始`回显在册的委托与这一段的首个参与：登记方要拿两个
// 时刻对照，才知道该更正取消还是更正控制事实。
func refusedCommissionAdoption(
	err error,
	segment domain.ActualFulfillmentSegment,
	commission ports.TransportCommissionRecord,
) CommissionAdoptionResult {
	switch {
	case errors.Is(err, domain.ErrAdoptionProviderMismatch):
		return CommissionAdoptionResult{outcome: CommissionAdoptionProviderMismatch, commissionProvider: commission.Commission.Provider()}
	case errors.Is(err, domain.ErrCommissionCancelledAfterStart):
		first, _ := segment.FirstEffectiveParticipation()
		return CommissionAdoptionResult{
			outcome:           CommissionAdoptionCancelledAfterStart,
			commission:        commission,
			hasCommission:     true,
			segmentStartBasis: first.EntryBasis(),
			segmentStartedAt:  first.EnteredAt(),
		}
	case errors.Is(err, domain.ErrCommissionNotAdoptable):
		return CommissionAdoptionResult{outcome: CommissionNotAdoptable}
	case errors.Is(err, domain.ErrSegmentWithoutEffectiveParticipation):
		return CommissionAdoptionResult{outcome: CommissionAdoptionSegmentWithoutParticipation}
	case errors.Is(err, domain.ErrSegmentStartedBeforeCommission):
		return CommissionAdoptionResult{outcome: CommissionAdoptionSegmentStartedBeforeCommission}
	default:
		return commissionAdoptionNotAccepted("这一段或这份委托的内容判不过采用", "")
	}
}

// answerFromStoredCommissionAdoption 按段上已有的那一份作答：同一对（委托、服务方）是重放，异是冲突——一段至多采用一份委托，不按最后
// 到达顶替；认不出摘要形状答未决。两格都回显在册那一份。
func answerFromStoredCommissionAdoption(stored ports.SegmentCommissionAdoptionRecord, digest, subject string) CommissionAdoptionResult {
	switch domain.CompareStoredDigest(stored.ContentDigest, digest, "") {
	case domain.SamePayload:
		return CommissionAdoptionResult{outcome: CommissionAdoptionExisting, adoption: stored, hasAdoption: true}
	case domain.DifferentPayload:
		return CommissionAdoptionResult{outcome: CommissionAdoptionConflict, adoption: stored, hasAdoption: true}
	default:
		return commissionAdoptionUndecided(CommissionAdoptionStoreUnavailable, subject)
	}
}

func commissionAdoptionUndecided(reason CommissionAdoptionUndecidedReason, subject string) CommissionAdoptionResult {
	return CommissionAdoptionResult{
		outcome:      CommissionAdoptionUndecided,
		reason:       reason,
		continuation: commissionContinuation("SEGMENT_COMMISSION_ADOPTION", reason.String(), subject),
	}
}
