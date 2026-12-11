// Package governanceregistration 是治理登记的执行链：一份登记输入翻成领域规格、在一笔事务里交登记用例并给落册的执行留痕、
// 答案译成人看得懂的一格。受控命令行（parcel-governance-register）与管理台「试点治理」页（parcel-api）走的是这同一条链，
// 两边不各抄一份：同一份输入在两处得到同一个答案。
//
// 执行者身份走双轨：①通道技术身份由入口自取——命令行是 OS 进程属主与主机名，管理台是认证过的操作者（「OPERATOR/发行方#主体」），
// 没有任何输入字段能传入或覆盖它，与登记同笔落 channel_execution 留痕；②决定人、执行人（executedBy/decidedBy）是登记内容，由
// 输入显式给，册面语义是「登记者声明了谁」。
//
// 管理台上的阶段评审、恢复与接管另走两人规则：一人提议、另一人确认，确认时才把提议里那份输入交给这条链（见 Desk）。
package governanceregistration

import (
	"context"
	"errors"
	"fmt"
	"time"

	bentoapp "go.idp.xyz/idp-bento-go/application"
	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	aipg "go.idp.xyz/idp-parcel/internal/accessidentity/adapters/postgres"
	pgadapter "go.idp.xyz/idp-parcel/internal/pilotgovernance/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/pilotgovernance/application"
	"go.idp.xyz/idp-parcel/internal/pilotgovernance/domain"
	"go.idp.xyz/idp-parcel/internal/pilotgovernance/ports"
)

// 下面四个值也是受控命令行的退出码：0 = 已登记/幂等重放；1 = 输入不合法（含领域门拒绝与悬空引用）；2 = 治理答案（权威冲突
// 阻断、已入册但下游意图待续办——人工看过再走）；3 = 未决（依赖故障，登记与否未知，重跑同一份输入即可续办）。
const (
	exitRegistered = 0
	exitUsage      = 1
	exitGovernance = 2
	exitUndecided  = 3
)

// Verdict 是一次登记答复的大类，值与受控命令行的退出码相同。
type Verdict int

const (
	Registered       Verdict = exitRegistered
	InputRejected    Verdict = exitUsage
	GovernanceAnswer Verdict = exitGovernance
	Undecided        Verdict = exitUndecided
)

func (verdict Verdict) String() string {
	switch verdict {
	case Registered:
		return "REGISTERED"
	case InputRejected:
		return "INPUT_REJECTED"
	case GovernanceAnswer:
		return "GOVERNANCE_ANSWER"
	case Undecided:
		return "UNDECIDED"
	default:
		return ""
	}
}

// Answer 是一次登记的答复。命令行打 Message、按 Verdict 退出；管理台把各格摆给人看。
type Answer struct {
	Command domain.ChannelCommand
	Verdict Verdict
	// Outcome 是登记册答复的原词；阶段评审的候选组没进册时带 CANDIDATE_SET_ 前缀。输入被拒与未决时为空。
	Outcome string
	Message string
	// Reference 是留痕指名的那条记录。
	Reference string
	// Landed 答这次执行是否到达了登记册（落册或已在册）。阶段评审已落而区间或覆盖关系边没追加上时，Verdict 是治理答案而
	// Landed 为真：决定在册，续办引用在 Continuations。
	Landed        bool
	Conflicts     []string
	Continuations []string
}

// Registrars 是装配好的登记链。
type Registrars struct {
	regs registrars
}

// Build 在 db 上装配真实登记链。
func Build(db *bentopg.DB) (Registrars, error) {
	regs, err := buildRegistrars(db)
	return Registrars{regs: regs}, err
}

// Channel 是第①轨的通道技术身份。只有下面两个构造：命令行从运行环境取，管理台从认证信封取。
type Channel struct {
	identity channelIdentity
}

// CommandLineChannel 是受控命令行那一轨：OS 进程属主与主机名。
func CommandLineChannel(osUser, hostname string) Channel {
	return Channel{identity: channelIdentity{osUser: osUser, hostname: hostname}}
}

// OperatorChannel 是管理台那一轨：送达这笔登记的操作者，写成「OPERATOR/发行方#主体」。
func OperatorChannel(operator string) Channel {
	return Channel{identity: channelIdentity{operator: operator}}
}

// Execute 登一份输入。
func Execute(ctx context.Context, command domain.ChannelCommand, raw []byte, channel Channel, regs Registrars) Answer {
	return perform(ctx, command, raw, channel.identity, regs.regs)
}

