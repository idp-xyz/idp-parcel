// audit_supplier_bill.go 编排 UC-SA-004 的审核半程：步 5 由授权审核责任方对一行上的一段金额给通过、争议或拒绝，通过的那一段
// 形成审核应付（ADR-0357），步 6 接收供应商贷项回指原应付，步 7 把两者的引用分别发布。它续在 receive_supplier_bill.go 的接收
// 半程之后，共用同一个处理器与依赖——接收记录是审核的唯一起点，命令里没有金额：审核改不了数字，只裁决这一行付多少、付哪一段。
package application

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

var (
	// ErrUnexpectedPayableSave 说明应付库交回了封闭集合以外的写入结果。
	ErrUnexpectedPayableSave = errors.New("settlement accounting: unexpected audited payable save outcome")
	// ErrUnexpectedAuditDecisionSave 说明审核决定库交回了封闭集合以外的写入结果。
	ErrUnexpectedAuditDecisionSave = errors.New("settlement accounting: unexpected audit decision save outcome")
	// ErrUnexpectedCreditNoteSave 说明贷项库交回了封闭集合以外的写入结果。
	ErrUnexpectedCreditNoteSave = errors.New("settlement accounting: unexpected supplier credit note save outcome")
)

// AuditOutcome 是一次审核决定的应用处理结果（ADR-0357 决定五）。按恢复动作分格（ADR-0029）：`行不可审`是通过超出了已匹配
// 金额，续办是争议或拒绝那一段、或先更正预期成本再以新版本匹配；`范围已裁决`是那一段已有结果，续办是重读这一行另挑一段。
type AuditOutcome uint8

const (
	AuditOutcomeInvalid AuditOutcome = iota
	PayableFormed
	PayableExistingResult
	PayableConflict
	LineNotAuditable
	AuditMustEscalate
	AuditNotAccepted
	AuditUndecided
	// PayableNumberingRuleCollision：形成审核应付时单据编号规则跳号到上限仍撞上已用的号（ADR-0355 决定八）。是答案不是故障：
	// 这一次不形成应付，要去规则册改格式；调用方必须回滚这一笔事务，取过的流水才释放。
	PayableNumberingRuleCollision
	// PayableDocumentNumberTooLong：编号规则带了责任法人，而这张应付归入的账户的法人代码太长，号超出长度上限。与撞号
	// 同一路：不形成应付，调用方必须回滚；别的法人照常，这一个要等规则册把格式改短。
	PayableDocumentNumberTooLong
	// AuditDisputeRecorded 与 AuditRejectionRecorded：争议、拒绝那一段已记下，不形成应付、不取号。
	AuditDisputeRecorded
	AuditRejectionRecorded
	// AuditDecisionExistingResult：同一份争议或拒绝重放，答原决定。通过的重放仍答 PayableExistingResult，带回应付与它的号。
	AuditDecisionExistingResult
	// AuditDecisionConflict：同一决定身份已用于另一份内容，这次是争议或拒绝；这次是通过时仍答 PayableConflict（旧载荷的词不变）。
	AuditDecisionConflict
	// AuditRangeAlreadyDecided：这一段与同一行上已有的决定重叠。通过与拒绝终局，争议只经再审解除。
	AuditRangeAlreadyDecided
	// AuditExpectedCostExceeded：这一段通过之后，各张账单凭同一版预期成本通过的金额之和会超过那一版的金额。这一行自己没超，
	// 超的是那一版成本——它已经被别的账单行通过过。不形成应付；超出的只能争议或拒绝。
	AuditExpectedCostExceeded
	// AuditActorNotAuditor：要通过或拒绝的操作者不是审核授权册上这家供应商在这个法人下的审核人，也不是这一行该由他批的升级审批人。
	// 不记决定、不形成应付；答复带登记的审核人，由他来审，或改登审核授权。
	AuditActorNotAuditor
)

// NumberNotIssued 说这一格是编号规则这一次没出号（撞号，或号太长）；含义与回滚要求同 StatementOutcome.NumberNotIssued。
func (outcome AuditOutcome) NumberNotIssued() bool {
	return outcome == PayableNumberingRuleCollision || outcome == PayableDocumentNumberTooLong
}

func (outcome AuditOutcome) String() string {
	switch outcome {
	case PayableFormed:
		return "PAYABLE_FORMED"
	case PayableExistingResult:
		return "EXISTING_PAYABLE"
	case PayableConflict:
		return "PAYABLE_CONFLICT"
	case LineNotAuditable:
		return "LINE_NOT_AUDITABLE"
	case AuditMustEscalate:
		return "AUDIT_MUST_ESCALATE"
	case AuditNotAccepted:
		return "SOURCE_NOT_ACCEPTED"
	case AuditUndecided:
		return "AUDIT_UNDECIDED"
	case PayableNumberingRuleCollision:
		return "NUMBERING_RULE_COLLISION"
	case PayableDocumentNumberTooLong:
		return "DOCUMENT_NUMBER_TOO_LONG"
	case AuditDisputeRecorded:
		return "DISPUTE_RECORDED"
	case AuditRejectionRecorded:
		return "REJECTION_RECORDED"
	case AuditDecisionExistingResult:
		return "EXISTING_DECISION"
	case AuditDecisionConflict:
		return "DECISION_CONFLICT"
	case AuditRangeAlreadyDecided:
		return "RANGE_ALREADY_DECIDED"
	case AuditExpectedCostExceeded:
		return "EXPECTED_COST_EXCEEDED"
	case AuditActorNotAuditor:
		return "ACTOR_NOT_AUDITOR"
	default:
		return ""
	}
}

// AuditUndecidedReason 指名审核停在哪一步等谁。各 *Unconfigured 格都是实例半边：审核授权
// （UC-SA-004「无授权不得人工接受或拒绝」，`AT-SA-088`）、供应商应付结算账户（`PAR-SET-01`）
// 与审核越权升级上限（ADR-0163）未登记时不默认放行、不虚构授权人、不推导账户、不把没有上限
// 当成不设限。
type AuditUndecidedReason uint8

