package application

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/customscompliance/ports"
)

// UC-CC-009 步 4–7 的编排（票 mechanism-executor-triage/07 CC-c）：形成税费付款协作事项
// （步 4–5）、接收外部资金事实引用（步 6 的 CC 半边）、形成税费付款核对（步 7）。
// verify_release_gate.go 另做步 10。
//
// 三件分开写口、分开幂等键，因为它们是 UC-CC-009「七层对象必须分离」里的三层：付款协作、
// 外部资金事实、关务付款判断——压成一个「税费状态」正是那节禁的事。三者的先后由核对那一
// 步的两道前置守：没有已接收的资金事实、没有已形成的协作事项都核不起来，各有自己的格。
//
// 核对的三轴（覆盖/差额/有效性）与关联依据由调用方交进来，编排不从金额相等推：真实程序
// 的付款条件与关联规则属实例半边（UC-CC-009「付款义务与门禁关系规则」那行），今天没有
// 它们，编排能守的是「无依据不关联」（无权威依据时保持外部资金事实待关联）与「三轴集外不受
// 理」。与 RegisterGateFinding 收登记方判断的形状同一族。
//
// 步 8 向 settlement-accounting 的交接（票 sa-cc/05）在核对**形成**那一格同事务交出：信封只带
// 引用（租户、申报范围、税费引用、资金事实引用、版本指纹），三轴留在本上下文的核对册里由 SA
// 按引用回读——CC 是核对的权威，「核对形成」也不是「代垫成立」（SA CONTEXT：任一单项输入不能
// 直接推导实际代垫）。`已存在`不重发、前置未齐与待关联不发：信封说的是「这一版核对已形成」。
// 事务由进程级入口给出。

// DutyReconciliationOutcome 是本编排三个方法共用的应用处理结果。
type DutyReconciliationOutcome uint8

const (
	DutyReconciliationOutcomeInvalid DutyReconciliationOutcome = iota
	CollaborationFormed
	CollaborationExisting
	CollaborationContentConflict
	FundsFactReceived
	FundsFactExisting
	FundsFactContentConflict
	FundsFactPendingAssociation
	FundsFactNotReceived
	CollaborationNotFormed
	DutyVerificationFormed
	DutyVerificationExisting
	DutyReconciliationNotAccepted
	DutyReconciliationUndecided
)

func (outcome DutyReconciliationOutcome) String() string {
	switch outcome {
	case CollaborationFormed:
		return "COLLABORATION_FORMED"
	case CollaborationExisting:
		return "EXISTING_COLLABORATION"
	case CollaborationContentConflict:
		return "COLLABORATION_CONTENT_CONFLICT"
	case FundsFactReceived:
		return "FUNDS_FACT_RECEIVED"
	case FundsFactExisting:
		return "EXISTING_FUNDS_FACT"
	case FundsFactContentConflict:
		return "FUNDS_FACT_CONTENT_CONFLICT"
	case FundsFactPendingAssociation:
		return "FUNDS_FACT_PENDING_ASSOCIATION"
	case FundsFactNotReceived:
		return "FUNDS_FACT_NOT_RECEIVED"
	case CollaborationNotFormed:
		return "COLLABORATION_NOT_FORMED"
	case DutyVerificationFormed:
		return "DUTY_VERIFICATION_FORMED"
	case DutyVerificationExisting:
		return "EXISTING_DUTY_VERIFICATION"
	case DutyReconciliationNotAccepted:
		return "NOT_ACCEPTED"
	case DutyReconciliationUndecided:
		return "UNDECIDED"
	default:
		return ""
	}
}

// DutyReconciliationReason 指名未决停在哪一步等谁，按恢复动作分格（ADR-0029）。DutyObligationBasisAbsent
// 是业务上的未决（UC-CC-009 步 4 的第四个结果「未决」）：既无核定税费也无明确无需付款依据——UC-CC-009
// 「没有税费结果不能被解释为无需付款」，编排不形成支付指令也不替它选一格。付款人那两格（票 sa-cc/12
// 裁决 2，CC CONTEXT「规则要求但缺失时保持未决」）：PayerRequiredNotProvided 等的是**来源补事实**——真实
// 程序要求付款人而这条事实的来源没给；PayerRequirementNotConfigured 等的是**登记方补规则**——这个程序
// 还没登「要不要付款人」，核对不进行、不取任何默认。两格恢复动作不同，所以是两个词。其余几格是依赖故障，
// 按哪一口不可用点名（规则读口自己答不出与「规则未配置」也是两格：前者重投会变，后者不会）。
type DutyReconciliationReason uint8