var errPreviewRollback = errors.New("governance registration preview rolls back")

// Preview 把同一份输入在一笔随后整笔撤回的事务里走一遍：答的是此刻真登会得到什么——冲突逐对、输入被拒、引用悬空——册上
// 与留痕表一行不留。提议之前先过它，确认人面对的就不是一份注定落不了册的提议。
func Preview(ctx context.Context, command domain.ChannelCommand, raw []byte, channel Channel, regs Registrars) Answer {
	var answer Answer
	err := regs.regs.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		answer = perform(txCtx, command, raw, channel.identity, regs.regs)
		return errPreviewRollback
	})
	if err != nil && !errors.Is(err, errPreviewRollback) {
		return Answer{Command: command, Verdict: Undecided, Message: fmt.Sprintf("%s: 未决：%v", command, err)}
	}
	return answer
}

// Transactor 交回登记链用的那只事务器：提议册与登记要关进同一笔时用它开。
func (regs Registrars) Transactor() bentoapp.Transactor { return regs.regs.transactor }

// Clock 交回登记链用的那只钟。
func (regs Registrars) Clock() ports.Clock { return regs.regs.clock }

// 登记种类的词就是领域封闭集 domain.ChannelCommand 的字面拼法：入口按词认命令，留痕按枚举落——两边同一个来源。
var (
	commandAuthorityInterval = domain.ChannelCommandAuthorityInterval.String()
	commandSuspend           = domain.ChannelCommandSuspend.String()
	commandResume            = domain.ChannelCommandResume.String()
	commandStageReview       = domain.ChannelCommandStageReview.String()
	commandTakeover          = domain.ChannelCommandTakeover.String()
)

// errStageReviewNotLanded 让阶段评审那一笔事务在评审没落成时整笔撤回：候选组是这次评审
// 固定的，不留一个没有评审的组在册上。它只在事务闭包与 perform 之间传话，不是故障。
var errStageReviewNotLanded = errors.New("stage review did not land")

type systemClock struct{}

func (systemClock) Now() time.Time { return time.Now().UTC() }

// channelIdentity 是身份双轨的第①轨，两种通道恰占其一：命令行填 osUser 与 hostname（由命令行从运行环境取），管理台填
// operator（由认证信封取）。结构上不存在从输入文件写入它的路径。
type channelIdentity struct {
	osUser   string
	hostname string
	operator string
}

// executionTracer 把留痕库收窄成本工具消费的形状，测试用替身顶上。
type executionTracer interface {
	Append(ctx context.Context, execution pgadapter.ChannelExecution) error
}

var _ executionTracer = (*pgadapter.ChannelExecutions)(nil)

type registrars struct {
	incidents     *application.GovernIncidentHandler
	intervals     *application.RegisterAuthorityIntervalHandler
	candidateSets *application.FixCandidateSetHandler
	reviews       *application.RecordStageReviewHandler
	// mappings 与 intervalBook 只有改归范围用：它要读写准入范围对照，并在登区间之前先问新范围此刻是否已被覆盖。
	mappings     rescopeMappings
	intervalBook ports.AuthorityIntervalStore
	tracer       executionTracer
	transactor   bentoapp.Transactor
	clock        ports.Clock
}