const (
	AuditUndecidedReasonNone AuditUndecidedReason = iota
	AuditBillStoreUnavailable
	AuditAuthorityUnavailable
	AuditAuthorityUnconfigured
	PayableAccountUnavailable
	PayableAccountUnconfigured
	PayableStoreUnavailable
	AuditEscalationViewUnavailable
	AuditEscalationUnconfigured
	// AuditArrangementViewUnavailable：读不动应付账户的对账安排，定不了应付单据号的日期时区。
	AuditArrangementViewUnavailable
	// AuditDecisionStoreUnavailable：读不动或写不进审核决定册。
	AuditDecisionStoreUnavailable
	// AuditAuthorityNotOperator：审核授权册上这一组登的审核人不是一位操作者（早先登的角色名或工号），比不了点下提交的是不是他。
	// 也是实例半边：按操作者重登一条之后再审。
	AuditAuthorityNotOperator
)

func (reason AuditUndecidedReason) String() string {
	switch reason {
	case AuditBillStoreUnavailable:
		return "BILL_STORE_UNAVAILABLE"
	case AuditAuthorityUnavailable:
		return "AUDIT_AUTHORITY_UNAVAILABLE"
	case AuditAuthorityUnconfigured:
		return "AUDIT_AUTHORITY_UNCONFIGURED"
	case PayableAccountUnavailable:
		return "PAYABLE_ACCOUNT_UNAVAILABLE"
	case PayableAccountUnconfigured:
		return "PAYABLE_ACCOUNT_UNCONFIGURED"
	case PayableStoreUnavailable:
		return "PAYABLE_STORE_UNAVAILABLE"
	case AuditEscalationViewUnavailable:
		return "AUDIT_ESCALATION_VIEW_UNAVAILABLE"
	case AuditEscalationUnconfigured:
		return "AUDIT_ESCALATION_UNCONFIGURED"
	case AuditArrangementViewUnavailable:
		return "ARRANGEMENT_VIEW_UNAVAILABLE"
	case AuditDecisionStoreUnavailable:
		return "AUDIT_DECISION_STORE_UNAVAILABLE"
	case AuditAuthorityNotOperator:
		return "AUDIT_AUTHORITY_NOT_OPERATOR"
	default:
		return ""
	}
}

// AuditBillLineCommand 指名要审核哪份接收里的哪一行、哪一段，给哪种结果。刻意没有金额与账户：金额是那一段的长度、上限是册上的
// 已匹配金额，账户从已登记实例取——命令带得了它们，「供应商不能直接写入审核结果」就只剩一句话。Actor 是点下提交的那位操作者，
// 由接入身份认出、不由载荷给；它要等于审核授权册上登的审核人才审得了，超过越权升级上限的行要等于登的升级审批人才通过得了，决定上
// 记的审核人就是它。
//
// 两种形状（ADR-0357 决定五）：
//   - 新形给 Decision、Verdict、Range，可带 Basis 与 Resolves。Decision 是调用方生成的幂等键，通过时它就是所形成审核应付的
//     标识（ADR-0355 决定十）。
//   - 旧形只给 Payable：以它为标识，通过这一行的整段主张金额；摘要沿用旧形，旧应付的重放照旧认得。
//
// 两者只能给一种，混给答未受理。
type AuditBillLineCommand struct {
	TenantID domain.TenantID
	Claim    domain.BillClaimID
	Version  domain.BillClaimVersion
	Line     domain.BillLineReference
	Payable  domain.PayableID
	Decision domain.AuditDecisionID
	Verdict  domain.AuditVerdict
	Range    domain.AmountRange
	Basis    domain.AuditBasisReference
	Resolves domain.AuditDecisionID
	// OperationEvidence 只进审计，见 ports.AuditDecisionRecord 的同名格。
	OperationEvidence string
	// Actor 是这一次审核的操作者（`<发行方>#<主体标识>`）。
	Actor domain.AuditorReference
}

// wholeLine 说这是不是旧形载荷。
func (command AuditBillLineCommand) wholeLine() bool {
	return command.Payable.String() != ""
}

// decisionID 是这次决定的身份：旧形取应付标识。
func (command AuditBillLineCommand) decisionID() domain.AuditDecisionID {
	if command.wholeLine() {
		decision, _ := domain.NewAuditDecisionID(command.Payable.String())
		return decision
	}
	return command.Decision
}

func (command AuditBillLineCommand) verdict() domain.AuditVerdict {
	if command.wholeLine() {
		return domain.AuditPassed
	}
	return command.Verdict
}

type AuditResult struct {
	outcome      AuditOutcome
	reason       AuditUndecidedReason
	record       ports.AuditedPayableRecord
	hasRecord    bool
	decision     ports.AuditDecisionRecord
	hasDecision  bool
	matchedMinor int64
	passedMinor  int64
	// expectedMinor 与 expectedPassedMinor 只在`预期成本已用尽`时有值。
	expectedMinor       int64
	expectedPassedMinor int64
	continuation        string
	handoff             string
	// registeredAuditor 只在 AuditActorNotAuditor 时有值：册上登的那位审核人。
	registeredAuditor domain.AuditorReference
	// escalationApprover 只在 AuditMustEscalate 且登了升级审批人时有值。
	escalationApprover domain.AuditorReference
	// cause 与 field 只随`未受理`：哪一格不成立、为什么，给提交的人改单用。管理台原样示出，不据此分支。
	cause string
	field string
}

// NotAcceptedCause 与 NotAcceptedField 只随`未受理`在场：前者一句中文原因，后者是请求里不成立的那一格（单格之过才有）。
func (result AuditResult) NotAcceptedCause() string { return result.cause }
func (result AuditResult) NotAcceptedField() string { return result.field }

func auditNotAccepted(cause, field string) AuditResult {
	return AuditResult{outcome: AuditNotAccepted, cause: cause, field: field}
}

// RegisteredAuditor 只在 AuditActorNotAuditor 时有意义：审核授权册上登的那位审核人。
func (result AuditResult) RegisteredAuditor() domain.AuditorReference {
	return result.registeredAuditor
}