const (
	DutyReconciliationReasonNone DutyReconciliationReason = iota
	DutyObligationBasisAbsent
	PayerRequiredNotProvided
	PayerRequirementNotConfigured
	CollaborationStoreUnavailable
	FundsFactRegisterUnavailable
	PayerRequirementViewUnavailable
	DutyVerificationStoreUnavailable
	// DutyVerificationHandoffUnavailable 只由重派编排给出（票 sa-cc/29 裁决 2 (a)）：核对已形成、交结算意图时 Outbox
	// 存储或事务不可用。人重核路上同一件事仍折成续办引用交调用方（裁决 3），不走这一格。
	DutyVerificationHandoffUnavailable
)

// dependencyFailure 把未决按恢复动作分成两半（ADR-0029）：真——哪一口不可用，重投会变，消费门该重投；假——业务未决
// （等来源补事实 / 等登记方补规则 / 等税费结果），重投同样内容不会变，该入账交人。资金事实新版本到达的重派编排按它
// 决定「整笔重投」还是「这一条谱系点名交人」。集外的零值答假：它不是任何一格未决。
func (reason DutyReconciliationReason) dependencyFailure() bool {
	switch reason {
	case CollaborationStoreUnavailable,
		FundsFactRegisterUnavailable,
		PayerRequirementViewUnavailable,
		DutyVerificationStoreUnavailable,
		DutyVerificationHandoffUnavailable:
		return true
	default:
		return false
	}
}

func (reason DutyReconciliationReason) String() string {
	switch reason {
	case DutyObligationBasisAbsent:
		return "DUTY_OBLIGATION_BASIS_ABSENT"
	case PayerRequiredNotProvided:
		return "PAYER_REQUIRED_NOT_PROVIDED"
	case PayerRequirementNotConfigured:
		return "PAYER_REQUIREMENT_NOT_CONFIGURED"
	case CollaborationStoreUnavailable:
		return "COLLABORATION_STORE_UNAVAILABLE"
	case FundsFactRegisterUnavailable:
		return "FUNDS_FACT_REGISTER_UNAVAILABLE"
	case PayerRequirementViewUnavailable:
		return "PAYER_REQUIREMENT_VIEW_UNAVAILABLE"
	case DutyVerificationStoreUnavailable:
		return "DUTY_VERIFICATION_STORE_UNAVAILABLE"
	case DutyVerificationHandoffUnavailable:
		return "DUTY_VERIFICATION_HANDOFF_UNAVAILABLE"
	default:
		return ""
	}
}

type DutyReconciliationResult struct {
	outcome    DutyReconciliationOutcome
	reason     DutyReconciliationReason
	handoffRef string
	handoffErr error
	// verificationKey 是`核对已形成`或`已存在`时落在册上的那一行的键。`已存在`可能是 CCC-1 之前
	// 入册的旧行，键上是无版本指纹，不能拿本次命令的 CCC-1 指纹重拼。
	verificationKey ports.DutyVerificationKey
}

func (result DutyReconciliationResult) Outcome() DutyReconciliationOutcome {
	return result.outcome
}

// UndecidedReason 只在`未决`时非零。
func (result DutyReconciliationResult) UndecidedReason() DutyReconciliationReason {
	return result.reason
}

// HandoffReference 非空说明这一版核对已入册但结算意图还没交出去；只在`核对已形成`那一格
// 可能非空。它不像本上下文其余编排那样靠「重放重发」兑现：本口`已存在`不重发（VerifyPayment
// 注释里的理由），续办引用因此是给运维看的坐标，不是给下一次调用的重投指令。
func (result DutyReconciliationResult) HandoffReference() string {
	return result.handoffRef
}

// HandoffError 是续办引用背后的原始交接错误，与 HandoffReference 同时在场、同时缺席。人重核路只看引用（票 sa-cc/05
// 的形，裁决 3 不动）；重派编排要的是错误本身——它得分「依赖不可用」与「信封被框架确定性拒收」两格，引用分不出
// （票 sa-cc/29 裁决 2）。
func (result DutyReconciliationResult) HandoffError() error {
	return result.handoffErr
}