// buildRegistrars 装配真实登记链：暂停/恢复/接管库 + 权威区间册 + 阶段评审的候选组、决定与覆盖关系库 + Outbox 交接 + 留痕库。
func buildRegistrars(db *bentopg.DB) (registrars, error) {
	none := registrars{}
	suspensions, err := pgadapter.NewSuspensions(db)
	if err != nil {
		return none, fmt.Errorf("构造暂停库：%w", err)
	}
	resumptions, err := pgadapter.NewResumptions(db)
	if err != nil {
		return none, fmt.Errorf("构造恢复库：%w", err)
	}
	takeovers, err := pgadapter.NewTakeovers(db)
	if err != nil {
		return none, fmt.Errorf("构造接管库：%w", err)
	}
	intervals, err := pgadapter.NewAuthorityIntervals(db)
	if err != nil {
		return none, fmt.Errorf("构造权威区间册：%w", err)
	}
	candidateSets, err := pgadapter.NewCandidateSets(db)
	if err != nil {
		return none, fmt.Errorf("构造候选版本组库：%w", err)
	}
	reviewDecisions, err := pgadapter.NewReviewDecisions(db)
	if err != nil {
		return none, fmt.Errorf("构造评审决定库：%w", err)
	}
	relations, err := pgadapter.NewScopeVersionRelations(db)
	if err != nil {
		return none, fmt.Errorf("构造范围版本覆盖关系库：%w", err)
	}
	outboxStore, err := outbox.NewStore(db)
	if err != nil {
		return none, fmt.Errorf("构造 Outbox Store：%w", err)
	}
	clock := systemClock{}
	downstream, err := pgadapter.NewOutboxGovernanceHandoff(db, outboxStore, clock)
	if err != nil {
		return none, fmt.Errorf("构造治理交接：%w", err)
	}
	tracer, err := pgadapter.NewChannelExecutions(db)
	if err != nil {
		return none, fmt.Errorf("构造留痕库：%w", err)
	}
	mappings, err := aipg.NewAdmissionScopeMappings(db)
	if err != nil {
		return none, fmt.Errorf("构造准入范围对照册：%w", err)
	}

	incidents := application.NewGovernIncidentHandler(application.GovernIncidentDeps{
		Suspensions: suspensions,
		Resumptions: resumptions,
		Takeovers:   takeovers,
		Intervals:   intervals,
		Downstream:  downstream,
		Clock:       clock,
	})
	registration := application.NewRegisterAuthorityIntervalHandler(application.RegisterAuthorityIntervalDeps{
		Intervals: intervals,
	})
	reviews := application.NewRecordStageReviewHandler(application.RecordStageReviewDeps{
		Candidates: candidateSets,
		Reviews:    reviewDecisions,
		Intervals:  intervals,
		Relations:  relations,
		Clock:      clock,
	})
	return registrars{
		incidents:     incidents,
		intervals:     registration,
		candidateSets: application.NewFixCandidateSetHandler(candidateSets),
		reviews:       reviews,
		mappings:      mappings,
		intervalBook:  intervals,
		tracer:        tracer,
		transactor:    db.Transactor(),
		clock:         clock,
	}, nil
}