// EscalationApprover 只在 AuditMustEscalate 时有意义：这一行该由谁批；还没登是 false。
func (result AuditResult) EscalationApprover() (domain.AuditorReference, bool) {
	return result.escalationApprover, result.escalationApprover.String() != ""
}

func (result AuditResult) Outcome() AuditOutcome {
	return result.outcome
}

// UndecidedReason 只在`未决`时非零。
func (result AuditResult) UndecidedReason() AuditUndecidedReason {
	return result.reason
}

func (result AuditResult) Payable() (ports.AuditedPayableRecord, bool) {
	return result.record, result.hasRecord
}

// Decision 交回形成或读回的那份审核决定；通过、争议、拒绝与各自的重放都有它。
func (result AuditResult) Decision() (ports.AuditDecisionRecord, bool) {
	return result.decision, result.hasDecision
}

// MatchedAmounts 只在`行不可审`时有意义：这一行的已匹配金额，与此前已通过的金额。
func (result AuditResult) MatchedAmounts() (matchedMinor, passedMinor int64) {
	return result.matchedMinor, result.passedMinor
}

// ExpectedCostAmounts 只在 AuditExpectedCostExceeded 时有意义：点名的那一版预期成本的金额，与各张账单已经凭它通过的金额。
func (result AuditResult) ExpectedCostAmounts() (expectedMinor, passedMinor int64) {
	return result.expectedMinor, result.expectedPassedMinor
}

func (result AuditResult) ContinuationReference() string {
	return result.continuation
}

// PayableHandoffReference 非空说明应付已提交但它自己的发布意图还没交出去，重放会重发同一份。
func (result AuditResult) PayableHandoffReference() string {
	return result.handoff
}

