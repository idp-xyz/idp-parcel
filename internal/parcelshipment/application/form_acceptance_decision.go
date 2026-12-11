package application

import (
	"context"
	"errors"
	"fmt"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// AcceptanceDecisionOutcome 是形成接受决定这一步的应用处理结果。它只有两个取值：形成了
// 决定，或者本轮没形成。接受与拒绝的区别在委托的生命周期状态里，不在这里再复制一份——
// 复制过来就得靠两处判断回答「到底决定了没有」。
type AcceptanceDecisionOutcome uint8

const (
	AcceptanceDecisionOutcomeInvalid AcceptanceDecisionOutcome = iota
	AcceptanceDecided
	AcceptanceUndecided
)

func (outcome AcceptanceDecisionOutcome) String() string {
	switch outcome {
	case AcceptanceDecided:
		return "DECIDED"
	case AcceptanceUndecided:
		return "UNDECIDED"
	default:
		return ""
	}
}

type FormAcceptanceDecisionCommand struct {
	Identity          domain.SourceIdentity
	ShipmentRequestID domain.ShipmentRequestID
	SubmissionVersion domain.SubmissionVersionID
}

type FormAcceptanceDecisionResult struct {
	outcome        AcceptanceDecisionOutcome
	state          domain.ShipmentRequestState
	decision       domain.AcceptanceDecision
	hasDecision    bool
	reason         JudgmentPendingReason
	continuation   domain.OwnershipContinuationReference
	compensation   domain.OwnershipContinuationReference
	handoff        domain.OwnershipContinuationReference
	releaseRefused bool
}

func (result FormAcceptanceDecisionResult) Outcome() AcceptanceDecisionOutcome {
	return result.outcome
}

// State 是本轮之后委托的生命周期状态。未形成决定时它是`已提交`——用例把`尚未决定`定为应用
// 处理结果而不是委托的新终局状态。
func (result FormAcceptanceDecisionResult) State() domain.ShipmentRequestState {
	return result.state
}

// AcceptanceDecision 只在本轮形成了决定时给出。未决时若照样交回一个零值决定，下游会读到一份
// 既非接受也非拒绝的空决定，而空决定最容易被当成没有障碍。
func (result FormAcceptanceDecisionResult) AcceptanceDecision() (domain.AcceptanceDecision, bool) {
	return result.decision, result.hasDecision
}

func (result FormAcceptanceDecisionResult) PendingReason() JudgmentPendingReason {
	return result.reason
}

func (result FormAcceptanceDecisionResult) ContinuationReference() domain.OwnershipContinuationReference {
	return result.continuation
}

// CompensationReference 在接受已确定不成立的那一版留下的资金释放没能确定完成时给出：拒绝
// 已成立，或这一版已停进`等待受控补充`（那时本轮结果是未决，与 ContinuationReference 同时在场）。
// 它与 ContinuationReference 分开：后者续办的是尚未形成的决定，前者续办的是释放这件随附事项。
// 合成一个会让调用方分不清该重判还是该重放。
func (result FormAcceptanceDecisionResult) CompensationReference() domain.OwnershipContinuationReference {
	return result.compensation
}

// ControlReleaseNotAccepted 报告接受已确定不成立的那一版（拒绝已成立，或已停进`等待受控补充`）随附释放里有一笔提供方
// 确定不受理，已记进释放未受理册待人处理（ADR-0282 决定二）。决定与暂停都不因它回滚。读到已撤回或已拒绝的委托而放它各版
// 的占用时同此（ADR-0290 决定二）。
func (result FormAcceptanceDecisionResult) ControlReleaseNotAccepted() bool {
	return result.releaseRefused
}

// DecisionHandoffReference 只在决定已经成立、而它的发布意图没能确定交出时给出。与
// CompensationReference 平行，也同样与 ContinuationReference 分开：三者续办的分别是发布、
// 补偿与尚未形成的决定，合成一个会让调用方分不清该重放哪一件（`AT-PS-013`）。
func (result FormAcceptanceDecisionResult) DecisionHandoffReference() domain.OwnershipContinuationReference {
	return result.handoff
}

// FormAcceptanceDecisionDeps 收拢本编排的协作方。用结构体而不是位置参数：一排同为接口的
// 参数在调用点认不出谁是谁，理由与 CommercialBasisSnapshotSpec 相同（不写个数——那种计数
// 过期时没有任何东西会变红）。
type FormAcceptanceDecisionDeps struct {
	Requests     ports.ShipmentRequestRepository
	Commercial   ports.CommercialBasisResolver
	Reachability ports.ReachabilityRevalidator
	// Rejudge 是重校答`已换代`或`判断未找回`时重新请求判断的那一口，与可达性那一步问的是同一个权威。没接时
	// 两格照旧停下交回原因。
	Rejudge   ports.ReachabilityAssessor
	Judgments ports.RecordedJudgmentReader
	Recorder  ports.AcceptanceJudgmentRecorder
	Release   ports.PreAcceptanceControlRelease
	// Refusals 是释放未受理册：拒绝或停进`等待受控补充`之后随附释放被提供方确定不受理时记在这里交人处理。
	Refusals ports.ControlReleaseRefusalRegister
	// RefusalHandlings 只有接受链开头放被取代各版那一步读：提供方对某一笔确定不受理、而那一笔人已处理（核对后在结算侧放掉，或标记已在别处
	// 处理）时，链凭留痕认出这一笔并放行（ADR-0293 决定四）。不接它，被取代版本的拒收一律上抛（ADR-0282 决定三）。
	RefusalHandlings ports.ControlReleaseRefusalHandlingView
	// ScopeLock 在保存会带出释放的决定（拒绝、停进`等待受控补充`）之前、以及读到已终结的委托而要放它各版的占用之前，取占用
	// 所在作用域的锁，锁序见 ports.PreAcceptanceControlScopeLock 头注。接受链里这些锁施加与链开头放被取代各版时已取过，这里
	// 是重入；不依赖上游取过，单驱形成决定这一步时先 S 后 R 照样成立。
	ScopeLock  ports.PreAcceptanceControlScopeLock
	Downstream ports.AcceptanceDecisionHandoff
	// Supplement 在停进等待受控补充并落库之后、同一事务交出信封。没接时暂停仍成立，信封不发。
	Supplement ports.CustomerSupplementHandoff
	Identities ports.AcceptanceDecisionIdentity
	Clock      ports.Clock
}

type FormAcceptanceDecisionHandler struct {
	deps FormAcceptanceDecisionDeps
}

func NewFormAcceptanceDecisionHandler(deps FormAcceptanceDecisionDeps) *FormAcceptanceDecisionHandler {
	return &FormAcceptanceDecisionHandler{deps: deps}
}

// Handle 把接受判断任务上已采用的权威判断装配成校验结果，交给委托聚合形成一次接受、拒绝
// 或`尚未决定`。
//
// 它自己不判任何一组：三值可达性与财务控制结果由各自的权威上下文形成，本编排只做翻译与
// 装配。哪个取值算失败写在领域的翻译函数里，覆盖够不够写在聚合的 Decide 里——两者都不在
// 这里，因为它们是接受语言的一部分而不是编排顺序的一部分。
func (handler *FormAcceptanceDecisionHandler) Handle(
	ctx context.Context,
	command FormAcceptanceDecisionCommand,
) (FormAcceptanceDecisionResult, error) {
	request, found, err := handler.deps.Requests.FindBySourceIdentity(ctx, command.Identity)
	if err != nil {
		return handler.undecided(ctx, command, ShipmentRequestUnavailable, domain.ShipmentRequestStateInvalid), nil
	}
	if !found {
		// 命令指名了一份不存在的委托。这不是依赖答不出，而是调用方对世界的判断就是错的，
		// 因此上抛而不是形成未决——给它一个业务取值，编程错误就会安静地混进未决统计。
		//
		// 接 HTTP 时这条错误映射为 CONTEXT 的`统一不可见结果`，答 404（ADR-0022）：FindBySourceIdentity 的
		// 否定结果本就不区分「不存在」与「属于另一个租户或客户账户」，404 正是这两者的同答；会把对象
		// 存在与否透露给越权调用方的，是在传输层把这两者拆成两格。
		return FormAcceptanceDecisionResult{}, fmt.Errorf("form acceptance decision: %w", domain.ErrInvalidShipmentRequest)
	}

	// 接受（或拒绝）已经越过提交边界时，本编排只交回那一份历史决定。`UC-PC-002` 步骤 8
	// 的重校验是提交前窗口（`AT-PC-026`）；提交后再拿退役/替代后的视图去审，会把已冻结的
	// 快照改写成未决——那正是 `AT-PC-025` 禁止的追溯改写。并发下 Find 读到尚未
	// 落库的旧像时，随后的保存撞仓储的修订闸门，整轮回滚重投，重投读到的就是那一份历史决定。
	//
	// 已撤回的委托同走这一支：撤回占着同一个决定边界却不是接受或拒绝决定，`AcceptanceDecision` 对它报告缺席，
	// 不单独认出来就要先走完依据重校验与签发决定标识，才在 Decide 处撞上边界；那一路上耗掉的标识没有任何决定会用它。
	if _, formed := request.AcceptanceDecision(); formed || request.State() == domain.ShipmentRequestWithdrawn {
		return handler.existing(ctx, command, request), nil
	}

	// 判断先读回来，因为它带着这些判断所采用的那次解析——提交决定前该走重解还是首次解析，
	// 由它决定。依据不再适用时也要读：先前可能已经形成过冻结（`AT-PC-026` 的提交前失效），
	// 而拒绝要按原关联把它解除。资金不会因为解析结论变了就自己回来。
	// 只读本命令指名的提交版本：决定针对当前版本形成，旧版的判断不进它（ADR-0045）。
	recorded, err := handler.deps.Judgments.LoadRecordedJudgments(
		ctx, command.Identity.TenantID(), command.ShipmentRequestID, command.SubmissionVersion)
	if err != nil {
		return handler.undecided(ctx, command, RecordedJudgmentsUnavailable, request.State()), nil
	}

	resolution, stalled, err := handler.revalidateOrResolve(ctx, command, recorded.AdoptedCommercialResolution)
	if err != nil {
		return handler.undecided(ctx, command, CommercialBasisUnavailable, request.State()), nil
	}
	if stalled != PendingReasonNone {
		// 重校验那一步自己就停住了本轮，且它比这里更清楚停在哪一格。原因由它交回而不是在这里
		// 按一个布尔重新推断：第三阶段有三种停法（依据被推翻、标识不被承认、入参立不起来），
		// 恢复动作虽然都由本方发起，未决统计与续办引用却必须分得开。压成一个布尔，三者会共用
		// 同一条续办引用，调用方按引用查回来的是另一种缺口。
		return handler.undecided(ctx, command, stalled, request.State()), nil
	}
	if resolution.Applicability == domain.CommercialApplicabilityUndetermined {
		return handler.undecided(ctx, command, CommercialBasisUndetermined, request.State()), nil
	}
	commercialChecks, err := domain.CommercialBasisChecksFor(resolution.Applicability, resolution.Reason)
	if err != nil {
		return FormAcceptanceDecisionResult{}, fmt.Errorf("translate commercial basis: %w", err)
	}
	basis := resolution.Snapshot

	// 复核策略只在依据适用时才成为门：确定性不通过要形成拒绝，而拒绝不依赖规则包的其余
	// 声明——没有适用依据的解析本来也带不出复核策略，卡在这里等于让那个结论永远决定不了。
	if resolution.Applicability == domain.CommerciallyApplicable && !basis.ManualReviewPolicy().Declared() {
		return handler.undecided(ctx, command, ManualReviewPolicyNotDeclared, request.State()), nil
	}

	// 逐成员看：该成员已有判断，却没有一份是在当前采用的解析下形成的。这与下面的网络视图换代
	// （`AT-PS-037`）不是同一个缺口。续办引用按原因派生，压进同一格会让两种缺口共用一条引用。
	if recorded.ReachabilityStaleResolution {
		return handler.undecided(ctx, command, ReachabilityJudgmentFormedUnderAnotherResolution, request.State()), nil
	}
	// 可达性判断同属提交前重校窗口（`AT-PS-037`）：判断形成后网络视图换代的，原结果不再
	// 用于接受。提交后的视图变化不追溯——已决定的委托在上面的早退分支就交回了历史决定。
	current, reachabilityStall, err := handler.revalidateReachability(ctx, command, request, recorded.Reachability)
	if err != nil {
		return FormAcceptanceDecisionResult{}, err
	}
	if reachabilityStall != PendingReasonNone {
		return handler.undecided(ctx, command, reachabilityStall, request.State()), nil
	}
	recorded.Reachability = current

	checks, err := assembleChecks(recorded, basis.PendingRoutingAllowance())
	if err != nil {
		return FormAcceptanceDecisionResult{}, fmt.Errorf("assemble acceptance checks: %w", err)
	}
	checks = append(commercialChecks, checks...)

	// 「必要资料」组只在依据适用、规则包声明它适用时判（ADR-0376 决定一）：判法与条件都已在领域与依据快照里，这里不读任何
	// 依赖，只把那一组的结果并进本轮。没声明就不出这一组的结果——出了会让一份不要求它的委托多一道判断。
	if resolution.Applicability == domain.CommerciallyApplicable && basis.Applicable().Includes(domain.RequiredDocumentCheck) {
		documents, err := request.RequiredDocumentChecks(basis.SubmissionConditions())
		if err != nil {
			return FormAcceptanceDecisionResult{}, fmt.Errorf("judge required documents: %w", err)
		}
		checks = append(checks, documents...)
	}
	// 「成员基线」同样只在声明了适用时出结果，理由同上。
	if resolution.Applicability == domain.CommerciallyApplicable && basis.Applicable().Includes(domain.MemberBaselineCheck) {
		baseline, err := request.MemberBaselineChecks()
		if err != nil {
			return FormAcceptanceDecisionResult{}, fmt.Errorf("judge member baseline: %w", err)
		}
		checks = append(checks, baseline...)
	}

	decisionID, err := handler.deps.Identities.NextAcceptanceDecisionID(ctx)
	if err != nil {
		return handler.undecided(ctx, command, DecisionIdentityUnavailable, request.State()), nil
	}

	decided, err := request.Decide(domain.AcceptanceDecisionSpec{
		DecisionID: decisionID,
		Checks:     checks,
		Basis:      basis,
		DecidedAt:  handler.deps.Clock.Now(),
	})
	if err != nil {
		// 同一提交版本已经有决定是业务答案而非故障：用例要求并发处理返回同一结果，调用方
		// 据以读取原决定，而不是当作故障重试。这是防御分支：已有接受或拒绝决定与已撤回在入口都已交给 existing，
		// 内存里的聚合上 Decide 也读不到别处刚落库的决定，正常到不了这里。
		if errors.Is(err, domain.ErrDecisionAlreadyFormed) {
			return handler.existing(ctx, command, request), nil
		}
		return FormAcceptanceDecisionResult{}, fmt.Errorf("decide: %w", err)
	}

	decision, formed := decided.AcceptanceDecision()
	if !formed {
		// 聚合看过全部校验后仍未形成决定：有待判断的组、有未被判断的成员或适用组，或者
		// 规则要求的人工复核尚未完成。委托保持`已提交`，任务继续可续办。
		reason := pendingReasonFor(decided)
		if reason == ManualReviewPending || reason == CustomerSupplementPending || reason == AuthorizedDispositionPending {
			return handler.pauseForExternalResume(ctx, command, request, decided, reason, recorded.FinancialControl)
		}
		return handler.undecided(ctx, command, reason, request.State()), nil
	}
	// 拒绝之后要放这份委托各版的占用：保存委托（R）之前先取作用域锁（S），与接受链其余各步先 S 后 R 同序。取不到锁与保存不了
	// 同一格：决定尚未形成。接受与停进别的等待态不释放，不取。
	if decided.State() == domain.ShipmentRequestRejected {
		if err := handler.occupationRelease(command).lockScopesBeforeSave(ctx, decided); err != nil {
			return handler.undecided(ctx, command, DecisionNotRecorded, request.State()), nil
		}
	}
	saved, err := handler.deps.Requests.Save(ctx, command.Identity, decided)
	if err != nil {
		// 决定没能越过提交边界就不算形成。交回一个没落库的接受，下游会按一份查不回来的
		// 接受基线继续办。
		//
		// 这里不释放冻结：保存失败时接受成没成立无从确定，而释放要求「接受确定未成立」。
		// 不确定就释放，会把一次其实已经落库的接受连同它合法占用的资金一起放掉。
		return handler.undecided(ctx, command, DecisionNotRecorded, request.State()), nil
	}
	if saved != ports.ShipmentRequestSaved {
		// 本方这次决定确定没落库，但抢先那一方写下了什么本方并不知道——可能正是一次接受。
		// 所以这一支同样不释放冻结，而且理由比上一支更硬：那里是「成没成立无从确定」，这里
		// 确知有人写了东西。
		//
		// 交回的 state 是**读取时**那一份，不是库里此刻那一份——冲突恰恰意味着后者已经变了。
		// 这里不为它多读一次：恢复动作本就是重读再重放，而本编排以 FindBySourceIdentity
		// 开头，续办重入时自然会读到新的那一份。
		reason, err := saveStallReason(saved)
		if err != nil {
			return FormAcceptanceDecisionResult{}, err
		}
		return handler.undecided(ctx, command, reason, request.State()), nil
	}

	compensation, refused := handler.releaseIfRejected(ctx, command, decided, recorded.FinancialControl)
	return FormAcceptanceDecisionResult{
		outcome:        AcceptanceDecided,
		state:          decided.State(),
		decision:       decision,
		hasDecision:    true,
		compensation:   compensation,
		handoff:        handler.handOffDecision(ctx, command, decided),
		releaseRefused: refused,
	}, nil
}

// pauseForExternalResume 把「等待人工复核」「等待受控补充」或「等待授权处置」这一停写进聚合再交回未决。
//
// 这几个等待态要落库，是因为它们的续办方都在进程之外：人工复核「内部重试推进不了它，客户也
// 补不出它」（CONTEXT 等待人工复核态，ADR-0086）；受控补充等的是客户的新提交版本，而在途那一封
// 信封携带的是旧版本，重投它要么白烧一次失败预算、要么落到换代原因，续办只能来自新版本自己的
// 信封（ADR-0106 Context 第 3 条）；授权处置等的是有处置权的角色选一次去向，重投同样产不出一次
// 处置（ADR-0132 决定二）。重投都改变不了任何东西，不落库则各自的队列读面永远列不出「等谁的都
// 有谁」。消费门据本轮原因把这份投递记为处理完毕（提交侧不再重投），续办分别由「复核已完成」
// （ADR-0086 Decision 二）与「新提交版本已形成」（ADR-0106 Decision 三）信封、以及处置命令自身
// （`拒绝`在命令事务里形成决定，`交客户补充`转到`等待受控补充`再由新版本信封续办，不新增信封）驱动。
// `等待内部续办`不走这里：它等的依赖会自己回来，回滚重投是对的。
//
// 保存失败或撞上版本冲突时**不**交回传入的等待原因：那个原因是消费门提交暂停的凭据，暂停
// 没落库就交它，等待态会随本轮回滚蒸发，队列上从此没有这份委托。改交保存那一格自己的原因
// （没落库/换代冲突），消费门照旧回滚重投，下一轮重新走到这里。集合外的保存结果按端口坏了
// 上抛，与越过提交边界那一支同一判断。
//
// 停进`等待受控补充`的那一版，暂停落库之后按原关联释放它已成立的占用。理由与 ADR-0132 决定一给`交客户补充`的那句
// 相同：那一版只由新提交版本的信封续办、不会再被判（ADR-0106 决定三），占着客户的资金或额度等一份不会到来的接受
// 没有依据；Decide 自己停进这一格与授权处置选`交客户补充`转进这一格，停住的版本是同一种处境。放在落库之后：暂停
// 没落库时这一轮整体回滚重投，此刻放掉就是在一份不知道停没停住的版本上宣告它不会再被判。放不掉不撤销暂停——
// 暂停已经落库、原因照旧交回，与拒绝那一支同一条理由；提供方确定不受理的记进释放未受理册，暂停同样照旧
// （ADR-0282 决定二）。这一路的补偿引用只交在本结果上：接受链不透出它，也没有
// 持久的待补偿记录，没有东西会按它重放。那一笔的兜底是另两条路：客户补件之后，接受链开头放被取代各版那一步对同
// 一笔再请求一次；客户撤回时，撤回逐版释放。两者都按原关联请求，提供方按幂等答原释放。
//
// `等待人工复核`与`等待授权处置`不放：前者复核完成后仍由任务按规则判、可以接受，那时那笔占用是合法的；后者的
// 释放时刻由 ADR-0132 决定一定在处置那一刻，停下时处置角色还没选去向。
func (handler *FormAcceptanceDecisionHandler) pauseForExternalResume(
	ctx context.Context,
	command FormAcceptanceDecisionCommand,
	request domain.ShipmentRequest,
	decided domain.ShipmentRequest,
	waiting JudgmentPendingReason,
	control domain.FinancialControlResult,
) (FormAcceptanceDecisionResult, error) {
	// 停进`等待受控补充`要在落库之后放本版的占用：保存之前先取它所在作用域的锁，理由同拒绝那一支。
	if waiting == CustomerSupplementPending {
		if err := handler.occupationRelease(command).lockControlScopes(ctx, []domain.FinancialControlResult{control}); err != nil {
			return handler.undecided(ctx, command, DecisionNotRecorded, request.State()), nil
		}
	}
	saved, err := handler.deps.Requests.Save(ctx, command.Identity, decided)
	if err != nil {
		return handler.undecided(ctx, command, DecisionNotRecorded, request.State()), nil
	}
	if saved != ports.ShipmentRequestSaved {
		reason, stallErr := saveStallReason(saved)
		if stallErr != nil {
			return FormAcceptanceDecisionResult{}, stallErr
		}
		return handler.undecided(ctx, command, reason, request.State()), nil
	}
	if waiting == CustomerSupplementPending {
		if err := handOffCustomerSupplement(ctx, handler.deps.Supplement, command.Identity, decided, command.SubmissionVersion); err != nil {
			return FormAcceptanceDecisionResult{}, err
		}
	}
	paused := handler.undecided(ctx, command, waiting, decided.State())
	if waiting == CustomerSupplementPending {
		scope := handler.occupationRelease(command)
		paused.compensation, paused.releaseRefused = scope.settle(ctx,
			scope.releaseFormed(ctx, command.SubmissionVersion, control))
	}
	return paused, nil
}

// revalidateOrResolve 执行 `UC-PC-002` 步骤 8：已经有采用过的解析时按它重解，看这份依据在
// 提交决定前是否仍然成立。第二个返回值是本轮的未决原因，`PendingReasonNone` 表示没停。
//
// 它交回原因而不是一个「是否已被推翻」的布尔：第三阶段有三种停法，而布尔只表达得了一种，
// 其余两种要么被迫冒充`已失效`，要么落进 default 变成端口坏了。前者把本方记坏标识混进
// 失效统计，后者把一个合法答复报成故障。
//
// 没有采用过的解析时走首次解析，而不是停下。一份还没推进过任何判断的委托同样可能要在这里
// 定下来——权威说这个范围确定没有适用依据时，那是一次拒绝，停下会让它永远挂着。
//
// 反过来，有采用过的解析时绝不能改走首次解析：那样拿回来的是决定时刻的新解析，与它自己比
// 永远相容，而判断是在旧依据的时点策略下形成的。`AT-PC-026` 要抓的正是这个窗口。
func (handler *FormAcceptanceDecisionHandler) revalidateOrResolve(
	ctx context.Context,
	command FormAcceptanceDecisionCommand,
	adopted domain.CommercialResolutionID,
) (ports.CommercialBasisResolution, JudgmentPendingReason, error) {
	if adopted.String() == "" {
		resolution, err := handler.resolve(ctx, command)
		return resolution, PendingReasonNone, err
	}

	revalidation, err := handler.deps.Commercial.RevalidateCommercialBasis(ctx, ports.CommercialRevalidationQuery{
		Identity:          command.Identity,
		ShipmentRequestID: command.ShipmentRequestID,
		SubmissionVersion: command.SubmissionVersion,
		Resolution:        adopted,
	})
	if err != nil {
		return ports.CommercialBasisResolution{}, PendingReasonNone, err
	}

	switch revalidation.Outcome {
	case ports.CommercialBasisStillValid:
		return revalidation.Resolution, PendingReasonNone, nil
	case ports.CommercialRevalidationUndetermined:
		// 权威读不到不是失效。交回`无法判定`让编排保持未决，本方重试同一次重校验即可——
		// 把它当成失效会去重解，而重解可能选中另一份依据，等于用一次读取失败换掉了原依据。
		return ports.CommercialBasisResolution{
			Applicability: domain.CommercialApplicabilityUndetermined,
			Reason:        revalidation.Reason,
		}, PendingReasonNone, nil
	case ports.CommercialBasisSuperseded:
		// 原解析已被新修订推翻。本轮不形成决定：判断是在旧依据的时点策略下形成的，拿它们去
		// 配一份新依据就是在两套依据上作一次决定。
		return handler.resolveAdoptedAgain(ctx, command, CommercialBasisSuperseded)
	case ports.CommercialRevalidationBasisNotResolved:
		// 权威不承认本方记下的那个标识——它从未签发，或者不属于这个客户账户（两者由提供方
		// 合并，本方不得拆开，见 ports 上的说明）。恢复动作与`已失效`同为回第一阶段重解，
		// 因此走同一条路；原因分开，因为这一格意味着本方的采用记录本身可疑，而`已失效`是一
		// 桩能拿去跟客户解释的商业事实。混进同一格，本方写坏标识就会计进失效统计。
		return handler.resolveAdoptedAgain(ctx, command, CommercialRevalidationBasisNotResolved)
	case ports.CommercialRevalidationInputNotAccepted:
		// 提供方在任何查询发生之前就短路拒绝了：身份或标识立不起来。这一格**不**重解——
		// 重解要拿同一个立不起来的身份去问第一阶段，只会再停一轮；缺口在本方的入参上。
		return ports.CommercialBasisResolution{}, CommercialRevalidationInputNotAccepted, nil
	default:
		return ports.CommercialBasisResolution{}, PendingReasonNone, fmt.Errorf(
			"revalidate commercial basis: %w", ErrUnexpectedRevalidationOutcome,
		)
	}
}

// resolveAdoptedAgain 在所记标识不再可用后重解一次，并把新解析记为所采用的那一份。
//
// 记下这一步是循环终止的地方：不换掉所记标识，下一轮又会拿同一个标识去重校验，永远得到同一
// 个答复。换掉之后判断在新依据下重做，重校验也比对新的那一份。
//
// 两种停法共用它，因为「回第一阶段重解并换掉所记标识」这个动作对两者字面相同；停下来时报的
// 原因由调用处给定，不在这里推断。动作相同不等于原因相同——原因参与续办派生与未决统计，而
// 那两样恰恰要求分得开。
//
// 重解本身失败或仍不唯一时不改写所记标识：那种情况下没有「新的那一份」可采用，用例要的是
// 「无法重解保持未决」，而不是把一个不成立的解析记成已采用。
func (handler *FormAcceptanceDecisionHandler) resolveAdoptedAgain(
	ctx context.Context,
	command FormAcceptanceDecisionCommand,
	stalled JudgmentPendingReason,
) (ports.CommercialBasisResolution, JudgmentPendingReason, error) {
	resolution, err := handler.resolve(ctx, command)
	if err != nil {
		return ports.CommercialBasisResolution{}, PendingReasonNone, err
	}
	if resolution.Applicability != domain.CommerciallyApplicable {
		return resolution, PendingReasonNone, nil
	}
	if err := handler.deps.Recorder.RecordAdoptedCommercialResolution(
		ctx,
		command.Identity.TenantID(),
		command.ShipmentRequestID,
		resolution.Snapshot.ResolutionID(),
	); err != nil {
		return ports.CommercialBasisResolution{}, PendingReasonNone, err
	}
	return resolution, stalled, nil
}

func (handler *FormAcceptanceDecisionHandler) resolve(
	ctx context.Context,
	command FormAcceptanceDecisionCommand,
) (ports.CommercialBasisResolution, error) {
	return handler.deps.Commercial.ResolveCommercialBasis(ctx, ports.CommercialBasisQuery{
		Identity:          command.Identity,
		ShipmentRequestID: command.ShipmentRequestID,
		SubmissionVersion: command.SubmissionVersion,
		// 提交前重解仍是这一次接受在固定解析，锚点时刻同样取该版提交的来源发生时间。
		AcceptanceFix: true,
	})
}

// pendingReasonFor 把聚合写下的等待态译成本层的未决原因。哪一类缺口该由谁来续已经由 Decide
// 判定，这里只做一一对应；在这里另立一套判断，就是把接受语言复制到应用层，两处早晚会分叉。
//
// 等待态缺席时落回`判断未完成`：那说明聚合没形成决定也没说停在哪，是本层读不懂的状态，按最
// 保守的一支处理——内部续办不会去惊动客户，也不会派出一次没人要求的复核。
func pendingReasonFor(decided domain.ShipmentRequest) JudgmentPendingReason {
	waiting, present := decided.AcceptanceDecisionTask().WaitingOn()
	if !present {
		return AcceptanceJudgmentIncomplete
	}
	switch waiting {
	case domain.ResumeByCustomerSupplement:
		return CustomerSupplementPending
	case domain.ResumeByManualReview:
		return ManualReviewPending
	case domain.ResumeByAuthorizedDisposition:
		return AuthorizedDispositionPending
	default:
		return AcceptanceJudgmentIncomplete
	}
}

// revalidateReachability 在提交决定前逐项核对已记录的可达性判断是否仍基于当前网络视图，交回本轮该用的那一组判断。
// 逐项而不是抽一项：判断按成员各自形成，任何一项被推翻，整份版本的接受语言就缺了一块。
// 零值原因表示全部可用。
//
// 时点取自那一份判断自己：重校核对的是「它形成时的依据还在不在」，拿本轮的新时点去问，
// 问到的就是另一次判断。
//
// `已换代`与`判断未找回`就地重判：两格的恢复动作都是重新请求判断，停下交回原因只会落进内部重试，而重试同一次
// 重校答的还是同一格，信封烧完预算就丢了，委托再没有东西推它。重判得来的判断顶替原判记到任务上，本轮用它往下走。
func (handler *FormAcceptanceDecisionHandler) revalidateReachability(
	ctx context.Context,
	command FormAcceptanceDecisionCommand,
	request domain.ShipmentRequest,
	judgments []domain.ReachabilityJudgment,
) ([]domain.ReachabilityJudgment, JudgmentPendingReason, error) {
	current := append([]domain.ReachabilityJudgment(nil), judgments...)
	for index, judgment := range current {
		// 不适用没有网络判断可核对。面单渠道服务不要求端到端网络判断，network-routing 不落这一支，
		// 判断标识因此是空的。拿空标识派生关联再去重校，查无此判断，会对着本不该问的问题无休止内部重试。
		// 重校只留给真正形成过的三值判断；这一支的接受语言仍是「通过」。
		if judgment.Value() == domain.ReachabilityNotApplicable {
			continue
		}
		stall, err := handler.revalidateOne(ctx, command, judgment)
		if err != nil {
			return nil, PendingReasonNone, err
		}
		if stall == PendingReasonNone {
			continue
		}
		if !rejudgeable(stall) || handler.deps.Rejudge == nil || judgment.JudgmentID().String() == "" {
			return nil, stall, nil
		}
		fresh, stall, err := handler.rejudge(ctx, command, request, judgment)
		if err != nil {
			return nil, PendingReasonNone, err
		}
		if stall != PendingReasonNone {
			return nil, stall, nil
		}
		current[index] = fresh
	}
	return current, PendingReasonNone, nil
}

// revalidateOne 问一份判断是否仍然当前，零值原因表示仍然当前。
func (handler *FormAcceptanceDecisionHandler) revalidateOne(
	ctx context.Context,
	command FormAcceptanceDecisionCommand,
	judgment domain.ReachabilityJudgment,
) (JudgmentPendingReason, error) {
	revalidation, err := handler.deps.Reachability.RevalidateReachabilityJudgment(ctx, ports.ReachabilityRevalidationQuery{
		Identity:          command.Identity,
		ShipmentRequestID: command.ShipmentRequestID,
		SubmissionVersion: command.SubmissionVersion,
		DeclaredParcelID:  judgment.DeclaredParcelID(),
		AsOf:              judgment.AsOf(),
		JudgmentID:        judgment.JudgmentID(),
	})
	if err != nil {
		return ReachabilityRevalidationUnavailable, nil
	}
	switch revalidation.Outcome {
	case ports.ReachabilityJudgmentStillCurrent:
		return PendingReasonNone, nil
	case ports.ReachabilityJudgmentSuperseded:
		return ReachabilityJudgmentSuperseded, nil
	case ports.ReachabilityRevalidationJudgmentNotFound:
		return ReachabilityRevalidationJudgmentNotFound, nil
	case ports.ReachabilityRevalidationUndetermined:
		return ReachabilityRevalidationUndetermined, nil
	case ports.ReachabilityRevalidationInputNotAccepted:
		return ReachabilityRevalidationInputNotAccepted, nil
	default:
		// 逐取值分派，不留兜底：端口日后新增一个取值时这里报错，而不是静默归入某一格。
		return PendingReasonNone, ErrUnexpectedRevalidationOutcome
	}
}

// rejudgeable 答这一格的恢复动作是不是重新请求判断。
func rejudgeable(reason JudgmentPendingReason) bool {
	return reason == ReachabilityJudgmentSuperseded || reason == ReachabilityRevalidationJudgmentNotFound
}

// rejudge 就被推翻的那一份重新请求判断，并把新判断顶替原判记到任务上。
//
// 版本、成员、时点与解析都取原判的：时点按提交接收形成，同一版本不变，重判问的是同一个问题在当前网络视图下的答案；
// 解析在上面已核过与本轮采用的一致。关联由适配器从被顶替的标识派生（ReachabilityRequest.Supersedes），所以要的
// 只是把它带上。
//
// 重判也可能形不成判断：网络定义此刻答`未配置`的，照可达性那一步的办法先把等待态落库，等登记信封来重驱；其余格
// 照那张表交回原因。新判断形成时视图就是当前的，不再重校一次。
func (handler *FormAcceptanceDecisionHandler) rejudge(
	ctx context.Context,
	command FormAcceptanceDecisionCommand,
	request domain.ShipmentRequest,
	superseded domain.ReachabilityJudgment,
) (domain.ReachabilityJudgment, JudgmentPendingReason, error) {
	none := domain.ReachabilityJudgment{}
	var geo domain.CarriedGeoProjection
	if version, ok := request.SubmissionVersionByID(command.SubmissionVersion); ok {
		geo = version.GeoProjection()
	}
	assessment, err := handler.deps.Rejudge.AssessParcelReachability(ctx, ports.ReachabilityRequest{
		Identity:          command.Identity,
		ShipmentRequestID: command.ShipmentRequestID,
		SubmissionVersion: command.SubmissionVersion,
		DeclaredParcelID:  superseded.DeclaredParcelID(),
		AsOf:              superseded.AsOf(),
		Resolution:        superseded.FormedUnderResolution(),
		Geo:               geo,
		Supersedes:        superseded.JudgmentID(),
	})
	if err != nil {
		return none, ReachabilityAuthorityUnavailable, nil
	}
	if assessment.Outcome != ports.ReachabilityAssessed {
		stall, ok := reachabilityStallReasons[assessment.Outcome]
		if !ok {
			return none, PendingReasonNone, ErrUnexpectedAssessmentOutcome
		}
		reason, _, err := awaitOperatorRegistration(
			ctx, handler.deps.Requests, command.Identity, command.SubmissionVersion, stall)
		if err != nil {
			return none, PendingReasonNone, err
		}
		return none, reason, nil
	}
	fresh := assessment.Judgment.FormedUnder(superseded.FormedUnderResolution())
	if err := handler.deps.Recorder.ReplaceReachabilityJudgment(
		ctx, command.Identity.TenantID(), command.ShipmentRequestID, command.SubmissionVersion,
		superseded.JudgmentID(), fresh); err != nil {
		return none, JudgmentNotRecorded, nil
	}
	return fresh, PendingReasonNone, nil
}

// releaseIfRejected 在拒绝越过提交边界后按原关联解除资金控制，并在解除没能确定完成时交回
// 续办引用。
//
// 只有拒绝触发释放：拒绝是`接受确定未成立`，而接受成立时那笔冻结是合法的，转接受后流程。
// 释放失败不回滚拒绝——决定已经越过提交边界，回滚它等于让一次补偿失败改写业务结果；补偿
// 按原关联另行续办，这正是 CONTEXT 说的「撤回提交和释放属于可补偿编排，不要求跨上下文
// 分布式事务」。
//
// 本版那一笔用本轮已读回的控制结果；这份委托的其余各版随后逐版读回再放。拒绝是终局，之后再没有轮次去放被取代
// 那一版：接受链开头本轮已放过一次时，这里再请求一次，提供方按幂等答原释放。提供方确定不受理的记进释放未受理册，
// 拒绝不回滚（ADR-0282 决定二）——这一步跑在接受链那一轮里，上抛会让已成立的拒绝随整轮回滚、重投到失败预算耗尽。
func (handler *FormAcceptanceDecisionHandler) releaseIfRejected(
	ctx context.Context,
	command FormAcceptanceDecisionCommand,
	decided domain.ShipmentRequest,
	control domain.FinancialControlResult,
) (domain.OwnershipContinuationReference, bool) {
	if decided.State() != domain.ShipmentRequestRejected {
		return domain.OwnershipContinuationReference{}, false
	}
	scope := handler.occupationRelease(command)
	outcome := scope.releaseFormed(ctx, command.SubmissionVersion, control)
	outcome = outcome.and(scope.releaseRecorded(ctx, versionsOtherThan(decided, command.SubmissionVersion)))
	return scope.settle(ctx, outcome)
}

func (handler *FormAcceptanceDecisionHandler) occupationRelease(command FormAcceptanceDecisionCommand) occupationRelease {
	return occupationRelease{
		judgments: handler.deps.Judgments,
		release:   handler.deps.Release,
		identity:  command.Identity,
		request:   command.ShipmentRequestID,
		refusals:  handler.deps.Refusals,
		clock:     handler.deps.Clock,
		scopeLock: handler.deps.ScopeLock,
	}
}

// assembleChecks 把已记录的判断逐条译成校验结果。有结果就记，没有就不记。
//
// 「控制从未形成因而不该接受」不在这里挡——聚合的适用组覆盖检查已经挡住了：本组被声明适用
// 却一项校验都没到场，它就不接受。在这里再塞一个`无法判定`是同一条规则的第二处实现，而且
// 塞错了更糟：本组没被声明适用时凭空塞一项永远满足不了的`无法判定`，会让一份合同本就不
// 要求财务控制的委托永远接受不了。
//
// 结果存在就一律记下，哪怕规则包没把本组列为适用：一次`业务限制`不该因为不在适用集合里就
// 被丢掉——声明只能增加要求，减不掉失败。
func assembleChecks(
	recorded ports.RecordedJudgments,
	pendingRouting domain.PendingRoutingAllowance,
) ([]domain.AcceptanceCheck, error) {
	checks := make([]domain.AcceptanceCheck, 0, len(recorded.Reachability)+1)
	for _, judgment := range recorded.Reachability {
		check, err := domain.ReachabilityCheckFor(judgment, pendingRouting)
		if err != nil {
			return nil, err
		}
		checks = append(checks, check)
	}

	if recorded.FinancialControl.Outcome() == domain.FinancialControlOutcomeInvalid {
		return checks, nil
	}
	control, err := domain.FinancialControlCheckFor(recorded.FinancialControl)
	if err != nil {
		return nil, err
	}
	return append(checks, control), nil
}

// existing 交回该提交版本已经形成的那一个决定，并把同一份发布意图再交一次。用例要求并发
// 处理返回同一结果或明确冲突；重发是因为本上下文不记意图完没完成——只答`已有结果`就收工，
// 一份首次投递失败的决定会永远停在「本上下文已提交、下游从不知道」的状态，而这条路上没有
// 别的东西会去补发（`AT-PS-013`「重试同一发布意图」）。
//
// 委托已撤回或已拒绝（不是本轮形成的）时，交回之前先把这份委托各版已成立的占用放掉。接受链读到委托`已提交`之后，
// 撤回、拒绝可以抢先提交：链在控制作用域锁上排队、排到后照常施加控制；或链已在事务里写下冻结（未提交），撤回在链
// 读委托之前提交——首版委托没有已提交的占用，撤回类路径不取这把锁，释放也读不到链未提交的冻结。两种时序下撤回、
// 拒绝那一路的释放都在这一笔冻结形成之前跑完了，链开头的撤回守卫只在读委托那一刻判一次，而委托此刻已经终结，
// 这一轮新占下的资金没有任何路径再去放它。所以由这里兜底：与撤回类路径同序，先取各版占用所在作用域的锁（链里是重入；
// 单驱这一步时先 S 后 R 同样成立），再按原关联逐版放，提供方按幂等答原释放，同一份终结委托被重投信封时再放一次无害。
//
// 已接受的委托绝不放：接受成立时那笔冻结是合法的，转接受后流程。
//
// 放的结果按恢复动作分格（ADR-0282）：
//   - 已收口：往下交`已决定`。
//   - 可重试未形成（含取不到锁、读不回某一版的判断、确定未受理却记不下册）：不往下交`已决定`，交回未决让这一轮回滚。
//     链是一笔事务，回滚把这一轮刚占下的冻结一起撤回；已撤回的委托重投时链开头的守卫就停下，已拒绝的委托重投会重复
//     这一轮直到放掉，或耗尽失败预算而不提交——两者都不会留下孤儿占用。
//   - 确定未受理（含口形不成三格之一）：记进释放未受理册待人处理，不回滚、不留补偿引用。终结委托上重投换不来另一个
//     答案，回滚只会让这一轮无限重复。这与接受链开头放被取代各版时响亮上抛不同：那里新版本还等着被判，拒收挡着它；
//     这里委托已经终结，没有东西可挡。
func (handler *FormAcceptanceDecisionHandler) existing(
	ctx context.Context,
	command FormAcceptanceDecisionCommand,
	request domain.ShipmentRequest,
) FormAcceptanceDecisionResult {
	refused := false
	if state := request.State(); state == domain.ShipmentRequestWithdrawn || state == domain.ShipmentRequestRejected {
		gap, recorded := handler.releaseTerminalOccupation(ctx, command, request)
		if gap.open() {
			return handler.undecidedAt(ctx, command, gap.reason, state, handler.occupationRelease(command).reference(gap))
		}
		refused = recorded
	}
	decision, formed := request.AcceptanceDecision()
	return FormAcceptanceDecisionResult{
		outcome:        AcceptanceDecided,
		state:          request.State(),
		decision:       decision,
		hasDecision:    formed,
		handoff:        handler.handOffDecision(ctx, command, request),
		releaseRefused: refused,
	}
}

// releaseTerminalOccupation 放一份已撤回或已拒绝的委托各版已成立的占用：命令指名那一版在前，其余各版随后。交回没收口的
// 那一处缺口（没有则零值）与「有一笔落进释放未受理册」。
//
// 取不到锁与放不掉同格：锁序要求先锁后放，取不到锁时退成无锁的释放，就把这一步重新放回会与撤回类路径互等的次序。
func (handler *FormAcceptanceDecisionHandler) releaseTerminalOccupation(
	ctx context.Context,
	command FormAcceptanceDecisionCommand,
	request domain.ShipmentRequest,
) (occupationReleaseGap, bool) {
	scope := handler.occupationRelease(command)
	if err := scope.lockScopesBeforeSave(ctx, request); err != nil {
		return occupationReleaseGap{
			reason: ControlReleasePending,
			scope:  []string{command.SubmissionVersion.String()},
		}, false
	}
	return scope.settleGap(ctx, scope.releaseEvery(ctx, request, command.SubmissionVersion))
}

// handOffDecision 把已成立的决定交给适用下游，交不出去时交回发布续办引用。
//
// 决定与状态取自读回的聚合而不取本次命令，理由与资料修订的 handOff 相同：重放路径上交的
// 该是读回来的那一份。没有决定可交时不发意图（例如已撤回的委托）
// ——没有决定就没有可认领的标识。失败不改写业务结果，也不往任务上记处理尝试：决定任务已经
// 完成，记一条「未推进」会让一份已决的委托看起来还卡着。
func (handler *FormAcceptanceDecisionHandler) handOffDecision(
	ctx context.Context,
	command FormAcceptanceDecisionCommand,
	request domain.ShipmentRequest,
) domain.OwnershipContinuationReference {
	decision, formed := request.AcceptanceDecision()
	if !formed {
		return domain.OwnershipContinuationReference{}
	}
	var geo domain.CarriedGeoProjection
	if version, ok := request.SubmissionVersionByID(command.SubmissionVersion); ok {
		geo = version.GeoProjection()
	}
	if err := handler.deps.Downstream.HandOffAcceptanceDecision(ctx, ports.AcceptanceDecisionHandoffIntent{
		Identity:          command.Identity,
		ShipmentRequestID: command.ShipmentRequestID,
		SubmissionVersion: command.SubmissionVersion,
		DecisionID:        decision.DecisionID(),
		State:             request.State(),
		Geo:               geo,
	}); err != nil {
		return judgmentContinuation(
			AcceptanceDecisionNotHandedOff,
			command.Identity.TenantID().String(),
			command.Identity.CustomerAccountID().String(),
			command.ShipmentRequestID.String(),
			command.SubmissionVersion.String(),
			decision.DecisionID().String(),
		)
	}
	return domain.OwnershipContinuationReference{}
}

// undecided 交回本轮的未决结果。state 由调用点给出而不是在这里假定`已提交`：未决要交回的是
// 已知事实，而委托当前是什么状态正是本轮可能已经查到的事实之一。取不到委托的那一轮传零值。
func (handler *FormAcceptanceDecisionHandler) undecided(
	ctx context.Context,
	command FormAcceptanceDecisionCommand,
	reason JudgmentPendingReason,
	state domain.ShipmentRequestState,
) FormAcceptanceDecisionResult {
	continuation := judgmentContinuation(
		reason,
		command.Identity.TenantID().String(),
		command.Identity.CustomerAccountID().String(),
		command.ShipmentRequestID.String(),
		command.SubmissionVersion.String(),
	)
	return handler.undecidedAt(ctx, command, reason, state, continuation)
}

// undecidedAt 是 undecided 在续办引用由调用点给定时的写法：放占用没收口的那一轮，引用要带上没放掉的那一笔（版本与控制
// 关联），与链开头放被取代各版停下时同一派生。
func (handler *FormAcceptanceDecisionHandler) undecidedAt(
	ctx context.Context,
	command FormAcceptanceDecisionCommand,
	reason JudgmentPendingReason,
	state domain.ShipmentRequestState,
	continuation domain.OwnershipContinuationReference,
) FormAcceptanceDecisionResult {
	recordAttempt(ctx, handler.deps.Recorder, handler.deps.Clock,
		command.Identity.TenantID(), command.ShipmentRequestID, command.SubmissionVersion, reason, continuation, attemptDetail{})

	return FormAcceptanceDecisionResult{
		outcome:      AcceptanceUndecided,
		state:        state,
		reason:       reason,
		continuation: continuation,
	}
}