func dutyUndecided(reason DutyReconciliationReason) DutyReconciliationResult {
	return DutyReconciliationResult{outcome: DutyReconciliationUndecided, reason: reason}
}

// FormDutyCollaborationCommand 携带一次协作事项形成：义务依据两格之一（核定税费引用，或
// 真实程序的明确无需付款依据）加范围、法定义务人、付款要求来源与责任交接目标。FormedAt 不是
// 输入，取时钟。
type FormDutyCollaborationCommand struct {
	TenantID    domain.TenantID
	Kind        domain.DutyObligationKind
	Duty        domain.AssessedDutyReference
	NoPayBasis  string
	Scope       domain.DecisionScopeReference
	Obligor     domain.LegalObligorReference
	Requirement domain.PaymentRequirementSource
	Target      domain.ResponsibilityTargetReference
}

// ReceiveExternalFundsFactCommand 携带一次外部资金事实的入向登记（步 6 的 CC 半边）。
type ReceiveExternalFundsFactCommand struct {
	TenantID     domain.TenantID
	Registration ports.ExternalFundsFactRegistration
}

// VerifyDutyPaymentCommand 携带一次税费付款核对：核对身份三维（税费版本、资金事实、范围）、
// 三轴判断与关联依据，以及这次核对在哪个监管程序下判。Basis 是「凭什么把这笔资金关联到这版税费」
// 的证据引用（真实规则或来源提供的关联依据）——空即无权威依据，编排保持资金事实待关联而不形成
// 核对。Procedure 是付款人那一维的规则要按哪个真实程序读（票 sa-cc/12 裁决 1）：范围与程序不是一对一
// （门禁键里范围与边界并列就是这个意思），所以像三轴一样由调用方交进来、编排不从范围推；调用方给的
// 程序与案件实际程序不核一致（票 sa-cc/22 裁决 1：「范围 → 当前有效程序」这条边在 CC 的语言里今天不存在，
// 造它是新的领域事实，不在核对编排里顺手立）。程序随核对记下并折进版本指纹——事后看得出付款人维是按哪个
// 程序的规则判的，错报的程序也留在记录上。FundsVersion 是这次核对比的是资金事实的哪一版（票 sa-cc/19 裁决 3）：
// 必填，前置与付款人维都按这一版读——同一事实两版并存时「最近接收」答不出核对所指，命令自己说。
type VerifyDutyPaymentCommand struct {
	TenantID     domain.TenantID
	Duty         domain.AssessedDutyReference
	Funds        domain.ExternalFundsFactReference
	FundsVersion domain.FundsFactVersion
	Scope        domain.DecisionScopeReference
	Procedure    domain.CustomsProcedureReference
	Coverage     domain.DutyCoverage
	Delta        domain.DutyDelta
	Validity     domain.DutyFactValidity
	Basis        string
}

type DutyPaymentReconciliationDeps struct {
	Collaborations ports.DutyCollaborationStore
	Funds          ports.ExternalFundsFactRegister
	Verifications  ports.DutyVerificationStore
	// PayerRules 是「真实程序要不要求付款人」的规则读口，只被 VerifyPayment 读（票 sa-cc/12 裁决 2 的三停格）。
	// 与 Handoff 同一条理由：只走 ReceiveFundsFact 的装配点也得接真口。
	PayerRules ports.PayerRequirementRuleView
	// Handoff 是步 8 的结算交接口，只被 VerifyPayment 在核对形成那一格调用。只走 FormCollaboration
	// 或 ReceiveFundsFact 的装配点也得接真口——构造门对每一口一视同仁，漏装要在启动那一刻炸出来。
	Handoff ports.DutyPaymentVerificationHandoff
	Clock   ports.Clock
}

type DutyPaymentReconciliationHandler struct {
	deps DutyPaymentReconciliationDeps
}

// ErrNilDependency 是构造门对缺件的唯一答复；哪一口缺在包装信息里点名。它必须是构造期的错误而不是
// 运行期的 panic：装配疏漏要在进程启动那一刻炸出来，而不是等第一封资金事实信封到达、编排解引用
// 那一口时才发现——那时它与「登记册暂不可用」折出的`未决`在消费门那侧长得一样，重投也救不回来。
// 与 settlementaccounting/application 的 NewApplyPreAcceptanceControlHandler 同一纪律（票 sa-cc/14）。
var ErrNilDependency = errors.New("customs compliance: duty payment reconciliation dependency is nil")