// Audit 对一份已接收主张的一行给一份审核决定（UC-SA-004 步 5，ADR-0357）：按决定身份与行排队 → 同身份重放/冲突 → 找回接收与
// 那一行的匹配 → 读这一行的全部已有决定，同一段同一结果已有的读回先到者 → 审核授权从已登记实例取（未配置停在未决）→
// DecideBillLineAudit（范围守恒、通过不超已匹配金额、再审只落在争议之内）→ 争议与拒绝就此落册；通过的再取应付账户、
// FormAuditedPayable、越权上限、取应付单据号，决定与应付同笔落库 → 发布应付引用。每次只给一段：批量含通过、争议与拒绝时逐段
// 返回，合法通过的段不被局部失败回滚（AT-SA-099）。
//
// 单据号只在确定要形成应付的那一步取（ADR-0355 决定三）：重放读回原应付连同它的号；争议、拒绝、范围已裁决、行不可审、要升级、
// 未配置都答业务答案而不落应付，那几路不取号。
func (handler *ReceiveSupplierBillHandler) Audit(
	ctx context.Context,
	command AuditBillLineCommand,
) (AuditResult, error) {
	if handler.deps.Numbers == nil || handler.deps.Arrangements == nil || handler.deps.Decisions == nil {
		return AuditResult{}, fmt.Errorf("%w: audit needs document numbers, statement arrangements and the audit decision store", ErrNilDependency)
	}
	if refused, ok := auditShapeRefused(command); ok {
		return refused, nil
	}

	key := ports.AuditDecisionKey{TenantID: command.TenantID, Decision: command.decisionID()}
	digest, unversioned := auditDigests(command)
	// 同一决定身份、同一行的两笔并发审核在这里排队：后到者往下读时先到者已提交，读到它就按身份或按范围答原决定、或答范围已裁决，
	// 不会两笔都取了号、输家再撞约束。
	if err := handler.deps.Decisions.LockLine(ctx, key, command.Claim, command.Line); err != nil {
		return auditUndecided(AuditDecisionStoreUnavailable, key.Decision.String()), nil
	}
	existing, found, err := handler.deps.Decisions.FindByKey(ctx, key)
	if err != nil {
		return auditUndecided(AuditDecisionStoreUnavailable, key.Decision.String()), nil
	}
	if found {
		switch domain.CompareStoredDigest(existing.ContentDigest, digest, unversioned) {
		case domain.DifferentPayload:
			// 同一决定身份指向另一段、另一行或另一种结果：请求冲突，原决定不被覆盖。
			if command.verdict() == domain.AuditPassed {
				return AuditResult{outcome: PayableConflict}, nil
			}
			return AuditResult{outcome: AuditDecisionConflict}, nil
		case domain.UnknownPayloadShape:
			return auditUndecided(AuditDecisionStoreUnavailable, key.Decision.String()), nil
		}
		return handler.existingDecision(ctx, existing)
	}

	reception, found, err := handler.deps.Receptions.FindByKey(ctx, ports.BillReceptionKey{
		TenantID: command.TenantID, Claim: command.Claim, Version: command.Version,
	})
	if err != nil {
		return auditUndecided(AuditBillStoreUnavailable, command.Claim.String()), nil
	}
	if !found {
		// 指名了不存在的接收：提交矛盾，改单重来——审核只从已提交的匹配开始。
		return auditNotAccepted("册上没有这张账单这一版的接收："+command.Claim.String()+" 第 "+command.Version.String()+" 版", ""), nil
	}
	match, found := matchForLine(reception, command.Line)
	if !found {
		return auditNotAccepted("这一版账单的接收里没有这一行："+command.Line.String(), "line"), nil
	}
	span := command.Range
	if command.wholeLine() {
		span, err = domain.NewAmountRange(0, match.ClaimedMinor())
		if err != nil {
			return auditNotAccepted("这一行的主张金额不是正数，旧形的整行通过无从起算", ""), nil
		}
	}

	priorRecords, err := handler.deps.Decisions.ListByLine(ctx, command.TenantID, command.Claim, command.Line)
	if err != nil {
		return auditUndecided(AuditDecisionStoreUnavailable, command.Claim.String()), nil
	}
	prior := make([]domain.BillLineAuditDecision, 0, len(priorRecords))
	for _, record := range priorRecords {
		if sameRequest(record.Decision, command, span) {
			// 同一段同一结果换个身份再提交，交回先到的那份——同一业务变化只形成一次（原先「换个应付身份再审同一行」那一条）。
			return handler.existingDecision(ctx, record)
		}
		prior = append(prior, record.Decision)
	}

	authority, configured, err := handler.deps.Authority.LoadSupplierAuditAuthority(
		ctx, command.TenantID, reception.Claim.Supplier(), reception.Claim.LegalEntity())
	if err != nil {
		return auditUndecided(AuditAuthorityUnavailable, command.Claim.String()), nil
	}
	if !configured {
		return auditUndecided(AuditAuthorityUnconfigured, command.Claim.String()), nil
	}
	if !authority.Auditor().IsOperator() {
		return auditUndecided(AuditAuthorityNotOperator, command.Claim.String()), nil
	}
	// 授权是给人的：通过与拒绝（含再审给的那两种）只由册上那位审核人给，超过越权升级上限的行另由升级审批人给，点下提交的不是他们就
	// 不审。持审核授予只说他能用这一口，不说他能审这家供应商。挂争议不是接受或拒绝，持争议决定授予的人照旧挂得了，决定上记的是
	// 挂的那个人。
	if command.verdict() != domain.AuditDisputed && command.Actor.String() != authority.Auditor().String() {
		approver, registered := authority.EscalationApprover()
		if !registered || command.Actor.String() != approver.String() {
			return AuditResult{outcome: AuditActorNotAuditor, registeredAuditor: authority.Auditor()}, nil
		}
		// 升级审批人只管超过上限的行：上限以内的归审核人，没超过、判不出超没超过都不归他。
		stopped, stop := handler.escalationStop(ctx, command, reception.Claim, match)
		if !stop || (stopped.outcome == AuditUndecided && stopped.reason == AuditEscalationUnconfigured) {
			return AuditResult{outcome: AuditActorNotAuditor, registeredAuditor: authority.Auditor()}, nil
		}
		if stopped.outcome != AuditMustEscalate {
			return stopped, nil
		}
	}

	if command.verdict() == domain.AuditPassed {
		stands, err := handler.adjustmentStands(ctx, command.TenantID, match)
		if err != nil {
			return AuditResult{}, err
		}
		if !stands {
			// 这一行凭的调整成本在接收之后撤下了：它没有成本撑着，和没匹配上的行一样只能争议或拒绝。
			return AuditResult{outcome: LineNotAuditable, passedMinor: domain.TallyLineDecisions(match.ClaimedMinor(), prior).PassedMinor,
				continuation: billContinuation("LINE_NOT_AUDITABLE", command.Claim.String(), command.Line.String())}, nil
		}
	}

	decision, err := domain.DecideBillLineAudit(match, prior, domain.BillLineAuditDecisionSpec{
		Decision: key.Decision, Version: command.Version, Verdict: command.verdict(), Span: span,
		Basis: command.Basis, Resolves: command.Resolves, Auditor: command.Actor, AuditedAt: handler.deps.Clock.Now(),
	})
	switch {
	case errors.Is(err, domain.ErrAuditRangeTaken):
		return AuditResult{outcome: AuditRangeAlreadyDecided,
			continuation: billContinuation("RANGE_ALREADY_DECIDED", command.Claim.String(), command.Line.String())}, nil
	case errors.Is(err, domain.ErrNotAuditable):
		// 通过超出了已匹配金额：差异那一段、没有成本撑着的整行只能争议或拒绝，不在这里被顺手接受（AT-SA-086）。
		return AuditResult{outcome: LineNotAuditable, matchedMinor: match.MatchedMinor(), passedMinor: domain.TallyLineDecisions(match.ClaimedMinor(), prior).PassedMinor,
			continuation: billContinuation("LINE_NOT_AUDITABLE", command.Claim.String(), command.Line.String())}, nil
	case errors.Is(err, domain.ErrAuditRangeOutsideLine):
		return auditNotAccepted("审核范围出了这一行的主张金额，或出了所解争议的那一段", ""), nil
	case errors.Is(err, domain.ErrDisputeNotFound):
		return auditNotAccepted("点名要解的不是这一行上的一份争议", "resolvesDispute"), nil
	case err != nil:
		// 形状不全：领域的门只交回「不成立」，这里说的是门上那几条判据本身，不逐条重判。
		return auditNotAccepted("审核决定不全：争议与拒绝要带依据；再审只能通过或拒绝，要带依据，不能解它自己", ""), nil
	}

	record := ports.AuditDecisionRecord{
		Key: key, ContentDigest: digest, Decision: decision,
		RecordedAt: handler.deps.Clock.Now(), OperationEvidence: command.OperationEvidence,
	}
	if decision.Verdict() != domain.AuditPassed {
		return handler.recordDecision(ctx, record)
	}
	if stopped, stop := handler.expectedCostOverrun(ctx, command, match, decision.Span()); stop {
		return stopped, nil
	}
	return handler.formPayable(ctx, command, reception, match, authority, record)
}

// sameRequest 说一份已有决定是不是正是这次请求要的那一段、那一种结果（domain.BillLineAuditDecision.Repeats）。
func sameRequest(earlier domain.BillLineAuditDecision, command AuditBillLineCommand, span domain.AmountRange) bool {
	return earlier.Repeats(command.verdict(), span, command.Basis, command.Resolves)
}