// perform 把一份登记输入推进到登记册答案：翻译 → 同一笔事务内交用例并给落册/已在册的执行留痕 → 答案译成一格。留痕失败随
// 事务翻成未决——登记不许在无痕状态下落地，痕也不声称一笔没落库的登记。
func perform(
	ctx context.Context,
	channelCommand domain.ChannelCommand,
	raw []byte,
	identity channelIdentity,
	regs registrars,
) Answer {
	command := channelCommand.String()
	rejected := func(err error) Answer {
		return Answer{Command: channelCommand, Verdict: InputRejected, Message: fmt.Sprintf("%s: 输入被拒：%v", command, err)}
	}
	undecided := func(err error) Answer {
		return Answer{Command: channelCommand, Verdict: Undecided, Message: fmt.Sprintf("%s: 未决：%v", command, err)}
	}
	answered := func(message string, code int) Answer {
		return Answer{Command: channelCommand, Verdict: Verdict(code), Message: message}
	}
	switch channelCommand {
	case domain.ChannelCommandAuthorityInterval:
		interval, err := authorityIntervalFromJSON(raw)
		if err != nil {
			return rejected(err)
		}
		var result application.RegisterAuthorityIntervalResult
		err = regs.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
			handled, err := regs.intervals.Handle(txCtx, interval)
			if err != nil {
				return err
			}
			result = handled
			return traceExecution(txCtx, regs, channelCommand, intervalReference(interval), identity,
				result.Outcome() == application.IntervalRegistered ||
					result.Outcome() == application.IntervalAlreadyRegistered,
				result.Outcome().String())
		})
		if err != nil {
			return undecided(err)
		}
		answer := answered(intervalAnswer(result.Outcome(), result.Conflicts()))
		answer.Outcome, answer.Reference = result.Outcome().String(), intervalReference(interval)
		answer.Conflicts = conflictLines(result.Conflicts())
		answer.Landed = result.Outcome() == application.IntervalRegistered || result.Outcome() == application.IntervalAlreadyRegistered
		return answer
	case domain.ChannelCommandSuspend, domain.ChannelCommandResume, domain.ChannelCommandTakeover:
		govern, reference, err := incidentStep(channelCommand, raw, regs)
		if err != nil {
			return rejected(err)
		}
		var result application.GovernIncidentResult
		err = regs.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
			handled, err := govern(txCtx)
			if err != nil {
				return err
			}
			result = handled
			return traceExecution(txCtx, regs, channelCommand, reference, identity,
				tracedIncidentOutcome(result.Outcome()), result.Outcome().String())
		})
		if err != nil {
			return undecided(err)
		}
		var answer Answer
		if channelCommand == domain.ChannelCommandTakeover {
			answer = answered(takeoverAnswer(result.Outcome(), result.HandoffReference(), result.Conflicts()))
			answer.Conflicts = conflictLines(result.Conflicts())
		} else {
			answer = answered(incidentAnswer(command, result.Outcome(), result.HandoffReference()))
		}
		answer.Outcome, answer.Reference = result.Outcome().String(), reference
		answer.Landed = tracedIncidentOutcome(result.Outcome())
		if result.HandoffReference() != "" {
			answer.Continuations = []string{result.HandoffReference()}
		}
		return answer
	case domain.ChannelCommandStageReview:
		input, err := stageReviewFromJSON(raw)
		if err != nil {
			return rejected(err)
		}
		var fixed application.FixCandidateSetResult
		var result application.RecordStageReviewResult
		err = regs.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
			handled, err := regs.candidateSets.Handle(txCtx, input.candidateSet)
			if err != nil {
				return err
			}
			fixed = handled
			if fixed.Outcome() != application.CandidateSetFixed && fixed.Outcome() != application.CandidateSetAlreadyFixed {
				return errStageReviewNotLanded
			}
			reviewed, err := regs.reviews.Handle(txCtx, input.command)
			if err != nil {
				return err
			}
			result = reviewed
			if result.Outcome() != application.ReviewRecorded && result.Outcome() != application.ReviewExistingDecision {
				return errStageReviewNotLanded
			}
			return traceExecution(txCtx, regs, channelCommand, stageReviewReference(input.command), identity,
				true, result.Outcome().String())
		})
		if err != nil && !errors.Is(err, errStageReviewNotLanded) {
			return undecided(err)
		}
		note := stageReviewDetail(result)
		answer := answered(stageReviewAnswer(fixed.Outcome(), result.Outcome(), note))
		answer.Reference = stageReviewReference(input.command)
		switch fixed.Outcome() {
		case application.CandidateSetFixed, application.CandidateSetAlreadyFixed:
			answer.Outcome = result.Outcome().String()
			answer.Conflicts, answer.Continuations = note.conflicts, note.continuations
			answer.Landed = result.Outcome() == application.ReviewRecorded || result.Outcome() == application.ReviewExistingDecision
		default:
			answer.Outcome = "CANDIDATE_SET_" + fixed.Outcome().String()
		}
		return answer
	case domain.ChannelCommandAdmissionRescope:
		input, err := admissionRescopeFromJSON(raw)
		if err != nil {
			return rejected(err)
		}
		var result rescopeResult
		err = regs.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
			moved, err := rescope(txCtx, regs, input)
			if err != nil {
				return err
			}
			result = moved
			if len(result.refusals) > 0 {
				return errRescopeNotLanded
			}
			outcome := rescopeRescoped
			if result.moved == 0 {
				outcome = rescopeAlreadyInPlace
			}
			return traceExecution(txCtx, regs, channelCommand, rescopeReference(input), identity, true, outcome)
		})
		if err != nil && !errors.Is(err, errRescopeNotLanded) {
			return undecided(err)
		}
		return rescopeAnswer(channelCommand, input, result)
	default:
		// ParseChannelCommand 只交回集合内的取值；这一支留给编译器之外的那种「集合加了格、这里没跟」。
		return answered(fmt.Sprintf("登记种类 %q 尚无执行路径", command), exitUsage)
	}
}

// incidentStep 把暂停、恢复、接管三种输入翻成「在事务里交治理用例」的那一步，连同留痕要指名的记录引用。
func incidentStep(
	command domain.ChannelCommand,
	raw []byte,
	regs registrars,
) (func(context.Context) (application.GovernIncidentResult, error), string, error) {
	switch command {
	case domain.ChannelCommandSuspend:
		spec, err := suspensionSpecFromJSON(raw)
		if err != nil {
			return nil, "", err
		}
		govern := func(ctx context.Context) (application.GovernIncidentResult, error) {
			return regs.incidents.Suspend(ctx, spec)
		}
		return govern, spec.ID.String(), nil
	case domain.ChannelCommandResume:
		spec, err := resumptionSpecFromJSON(raw)
		if err != nil {
			return nil, "", err
		}
		govern := func(ctx context.Context) (application.GovernIncidentResult, error) {
			return regs.incidents.Resume(ctx, spec)
		}
		return govern, spec.Suspension.String(), nil
	default:
		spec, err := takeoverSpecFromJSON(raw)
		if err != nil {
			return nil, "", err
		}
		govern := func(ctx context.Context) (application.GovernIncidentResult, error) {
			return regs.incidents.TakeOver(ctx, spec)
		}
		return govern, intervalReference(spec.Interval), nil
	}
}