func NewDutyPaymentReconciliationHandler(deps DutyPaymentReconciliationDeps) (*DutyPaymentReconciliationHandler, error) {
	for _, dependency := range []struct {
		name    string
		missing bool
	}{
		{"duty collaboration store", deps.Collaborations == nil},
		{"external funds fact register", deps.Funds == nil},
		{"duty verification store", deps.Verifications == nil},
		{"payer requirement rule view", deps.PayerRules == nil},
		{"duty payment verification handoff", deps.Handoff == nil},
		{"clock", deps.Clock == nil},
	} {
		if dependency.missing {
			return nil, fmt.Errorf("%w: %s", ErrNilDependency, dependency.name)
		}
	}
	return &DutyPaymentReconciliationHandler{deps: deps}, nil
}

// FormCollaboration 形成协作事项（步 4–5）。领域两格的形状（核定格必带税费引用不带无需
// 付款依据、无需付款格必带依据）由 FormDutyCollaboration 把门；「哪一格都不是」是它的独立哨兵
// ErrCollaborationNotFundable，翻成业务未决而不是未受理——矛盾输入与「税费结果还没到」是
// 两回事，后者的续办是等 UC-CC-006 的核定税费或真实程序的无需付款依据。
func (handler *DutyPaymentReconciliationHandler) FormCollaboration(
	ctx context.Context,
	command FormDutyCollaborationCommand,
) (DutyReconciliationResult, error) {
	if blankTenant(command.TenantID) {
		return DutyReconciliationResult{outcome: DutyReconciliationNotAccepted}, nil
	}
	collaboration, err := domain.FormDutyCollaboration(domain.DutyCollaborationSpec{
		Kind:        command.Kind,
		Duty:        command.Duty,
		NoPayBasis:  command.NoPayBasis,
		Scope:       command.Scope,
		Obligor:     command.Obligor,
		Requirement: command.Requirement,
		Target:      command.Target,
		FormedAt:    handler.deps.Clock.Now(),
	})
	switch {
	case errors.Is(err, domain.ErrCollaborationNotFundable):
		return dutyUndecided(DutyObligationBasisAbsent), nil
	case err != nil:
		return DutyReconciliationResult{outcome: DutyReconciliationNotAccepted}, nil
	}

	saved, err := handler.deps.Collaborations.SaveCollaboration(ctx, command.TenantID, collaboration)
	if err != nil {
		return dutyUndecided(CollaborationStoreUnavailable), nil
	}
	if saved == ports.CaseConfigurationRegistered {
		return DutyReconciliationResult{outcome: CollaborationFormed}, nil
	}

	duty, _ := collaboration.Duty()
	existing, found, err := handler.deps.Collaborations.FindCollaboration(ctx, command.TenantID, collaboration.Scope(), duty, collaboration.Kind())
	if err != nil || !found {
		return dutyUndecided(CollaborationStoreUnavailable), nil
	}
	if !sameCollaboration(existing, collaboration) {
		return DutyReconciliationResult{outcome: CollaborationContentConflict}, nil
	}
	return DutyReconciliationResult{outcome: CollaborationExisting}, nil
}

// sameCollaboration 逐字段比两份协作事项，形成时间不比：重放时时钟已经走了，而重放比的是
// 内容不是时刻。
func sameCollaboration(existing, requested domain.DutyPaymentCollaboration) bool {
	existingDuty, _ := existing.Duty()
	requestedDuty, _ := requested.Duty()
	existingBasis, _ := existing.NoPayBasis()
	requestedBasis, _ := requested.NoPayBasis()
	return existing.Kind() == requested.Kind() &&
		existingDuty == requestedDuty &&
		existingBasis == requestedBasis &&
		existing.Scope() == requested.Scope() &&
		existing.Obligor() == requested.Obligor() &&
		existing.Requirement() == requested.Requirement() &&
		existing.Target() == requested.Target()
}