// recordDecision 落一份争议或拒绝。它们不形成应付、不取号、不交下游（ADR-0357 Consequences）。
func (handler *ReceiveSupplierBillHandler) recordDecision(ctx context.Context, record ports.AuditDecisionRecord) (AuditResult, error) {
	saved, err := handler.deps.Decisions.Save(ctx, record)
	if err != nil {
		return auditUndecided(AuditDecisionStoreUnavailable, record.Key.Decision.String()), nil
	}
	switch saved {
	case ports.AuditDecisionSaved:
		outcome := AuditDisputeRecorded
		if record.Decision.Verdict() == domain.AuditRejected {
			outcome = AuditRejectionRecorded
		}
		return AuditResult{outcome: outcome, decision: record, hasDecision: true}, nil
	case ports.AuditDecisionAlreadyRecorded:
		// 身份与这一行都在 LockLine 上排过队，走到这里说明有人没排队就写了库；按身份读回赢家，读不到就是范围被别处占了。
		winner, found, err := handler.deps.Decisions.FindByKey(ctx, record.Key)
		if err != nil {
			return auditUndecided(AuditDecisionStoreUnavailable, record.Key.Decision.String()), nil
		}
		if !found {
			return AuditResult{outcome: AuditRangeAlreadyDecided}, nil
		}
		return handler.existingDecision(ctx, winner)
	default:
		return AuditResult{}, fmt.Errorf("%w: %d", ErrUnexpectedAuditDecisionSave, saved)
	}
}

// formPayable 给一份通过的决定形成审核应付：应付账户、越权上限、取号，决定与应付同笔落库，再发布应付引用。
func (handler *ReceiveSupplierBillHandler) formPayable(
	ctx context.Context,
	command AuditBillLineCommand,
	reception ports.BillReceptionRecord,
	match domain.BillLineMatch,
	authority domain.SupplierAuditAuthority,
	decisionRecord ports.AuditDecisionRecord,
) (AuditResult, error) {
	account, registered, err := handler.deps.Accounts.LoadSupplierPayableAccount(
		ctx, command.TenantID, reception.Claim.Supplier(), reception.Claim.LegalEntity(), reception.Claim.Currency())
	if err != nil {
		return auditUndecided(PayableAccountUnavailable, command.Claim.String()), nil
	}
	if !registered {
		return auditUndecided(PayableAccountUnconfigured, command.Claim.String()), nil
	}
	payable, err := domain.FormAuditedPayable(match, decisionRecord.Decision, reception.Claim.LegalEntity(), account)
	if err != nil {
		return auditNotAccepted("这一行形成不了应付：通过的那一段与这一行匹配上的预期成本或应付归集账户对不上", ""), nil
	}
	// 上限比这一行的已匹配金额，不比这一段：按段比，拆成几段小的就绕过了上限（ADR-0357 决定三、ADR-0163 决定一）。
	if stopped, stop := handler.escalationStop(ctx, command, reception.Claim, match); stop {
		if stopped.outcome != AuditMustEscalate {
			return stopped, nil
		}
		if approver, registered := authority.EscalationApprover(); !registered || command.Actor.String() != approver.String() {
			stopped.escalationApprover = approver
			return stopped, nil
		}
	}

	payableKey := ports.AuditedPayableKey{TenantID: command.TenantID, Payable: payable.Payable()}
	numbering, stopped, stop, err := handler.numberPayable(ctx, command.TenantID, payableKey.Payable, account)
	if err != nil || stop {
		return stopped, err
	}
	_, numbered := numbering.Number()

	saved, err := handler.deps.Decisions.Save(ctx, decisionRecord)
	if err != nil {
		if numbered {
			return AuditResult{}, fmt.Errorf("%w: save audit decision %s: %w", ErrNumberedIssueInterrupted, payableKey.Payable, err)
		}
		return auditUndecided(AuditDecisionStoreUnavailable, payableKey.Payable.String()), nil
	}
	if saved != ports.AuditDecisionSaved {
		// 有人没在 LockLine 上排队就写了同一身份或同一段。取到了号就交回错误整笔回滚——读回赢家作答会让这个号随事务提交成为
		// 空号；没取到号时照旧读回赢家，不覆盖。
		if numbered {
			return AuditResult{}, fmt.Errorf("%w: audit decision %s was saved by another transaction", ErrNumberedIssueInterrupted, payableKey.Payable)
		}
		return handler.recordDecision(ctx, decisionRecord)
	}
	record := ports.AuditedPayableRecord{
		Key:               payableKey,
		ContentDigest:     decisionRecord.ContentDigest,
		Payable:           payable,
		RecordedAt:        decisionRecord.RecordedAt,
		OperationEvidence: command.OperationEvidence,
		Numbering:         numbering,
	}
	savedPayable, err := handler.deps.Payables.Save(ctx, record)
	if err != nil || savedPayable != ports.AuditedPayableSaved {
		// 决定已在这一笔里写下，应付却落不进：交回错误整笔回滚，不留一份没有应付的通过。
		return AuditResult{}, fmt.Errorf("%w: save payable %s: outcome %d: %v", ErrNumberedIssueInterrupted, payableKey.Payable, savedPayable, err)
	}
	result := AuditResult{outcome: PayableFormed, record: record, hasRecord: true, decision: decisionRecord, hasDecision: true}
	result.handoff = handler.handOffPayable(ctx, record)
	if handler.direct != nil {
		if err := handler.direct.AfterPayable(ctx, command.TenantID, payable.Payable()); err != nil {
			return AuditResult{}, err
		}
	}
	return result, nil
}

// numberPayable 在审核事务里给应付取单据号。日期按应付归入的结算账户对账安排的业务时区，账户没登对账安排就交空，由
// 编号组件退到租户的单据编号时区（domain.AuditedPayableDocumentNumberType）。交回的布尔为真时审核就此作答。
func (handler *ReceiveSupplierBillHandler) numberPayable(
	ctx context.Context,
	tenant domain.TenantID,
	payable domain.PayableID,
	account domain.SettlementAccountID,
) (domain.DocumentNumbering, AuditResult, bool, error) {
	zone := ""
	arrangement, arranged, err := handler.deps.Arrangements.LoadStatementArrangement(ctx, tenant, account)
	if err != nil {
		return domain.DocumentNumbering{}, auditUndecided(AuditArrangementViewUnavailable, payable.String()), true, nil
	}
	if arranged {
		zone = arrangement.TimeZone()
	}
	numbering, refused, err := issueDocumentNumber(ctx, handler.deps.Numbers, ports.DocumentNumberRequest{
		Tenant:         tenant,
		Type:           domain.AuditedPayableDocumentNumberType.Code,
		Account:        account,
		IssuerTimeZone: zone,
		IsUsed: func(ctx context.Context, number string) (bool, error) {
			return handler.deps.Payables.DocumentNumberUsed(ctx, tenant, number)
		},
	})
	if err != nil {
		return domain.DocumentNumbering{}, AuditResult{}, true, fmt.Errorf("settlement accounting: number payable %s: %w", payable, err)
	}
	switch refused {
	case numberRefusedByCollision:
		return domain.DocumentNumbering{}, AuditResult{outcome: PayableNumberingRuleCollision}, true, nil
	case numberRefusedAsTooLong:
		return domain.DocumentNumbering{}, AuditResult{outcome: PayableDocumentNumberTooLong}, true, nil
	}
	return numbering, AuditResult{}, false, nil
}