// execute 是 perform 的词形入口：认命令词、交回一行答复与退出码。
func execute(
	ctx context.Context,
	command string,
	raw []byte,
	identity channelIdentity,
	regs registrars,
) (string, int) {
	channelCommand, known := domain.ParseChannelCommand(command)
	if !known {
		return fmt.Sprintf("未知登记种类 %q", command), exitUsage
	}
	answer := perform(ctx, channelCommand, raw, identity, regs)
	return answer.Message, int(answer.Verdict)
}

// tracedIncidentOutcome 圈定要留痕的治理答案：落册与已在册。拒绝与悬空引用没碰过
// 登记册，未决则连落没落都不知道——痕只陪真实到达登记册的执行。
func tracedIncidentOutcome(outcome application.GovernIncidentOutcome) bool {
	switch outcome {
	case application.SuspensionRecorded, application.SuspensionExisting,
		application.ResumptionRecorded, application.ResumptionExisting,
		application.TakeoverRecorded, application.TakeoverExisting:
		return true
	default:
		return false
	}
}

func traceExecution(
	ctx context.Context,
	regs registrars,
	command domain.ChannelCommand,
	reference string,
	identity channelIdentity,
	landed bool,
	outcome string,
) error {
	if !landed {
		return nil
	}
	return regs.tracer.Append(ctx, pgadapter.ChannelExecution{
		Command:         command,
		RecordReference: reference,
		OSUser:          identity.osUser,
		Hostname:        identity.hostname,
		Operator:        identity.operator,
		Outcome:         outcome,
		ExecutedAt:      regs.clock.Now(),
	})
}

// intervalReference 是留痕指名权威区间那一行的引用：四维身份加生效起止。
func intervalReference(interval domain.AuthorityInterval) string {
	reference := interval.ObjectScope + "/" + interval.Capability + "/" + interval.FactKind +
		"/" + interval.Authority + "/" + interval.From.UTC().Format(time.RFC3339)
	if !interval.To.IsZero() {
		reference += "/" + interval.To.UTC().Format(time.RFC3339)
	}
	return reference
}

// incidentAnswer 把治理用例答案译成退出码。续办引用非空优先成治理退出码：记录已
// 入册但下游意图没交出去，这一格要人看过再走，不能混进 0 里被忽略。
func incidentAnswer(command string, outcome application.GovernIncidentOutcome, handoffRef string) (string, int) {
	message := command + ": " + outcome.String()
	if handoffRef != "" {
		return fmt.Sprintf("%s（已入册，下游意图未交出去，续办引用 %s）", message, handoffRef), exitGovernance
	}
	switch outcome {
	case application.SuspensionRecorded, application.SuspensionExisting,
		application.ResumptionRecorded, application.ResumptionExisting:
		return message, exitRegistered
	case application.SuspensionNotFound, application.GovernIncidentNotAccepted:
		return message, exitUsage
	default:
		return message, exitUndecided
	}
}

// takeoverAnswer 与 incidentAnswer 同一套退出码，另把冲突阻断列成与权威区间登记相同的治理格。
func takeoverAnswer(
	outcome application.GovernIncidentOutcome,
	handoffRef string,
	conflicts []domain.AuthorityConflict,
) (string, int) {
	message := commandTakeover + ": " + outcome.String()
	if handoffRef != "" {
		return fmt.Sprintf("%s（已入册，下游意图未交出去，续办引用 %s）", message, handoffRef), exitGovernance
	}
	switch outcome {
	case application.TakeoverRecorded, application.TakeoverExisting:
		return message, exitRegistered
	case application.TakeoverConflictBlocked:
		return message + indented(conflictLines(conflicts)), exitGovernance
	case application.GovernIncidentNotAccepted:
		return message, exitUsage
	default:
		return message, exitUndecided
	}
}