// ReceiveFundsFact 登记一条外部资金事实的一个版本（步 6 的 CC 半边）。引用、版本、来源身份、币种、业务
// 时间必备；付款人是「来源提供或真实程序要求的」维度（CONTEXT「税费付款核对」）——来源未提供不拒收，
// 登记里显式记「未提供」（CONTEXT「未提供或不适用必须明确记录」），要不要它是核对时对着真实程序
// 的规则问的事（VerifyPayment 的三停格，票 sa-cc/12 裁决 2）；两格都不是的零值付款人是矛盾输入。
// 金额允许为零（付款失败、撤销这类来源事实本就没有正向金额），为负是矛盾输入。
//
// 幂等键是（引用 + 版本）（票 sa-cc/13 裁决 1）：更正 / 撤销在提供方是同一事实的新版本回指前版，到这里是
// 新一行——原版本一字不动（UC-CC-009「不删除原付款、不按最后到达覆盖」）；同版本同内容是重放`已存在`，
// 同版本换内容才是`内容冲突`（同一版本两个来源各说一套）。回指是提供方给的字面，照登不校验前版是否已到
// （版本链的权威在提供方）；回指自己是形状矛盾，`未受理`。「新版本到达 → 形成新核对版本」不在这里触发——本口
// 只保证登记册看得见它；接着做的是 RederiveDutyVerificationsOnFundsFactVersion，由调用方在本口答`已接收`之后、
// 同一事务里调（票 sa-cc/19 做法 1：触发另起一只编排，不塞进登记）。
func (handler *DutyPaymentReconciliationHandler) ReceiveFundsFact(
	ctx context.Context,
	command ReceiveExternalFundsFactCommand,
) (DutyReconciliationResult, error) {
	registration := command.Registration
	if blankTenant(command.TenantID) ||
		strings.TrimSpace(registration.Fact.String()) == "" ||
		strings.TrimSpace(registration.Version.String()) == "" ||
		registration.Corrects == registration.Version ||
		strings.TrimSpace(registration.Source) == "" ||
		!registration.Payer.Valid() ||
		strings.TrimSpace(registration.Currency) == "" ||
		registration.AmountMinor < 0 ||
		registration.OccurredAt.IsZero() {
		return DutyReconciliationResult{outcome: DutyReconciliationNotAccepted}, nil
	}

	saved, err := handler.deps.Funds.RegisterFundsFact(ctx, command.TenantID, registration)
	if err != nil {
		return dutyUndecided(FundsFactRegisterUnavailable), nil
	}
	if saved == ports.CaseConfigurationRegistered {
		return DutyReconciliationResult{outcome: FundsFactReceived}, nil
	}

	versions, err := handler.deps.Funds.ListFundsFactVersions(ctx, command.TenantID, registration.Fact)
	if err != nil {
		return dutyUndecided(FundsFactRegisterUnavailable), nil
	}
	for _, existing := range versions {
		if existing.Version != registration.Version {
			continue
		}
		if !sameFundsFactVersion(existing, registration) {
			return DutyReconciliationResult{outcome: FundsFactContentConflict}, nil
		}
		return DutyReconciliationResult{outcome: FundsFactExisting}, nil
	}
	// 写口说`已登记`、读口却列不出那一版：登记册自相矛盾，是依赖故障不是业务答案。
	return dutyUndecided(FundsFactRegisterUnavailable), nil
}

// sameFundsFactVersion 逐字段比同一版本的两份登记：回指也是内容的一维——同版本换回指说的是两条不同的
// 更正链，与换金额同为真冲突。
func sameFundsFactVersion(existing, requested ports.ExternalFundsFactRegistration) bool {
	return existing.Corrects == requested.Corrects &&
		existing.Source == requested.Source &&
		existing.Payer == requested.Payer &&
		existing.Currency == requested.Currency &&
		existing.AmountMinor == requested.AmountMinor &&
		existing.OccurredAt.Equal(requested.OccurredAt)
}