func matchForLine(record ports.BillReceptionRecord, line domain.BillLineReference) (domain.BillLineMatch, bool) {
	for _, match := range record.Matches {
		if match.Line() == line {
			return match, true
		}
	}
	return domain.BillLineMatch{}, false
}

// escalationStop 答这一行超没超过越权升级上限：超过、上限没登或读不动时布尔为真，审核人到此为止。一分都没匹配上的行没有可通过的
// 金额，不算超过。
func (handler *ReceiveSupplierBillHandler) escalationStop(
	ctx context.Context,
	command AuditBillLineCommand,
	claim domain.SupplierBillClaim,
	match domain.BillLineMatch,
) (AuditResult, bool) {
	subject := command.Claim.String()
	if handler.deps.Escalation == nil {
		return auditUndecided(AuditEscalationViewUnavailable, subject), true
	}
	ceiling, found, err := handler.deps.Escalation.LoadAuditEscalationCeiling(
		ctx, command.TenantID, claim.Supplier(), claim.LegalEntity(), match.Currency())
	if err != nil {
		return auditUndecided(AuditEscalationViewUnavailable, subject), true
	}
	if !found {
		return auditUndecided(AuditEscalationUnconfigured, subject), true
	}
	if match.MatchedMinor() <= 0 {
		return AuditResult{}, false
	}
	judgment, err := ceiling.Judge(match.MatchedMinor())
	if err != nil {
		return auditNotAccepted("要判越权升级的金额不是正数", ""), true
	}
	if judgment == domain.AuditMustEscalate {
		return AuditResult{
			outcome:      AuditMustEscalate,
			continuation: billContinuation("AUDIT_MUST_ESCALATE", subject),
		}, true
	}
	return AuditResult{}, false
}

// auditShapeRefused 判命令自己缺格：租户、主张、版本、行，以及决定标识与应付标识给且只给一个（新形点名决定，旧形只点名应付）。
func auditShapeRefused(command AuditBillLineCommand) (AuditResult, bool) {
	switch {
	case strings.TrimSpace(command.TenantID.String()) == "":
		return auditNotAccepted("请求没带租户", ""), true
	case command.Claim.String() == "":
		return auditNotAccepted("没填账单主张", "claim"), true
	case command.Version.String() == "":
		return auditNotAccepted("没填账单版本", "version"), true
	case command.Line.String() == "":
		return auditNotAccepted("没填账单行", "line"), true
	case command.wholeLine() && command.Decision.String() != "":
		return auditNotAccepted("决定标识与应付标识只能给一个：新形填决定标识，旧形只填应付标识", ""), true
	case !command.wholeLine() && command.Decision.String() == "":
		return auditNotAccepted("没填决定标识", "decision"), true
	}
	return AuditResult{}, false
}

func auditUndecided(reason AuditUndecidedReason, subject string) AuditResult {
	return AuditResult{
		outcome:      AuditUndecided,
		reason:       reason,
		continuation: billContinuation(reason.String(), subject),
	}
}

// existingDecision 按已有决定作答。通过的读回它的应付连同应付号并重发同一份发布意图；争议与拒绝答原决定。
func (handler *ReceiveSupplierBillHandler) existingDecision(
	ctx context.Context,
	record ports.AuditDecisionRecord,
) (AuditResult, error) {
	if record.Decision.Verdict() != domain.AuditPassed {
		return AuditResult{outcome: AuditDecisionExistingResult, decision: record, hasDecision: true}, nil
	}
	payableID, err := domain.NewPayableID(record.Key.Decision.String())
	if err != nil {
		return auditUndecided(PayableStoreUnavailable, record.Key.Decision.String()), nil
	}
	payable, found, err := handler.deps.Payables.FindByKey(ctx, ports.AuditedPayableKey{TenantID: record.Key.TenantID, Payable: payableID})
	if err != nil || !found {
		// 通过的决定在而应付不在，是册上矛盾——两者同笔落库；不当成没形成过，也不补形成。
		return auditUndecided(PayableStoreUnavailable, record.Key.Decision.String()), nil
	}
	if handler.direct != nil {
		if err := handler.direct.AfterPayable(ctx, record.Key.TenantID, payable.Payable.Payable()); err != nil {
			return AuditResult{}, err
		}
	}
	return AuditResult{
		outcome:     PayableExistingResult,
		record:      payable,
		hasRecord:   true,
		decision:    record,
		hasDecision: true,
		handoff:     handler.handOffPayable(ctx, payable),
	}, nil
}

// handOffPayable 发布应付引用（UC-SA-004 步 7）。投递失败不翻结果，只恢复应付自己的同一
// 发布意图，不推定贷项那一半已发布（AT-SA-098）。
func (handler *ReceiveSupplierBillHandler) handOffPayable(
	ctx context.Context,
	record ports.AuditedPayableRecord,
) string {
	if err := handler.deps.Downstream.HandOffSupplierBill(ctx, ports.SupplierBillHandoffIntent{Payable: record}); err == nil {
		return ""
	}
	return billContinuation("AUDITED_PAYABLE_HANDOFF", record.Key.TenantID.String(), record.Key.Payable.String())
}