// intervalAnswer 把权威区间登记答案译成退出码。冲突阻断带全部冲突对——处置者要
// 知道撞上了哪些区间。
func intervalAnswer(
	outcome application.RegisterAuthorityIntervalOutcome,
	conflicts []domain.AuthorityConflict,
) (string, int) {
	message := commandAuthorityInterval + ": " + outcome.String()
	switch outcome {
	case application.IntervalRegistered, application.IntervalAlreadyRegistered:
		return message, exitRegistered
	case application.IntervalConflictBlocked:
		return message + indented(conflictLines(conflicts)), exitGovernance
	case application.IntervalNotAccepted:
		return message, exitUsage
	default:
		return message, exitUndecided
	}
}

// stageReviewReference 是留痕指名那次评审决定的引用：评审目标加候选组，正是决定的幂等键。
func stageReviewReference(command application.RecordStageReviewCommand) string {
	return command.Review.Objective + "/" + command.Review.Candidates.String()
}

// stageReviewDetail 把评审答案里要人看的那部分摊成文字：两类冲突逐对列出，两类续办引用
// 原样给出。决定已落而区间或覆盖关系边没追加上时，续办引用非空。
func stageReviewDetail(result application.RecordStageReviewResult) stageReviewNote {
	note := stageReviewNote{}
	note.conflicts = append(note.conflicts, conflictLines(result.Conflicts())...)
	for _, conflict := range result.CoverageConflicts() {
		note.conflicts = append(note.conflicts, formatRelation(conflict.Declared)+" 撞在册 "+formatRelation(conflict.Existing))
	}
	for _, pending := range []string{result.IntervalContinuation(), result.CoverageContinuation()} {
		if pending != "" {
			note.continuations = append(note.continuations, pending)
		}
	}
	return note
}

type stageReviewNote struct {
	conflicts     []string
	continuations []string
}

// stageReviewAnswer 把候选组与评审两段答案译成退出码。候选组没进册就没有评审可言，先看它；
// 同标识异内容是治理答案（组不可扩张，要换新组标识，人看过再走），不是输入畸形。评审已落
// 而续办引用非空时同样成治理退出码——决定在册、区间或边缺着，不能混进 0 里被忽略。
func stageReviewAnswer(
	fixed application.FixCandidateSetOutcome,
	outcome application.StageReviewOutcome,
	note stageReviewNote,
) (string, int) {
	switch fixed {
	case application.CandidateSetFixed, application.CandidateSetAlreadyFixed:
	case application.CandidateSetContentConflict:
		return commandStageReview + ": CANDIDATE_SET_" + fixed.String() +
			"（同标识的候选版本组已按另一份内容固定，组不可扩张——换一个候选组标识）", exitGovernance
	case application.CandidateSetNotAccepted:
		return commandStageReview + ": CANDIDATE_SET_" + fixed.String(), exitUsage
	default:
		return commandStageReview + ": CANDIDATE_SET_" + fixed.String(), exitUndecided
	}

	message := commandStageReview + ": " + outcome.String() + indented(note.conflicts)
	switch outcome {
	case application.ReviewRecorded, application.ReviewExistingDecision:
		if len(note.continuations) > 0 {
			return fmt.Sprintf("%s（已入册，区间或覆盖关系边未追加上，续办引用 %v）", message, note.continuations), exitGovernance
		}
		return message, exitRegistered
	case application.AuthorityConflictBlocked, application.CoverageConflictBlocked:
		return message, exitGovernance
	case application.ReviewNotAccepted:
		return message, exitUsage
	default:
		return message, exitUndecided
	}
}

func formatRelation(relation domain.ScopeVersionRelation) string {
	return fmt.Sprintf("%s → %s %s", relation.Predecessor(), relation.Successor(), relation.Kind())
}

func formatInterval(interval domain.AuthorityInterval) string {
	to := "开放"
	if !interval.To.IsZero() {
		to = interval.To.UTC().Format(time.RFC3339)
	}
	return fmt.Sprintf("[%s/%s/%s] %s（%s ~ %s）",
		interval.ObjectScope, interval.Capability, interval.FactKind,
		interval.Authority, interval.From.UTC().Format(time.RFC3339), to)
}

// conflictLines 把权威冲突逐对摊成「甲 撞 乙」：处置者要知道撞上了哪些区间。
func conflictLines(conflicts []domain.AuthorityConflict) []string {
	lines := make([]string, 0, len(conflicts))
	for _, conflict := range conflicts {
		lines = append(lines, formatInterval(conflict.First)+" 撞 "+formatInterval(conflict.Second))
	}
	return lines
}

func indented(lines []string) string {
	text := ""
	for _, line := range lines {
		text += "\n  " + line
	}
	return text
}