// VerifyPayment 形成税费付款核对（步 7）。两道前置各有自己的格（资金事实未接收 / 协作事项
// 未形成），无关联依据保持待关联；三轴集外由领域构造拒。同三维同内容是重放，同三维换内容
// 是新版本追加——迟到事实按新版本进，不按到达顺序覆盖。
//
// 付款人那一维在两道前置之后、形成之前判（票 sa-cc/12 裁决 2，三停格）：按命令所指的监管程序读
// 「要不要求付款人」——没登 → 未决 PayerRequirementNotConfigured，核对不进行、不取任何默认（等登记方
// 补规则）；登了要求而这条事实的来源没给 → 未决 PayerRequiredNotProvided（等来源补事实，CC CONTEXT
// 「规则要求但缺失时保持未决」——不是「不适用」，不适用是「这条维度与本程序无关」，与「该有而没有」
// 是两格）；不要求 → 付款人「未提供」原样带着，核对照常。
//
// 形成那一格同事务交结算意图（步 8）。`已存在`不重发，与本上下文其余编排「重放重发同一份」
// 不同形，理由在事务边界上：信封与核对版本由同一笔事务落下，库侧入队失败会让整笔事务连核对
// 一起中止，重跑仍走`形成`那一格并再铸同一封——重放时没有「版本在、信封不在」要补的那一格；
// 而每一版核对各有自己的信封（ID 含指纹），重放`已存在`再交一次只会被 EnqueueOnce 吞掉，
// 对下游是零信息。续办引用覆盖的是非库侧的交接失败（装配缺陷一类），那一格响亮而不是等重放。
//
// 「已存在」只答给现在算数的那一版：人把一笔从「付清」改成「没付够」、又改回「付清」，第三次的内容册上已经有了，可算数的是第二次，
// 答`已存在`就是说办成了而门禁照旧拦着。这时另立一版，指纹里带上它接在哪一版之后；同一次重按接的还是那一版，仍撞在同一行上。
func (handler *DutyPaymentReconciliationHandler) VerifyPayment(
	ctx context.Context,
	command VerifyDutyPaymentCommand,
) (DutyReconciliationResult, error) {
	return handler.verifyPayment(ctx, command, true)
}