// auditDigests 是同一决定身份的内容比对锚。旧形照旧按「审核账单行」那一面（主张、版本与行）算，存量旧摘要的无版本那一版也
// 照旧算；新形按「按范围给审核决定」那一面算，没有无版本那一版——那一面在 SAC-1 之后才有，交空串让任何无前缀的旧摘要都比
// 不上它（同一身份换一种形状来答冲突）。
func auditDigests(command AuditBillLineCommand) (string, string) {
	if command.wholeLine() {
		return settlementCanonicalDigest(domain.CanonicalizeAuditBillLinePayload(command.Claim.String(), command.Version.String(), command.Line.String())),
			unversionedAuditDigest(command)
	}
	return settlementCanonicalDigest(domain.CanonicalizeAuditBillLineRangePayload(
		command.Claim.String(), command.Version.String(), command.Line.String(), command.Verdict.String(),
		command.Range.From(), command.Range.To(), command.Basis.String(), command.Resolves.String())), ""
}

// CreditNoteOutcome 是一次供应商费用贷项形成的应用处理结果。
type CreditNoteOutcome uint8

const (
	CreditNoteOutcomeInvalid CreditNoteOutcome = iota
	CreditNoteFormed
	CreditNoteExistingResult
	CreditNoteConflict
	CreditNotAccepted
	CreditUndecided
)

func (outcome CreditNoteOutcome) String() string {
	switch outcome {
	case CreditNoteFormed:
		return "CREDIT_NOTE_FORMED"
	case CreditNoteExistingResult:
		return "EXISTING_CREDIT_NOTE"
	case CreditNoteConflict:
		return "CREDIT_NOTE_CONFLICT"
	case CreditNotAccepted:
		return "SOURCE_NOT_ACCEPTED"
	case CreditUndecided:
		return "CREDIT_UNDECIDED"
	default:
		return ""
	}
}

// CreditUndecidedReason 指名贷项形成停在哪一步等谁。
type CreditUndecidedReason uint8

const (
	CreditUndecidedReasonNone CreditUndecidedReason = iota
	CreditPayableStoreUnavailable
	CreditNoteStoreUnavailable
)

func (reason CreditUndecidedReason) String() string {
	switch reason {
	case CreditPayableStoreUnavailable:
		return "PAYABLE_STORE_UNAVAILABLE"
	case CreditNoteStoreUnavailable:
		return "CREDIT_NOTE_STORE_UNAVAILABLE"
	default:
		return ""
	}
}

// FormSupplierCreditNoteCommand 携带供应商更正/贷项对某份审核应付的贷记主张（UC-SA-004
// 步 6）。主张、结算账户与币种不在命令上——它们从被贷记的原应付取，贷项与原应付因此在
// 结构上不可能指向两本账或两种币。出具时点是供应商的来源事实，随命令带入。
type FormSupplierCreditNoteCommand struct {
	TenantID    domain.TenantID
	Note        domain.CreditNoteID
	Version     domain.CreditNoteVersion
	Payable     domain.PayableID
	AmountMinor int64
	Reason      domain.CreditReasonReference
	IssuedAt    time.Time
}

type CreditNoteResult struct {
	outcome      CreditNoteOutcome
	reason       CreditUndecidedReason
	record       ports.SupplierCreditNoteRecord
	hasRecord    bool
	continuation string
	handoff      string
}

func (result CreditNoteResult) Outcome() CreditNoteOutcome {
	return result.outcome
}

// UndecidedReason 只在`未决`时非零。
func (result CreditNoteResult) UndecidedReason() CreditUndecidedReason {
	return result.reason
}

func (result CreditNoteResult) CreditNote() (ports.SupplierCreditNoteRecord, bool) {
	return result.record, result.hasRecord
}

func (result CreditNoteResult) ContinuationReference() string {
	return result.continuation
}

// CreditNoteHandoffReference 非空说明贷项已提交但它自己的发布意图还没交出去，重放会重发同一份。
func (result CreditNoteResult) CreditNoteHandoffReference() string {
	return result.handoff
}

// Credit 对一份既有审核应付追加供应商费用贷项（UC-SA-004 步 6）：同（身份+版本）重放/冲突
// → 找回原应付（不存在是提交矛盾）→ FormSupplierCreditNote（账户、主张、币种取自原应付）
// → 提交 → 发布贷项引用。原应付一字不动：本编排连应付的写口都不碰（AT-SA-090）。
func (handler *ReceiveSupplierBillHandler) Credit(
	ctx context.Context,
	command FormSupplierCreditNoteCommand,
) (CreditNoteResult, error) {
	if strings.TrimSpace(command.TenantID.String()) == "" ||
		command.Note.String() == "" || command.Version.String() == "" || command.Payable.String() == "" {
		return CreditNoteResult{outcome: CreditNotAccepted}, nil
	}

	key := ports.SupplierCreditNoteKey{TenantID: command.TenantID, Note: command.Note, Version: command.Version}
	digest := creditNoteDigest(command)
	existing, found, err := handler.deps.CreditNotes.FindByKey(ctx, key)
	if err != nil {
		return creditUndecided(CreditNoteStoreUnavailable, command.Note.String()), nil
	}
	if found {
		switch domain.CompareStoredDigest(existing.ContentDigest, digest, unversionedCreditNoteDigest(command)) {
		case domain.DifferentPayload:
			return CreditNoteResult{outcome: CreditNoteConflict}, nil
		case domain.UnknownPayloadShape:
			return creditUndecided(CreditNoteStoreUnavailable, command.Note.String()), nil
		}
		return handler.existingCreditNote(ctx, existing), nil
	}

	payable, found, err := handler.deps.Payables.FindByKey(ctx, ports.AuditedPayableKey{
		TenantID: command.TenantID, Payable: command.Payable,
	})
	if err != nil {
		return creditUndecided(CreditPayableStoreUnavailable, command.Payable.String()), nil
	}
	if !found {
		// 指名了不存在的应付：提交矛盾。贷项只能回指已成立的审核应付，不能先于它。
		return CreditNoteResult{outcome: CreditNotAccepted}, nil
	}

	currency, _ := payable.Payable.Amount()
	note, err := domain.FormSupplierCreditNote(domain.SupplierCreditNoteSpec{
		Note:        command.Note,
		Version:     command.Version,
		Payable:     payable.Payable.Payable(),
		Claim:       payable.Payable.Claim(),
		Account:     payable.Payable.Account(),
		Currency:    currency,
		AmountMinor: command.AmountMinor,
		Reason:      command.Reason,
		IssuedAt:    command.IssuedAt,
	})
	if err != nil {
		return CreditNoteResult{outcome: CreditNotAccepted}, nil
	}

	record := ports.SupplierCreditNoteRecord{
		Key:           key,
		ContentDigest: digest,
		Note:          note,
		RecordedAt:    handler.deps.Clock.Now(),
	}
	saved, err := handler.deps.CreditNotes.Save(ctx, record)
	if err != nil {
		return creditUndecided(CreditNoteStoreUnavailable, command.Note.String()), nil
	}
	switch saved {
	case ports.SupplierCreditNoteSaved:
		result := CreditNoteResult{outcome: CreditNoteFormed, record: record, hasRecord: true}
		result.handoff = handler.handOffCreditNote(ctx, record)
		return result, nil
	case ports.SupplierCreditNoteAlreadyRecorded:
		winner, found, err := handler.deps.CreditNotes.FindByKey(ctx, key)
		if err != nil || !found {
			return creditUndecided(CreditNoteStoreUnavailable, command.Note.String()), nil
		}
		return handler.existingCreditNote(ctx, winner), nil
	default:
		return CreditNoteResult{}, fmt.Errorf("%w: %d", ErrUnexpectedCreditNoteSave, saved)
	}
}

func creditUndecided(reason CreditUndecidedReason, subject string) CreditNoteResult {
	return CreditNoteResult{
		outcome:      CreditUndecided,
		reason:       reason,
		continuation: billContinuation(reason.String(), subject),
	}
}

// existingCreditNote 按已有贷项作答并重发同一份意图。
func (handler *ReceiveSupplierBillHandler) existingCreditNote(
	ctx context.Context,
	record ports.SupplierCreditNoteRecord,
) CreditNoteResult {
	return CreditNoteResult{
		outcome:   CreditNoteExistingResult,
		record:    record,
		hasRecord: true,
		handoff:   handler.handOffCreditNote(ctx, record),
	}
}

// handOffCreditNote 发布贷项引用（UC-SA-004 步 7 的另一半）。只恢复贷项自己的同一发布
// 意图，不把应付那一半的成败推定过来（AT-SA-098）。
func (handler *ReceiveSupplierBillHandler) handOffCreditNote(
	ctx context.Context,
	record ports.SupplierCreditNoteRecord,
) string {
	if err := handler.deps.Downstream.HandOffSupplierBill(ctx, ports.SupplierBillHandoffIntent{CreditNote: record}); err == nil {
		return ""
	}
	return billContinuation("SUPPLIER_CREDIT_NOTE_HANDOFF",
		record.Key.TenantID.String(), record.Key.Note.String(), record.Key.Version.String())
}

// creditNoteDigest 是同一贷项身份与版本的内容比对锚：原应付、金额、原因与出具时点任一不同
// 即是另一份内容。
func creditNoteDigest(command FormSupplierCreditNoteCommand) string {
	return settlementCanonicalDigest(domain.CanonicalizeSupplierCreditNotePayload(command.Payable.String(), command.AmountMinor, command.Reason.String(), command.IssuedAt))
}

// adjustmentStands 答这一行凭的预期成本此刻还撑不撑得住一笔通过。评价形成的成本不在这里重判。凭的是承运商调整成本时
// 锁住那一笔再看：撤下是人随时会做的动作，接收时它还在不等于现在还在；锁让并发的撤下排在这笔审核之后，届时它看得见
// 这里形成的应付。
func (handler *ReceiveSupplierBillHandler) adjustmentStands(ctx context.Context, tenant domain.TenantID, match domain.BillLineMatch) (bool, error) {
	version, named := match.Expected()
	if !named || !strings.HasPrefix(version.String(), domain.SupplierCostAdjustmentVersionPrefix) {
		return true, nil
	}
	if handler.deps.Adjustments == nil {
		return false, nil
	}
	adjustment, found, err := handler.deps.Adjustments.LockSupplierCostAdjustment(ctx, tenant, version)
	if err != nil {
		return false, fmt.Errorf("audit supplier bill: supplier cost adjustment %s: %w", version, err)
	}
	if !found {
		// 版本带着调整成本的前缀而册上没有这一笔：它是评价那一侧的版本，不归这里判。
		return true, nil
	}
	_, withdrawn := adjustment.Withdrawal()
	return !withdrawn, nil
}

// expectedCostOverrun 判这一段通过之后，各张账单凭同一版预期成本形成的审核应付会不会超过那一版的金额。排在范围与已匹配
// 金额都判过之后、应付账户与取号之前：超了就不取号。上限取匹配上记下的预期金额——版本不可改，各张账单对同一版记下的是
// 同一个数。
func (handler *ReceiveSupplierBillHandler) expectedCostOverrun(
	ctx context.Context,
	command AuditBillLineCommand,
	match domain.BillLineMatch,
	span domain.AmountRange,
) (AuditResult, bool) {
	version, named := match.Expected()
	if !named {
		return AuditResult{}, false
	}
	passed, err := handler.deps.Payables.PassedOnExpectedCost(ctx, command.TenantID, version)
	if err != nil {
		return auditUndecided(PayableStoreUnavailable, command.Claim.String()), true
	}
	if passed+span.Length() <= match.ExpectedMinor() {
		return AuditResult{}, false
	}
	return AuditResult{outcome: AuditExpectedCostExceeded, expectedMinor: match.ExpectedMinor(), expectedPassedMinor: passed,
		continuation: billContinuation("EXPECTED_COST_EXCEEDED", command.Claim.String(), command.Line.String())}, true
}