// verifyPayment 的 restate 说这次的话要不要压过现在算数的那一版。资金事实新版本到达后的重新派生不压：同一封信封重投时，人可能已经照新
// 版本核对过了，旧派生再立一版会把核对过的又打回待确认。
func (handler *DutyPaymentReconciliationHandler) verifyPayment(
	ctx context.Context,
	command VerifyDutyPaymentCommand,
	restate bool,
) (DutyReconciliationResult, error) {
	if blankTenant(command.TenantID) ||
		strings.TrimSpace(command.Duty.String()) == "" ||
		strings.TrimSpace(command.Funds.String()) == "" ||
		strings.TrimSpace(command.FundsVersion.String()) == "" ||
		strings.TrimSpace(command.Scope.String()) == "" ||
		strings.TrimSpace(command.Procedure.String()) == "" ||
		command.Coverage.String() == "" ||
		command.Delta.String() == "" ||
		command.Validity.String() == "" {
		return DutyReconciliationResult{outcome: DutyReconciliationNotAccepted}, nil
	}
	if strings.TrimSpace(command.Basis) == "" {
		// 金额相等、同一范围、同一付款人都不单独构成权威关联（UC-CC-009 核对规则）；说不出
		// 依据就不关联，事实留在待关联。
		return DutyReconciliationResult{outcome: FundsFactPendingAssociation}, nil
	}

	// 前置按命令所指的那一版读：别的版本在册不算这一版已接收——核对比的就是这一版（票 sa-cc/19 做法 3）。
	fact, found, err := handler.deps.Funds.LoadFundsFactVersion(ctx, command.TenantID, command.Funds, command.FundsVersion)
	if err != nil {
		return dutyUndecided(FundsFactRegisterUnavailable), nil
	} else if !found {
		return DutyReconciliationResult{outcome: FundsFactNotReceived}, nil
	}
	if _, found, err := handler.deps.Collaborations.FindCollaboration(
		ctx, command.TenantID, command.Scope, command.Duty, domain.ObligationFromAssessedDuty); err != nil {
		return dutyUndecided(CollaborationStoreUnavailable), nil
	} else if !found {
		return DutyReconciliationResult{outcome: CollaborationNotFormed}, nil
	}

	requirement, configured, err := handler.deps.PayerRules.LoadPayerRequirement(ctx, command.TenantID, command.Procedure)
	if err != nil {
		return dutyUndecided(PayerRequirementViewUnavailable), nil
	} else if !configured {
		return dutyUndecided(PayerRequirementNotConfigured), nil
	}
	switch err := requirement.Admit(fact.Payer); {
	case errors.Is(err, domain.ErrFundsPayerRequired):
		return dutyUndecided(PayerRequiredNotProvided), nil
	case err != nil:
		// 登记册里读回的规则或付款人立不起来是库被旁路改过，不是任何一格业务答案。
		return DutyReconciliationResult{}, fmt.Errorf("verify duty payment: payer dimension: %w", err)
	}

	verification, err := domain.VerifyDutyPayment(
		command.Duty, command.Funds, command.FundsVersion, command.Scope, command.Procedure,
		command.Coverage, command.Delta, command.Validity, handler.deps.Clock.Now())
	if err != nil {
		return DutyReconciliationResult{outcome: DutyReconciliationNotAccepted}, nil
	}
	digestAfter := func(after string) (string, error) {
		_, digest, err := domain.CanonicalizeDutyVerificationPayload(
			command.Coverage, command.Delta, command.Validity, command.Basis, command.Procedure.String(), command.FundsVersion.String(), after)
		return digest, err
	}
	verificationDigest, err := digestAfter("")
	if err != nil {
		return DutyReconciliationResult{}, err
	}
	record := ports.DutyVerificationRecord{
		Key: ports.DutyVerificationKey{
			TenantID: command.TenantID,
			Duty:     command.Duty,
			Funds:    command.Funds,
			Scope:    command.Scope,
			Digest:   verificationDigest,
		},
		Verification: verification,
		Basis:        command.Basis,
	}
	// CCC-1 之前入册的核对，键上是无版本指纹：同内容要认作那一行，不能因为 CCC-1 键撞不上就再落一版、
	// 再铸一封信封（ADR-0014）。
	unversionedKey := record.Key
	unversionedKey.Digest = unversionedVerificationDigest(command)
	for _, said := range []ports.DutyVerificationKey{unversionedKey, record.Key} {
		if _, found, err := handler.deps.Verifications.FindVerification(ctx, said); err != nil {
			return dutyUndecided(DutyVerificationStoreUnavailable), nil
		} else if !found {
			continue
		}
		current, found, err := handler.deps.Verifications.LoadCurrentVerification(ctx, command.TenantID, command.Scope, command.Duty)
		if err != nil || !found {
			return dutyUndecided(DutyVerificationStoreUnavailable), nil
		}
		if sameVerification(current, record) {
			return DutyReconciliationResult{outcome: DutyVerificationExisting, verificationKey: current.Key}, nil
		}
		if !restate {
			return DutyReconciliationResult{outcome: DutyVerificationExisting, verificationKey: said}, nil
		}
		if record.Key.Digest, err = digestAfter(current.Key.Digest); err != nil {
			return DutyReconciliationResult{}, err
		}
		break
	}
	saved, err := handler.deps.Verifications.SaveVerification(ctx, record)
	if err != nil {
		return dutyUndecided(DutyVerificationStoreUnavailable), nil
	}
	if saved == ports.CaseConfigurationRegistered {
		result := DutyReconciliationResult{outcome: DutyVerificationFormed, verificationKey: record.Key}
		result.handoffRef, result.handoffErr = handler.handOffVerification(ctx, record.Key, verification)
		return result, nil
	}
	// 指纹里已含三轴、依据、程序与资金版本：撞键即同内容，不必再读回比。
	return DutyReconciliationResult{outcome: DutyVerificationExisting, verificationKey: record.Key}, nil
}

// sameVerification 比两版核对说的是不是同一句话，核对时刻不比。
func sameVerification(existing, requested ports.DutyVerificationRecord) bool {
	said, now := existing.Verification, requested.Verification
	return existing.Key.Funds == requested.Key.Funds && said.FundsVersion() == now.FundsVersion() &&
		said.Procedure() == now.Procedure() &&
		said.Coverage() == now.Coverage() && said.Delta() == now.Delta() && said.Validity() == now.Validity() &&
		strings.TrimSpace(existing.Basis) == strings.TrimSpace(requested.Basis)
}

// handOffVerification 交结算意图。失败不翻核对，留续办引用指名哪一版没交出去，原始错误一并交出（HandoffError 头注）。
func (handler *DutyPaymentReconciliationHandler) handOffVerification(
	ctx context.Context,
	key ports.DutyVerificationKey,
	verification domain.DutyPaymentVerification,
) (string, error) {
	err := handler.deps.Handoff.HandOffDutyPaymentVerification(ctx, ports.DutyPaymentVerificationHandoffIntent{
		Key:          key,
		Verification: verification,
	})
	if err == nil {
		return "", nil
	}
	return "CONT-DUTY-VERIFICATION/" + key.Scope.String() + "/" + continuationHash(key.Digest), err
}
