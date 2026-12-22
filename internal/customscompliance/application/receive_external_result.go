// Package application 编排 customs-compliance 的用例。监管语义判断在领域，这里只做
// 受理、幂等、归属、解释与提交的协调。
package application

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/customscompliance/ports"
)

// ErrUnexpectedResultSave 说明结果库交回了封闭集合以外的写入结果。
var ErrUnexpectedResultSave = errors.New("customs compliance: unexpected external result save outcome")

// ExternalResultOutcome 是一次外部结果提交的应用处理结果。`未受理`与`未决`分格
// （ADR-0029）；`归属不上`与`同层冲突`都是保存性结果——留存不猜、留存双方。
type ExternalResultOutcome uint8

const (
	ExternalResultOutcomeInvalid ExternalResultOutcome = iota
	ResultRecorded
	ResultExistingResult
	ResultSourceConflict
	ResultUnattributable
	ResultLayerConflict
	ResultNotAccepted
	ResultUndecided
)

func (outcome ExternalResultOutcome) String() string {
	switch outcome {
	case ResultRecorded:
		return "RESULT_RECORDED"
	case ResultExistingResult:
		return "EXISTING_RESULT"
	case ResultSourceConflict:
		return "SOURCE_CONFLICT"
	case ResultUnattributable:
		return "UNATTRIBUTABLE"
	case ResultLayerConflict:
		return "LAYER_CONFLICT"
	case ResultNotAccepted:
		return "SOURCE_NOT_ACCEPTED"
	case ResultUndecided:
		return "RESULT_UNDECIDED"
	default:
		return ""
	}
}

// ExternalResultUndecidedReason 指名提交停在哪一步等谁。解释规则未配置是实例半边的
// 一格——不用默认口径猜监管语义。评估时点不可信与辖区解析不出是规则选择侧的两格
// （ADR-0070）：选不出该用哪版规则时停在未决，绝不拿当前指针兜底。
type ExternalResultUndecidedReason uint8

const (
	ExternalResultUndecidedReasonNone ExternalResultUndecidedReason = iota
	ResultStoreUnavailable
	SubmissionIndexUnavailable
	InterpretationRuleUnconfigured
	LayerFactsUnavailable
	EvaluationInstantUntrusted
	CaseChainUnavailable
	JurisdictionUnresolved
	// ReleaseSemanticsUninterpreted：放行层的来源响应没有被拆成放行三件（种类/机构/条件）。
	// 这是 UC-CC-006「外部结果解释未决」在放行层的样子——业务结果目标已关联，层次语义
	// 却无权威解释。真实代码映射（PAR-CUS-01/02）属实例半边，没有它接入侧拆不出种类；
	// 编排不从原始文字猜「放行」是全部还是部分。
	ReleaseSemanticsUninterpreted
	// CorrectedResultNotRecorded：来源指名了所更正的那一份，它却还不在册。可能是乱序——原结果后到——
	// 此刻判断不了这份更正与谁之间成立关系；不当作不带更正指向的结果去判（那等于丢掉来源的更正语义），
	// 也不落一份等原结果补到，来源重投即可续办。
	CorrectedResultNotRecorded
)

func (reason ExternalResultUndecidedReason) String() string {
	switch reason {
	case ResultStoreUnavailable:
		return "RESULT_STORE_UNAVAILABLE"
	case SubmissionIndexUnavailable:
		return "SUBMISSION_INDEX_UNAVAILABLE"
	case InterpretationRuleUnconfigured:
		return "INTERPRETATION_RULE_UNCONFIGURED"
	case LayerFactsUnavailable:
		return "LAYER_FACTS_UNAVAILABLE"
	case EvaluationInstantUntrusted:
		return "EVALUATION_INSTANT_UNTRUSTED"
	case CaseChainUnavailable:
		return "CASE_CHAIN_UNAVAILABLE"
	case JurisdictionUnresolved:
		return "JURISDICTION_UNRESOLVED"
	case ReleaseSemanticsUninterpreted:
		return "RELEASE_SEMANTICS_UNINTERPRETED"
	case CorrectedResultNotRecorded:
		return "CORRECTED_RESULT_NOT_RECORDED"
	default:
		return ""
	}
}

// ReleaseContent 是放行层响应按来源权威语义拆出的放行三件：种类（全部/部分/附条件）、
// 作出放行的监管机构、条件说明（只附条件放行带）。范围不在这里——它就是结果范围
// （Scope），放行结果与分层事实共用同一个明确范围，不另报一份。
//
// 由接入侧拆而不是编排从 RawSemantics 解析：代码到语义的映射是版本化的解释规则内容
// （PAR-CUS-01/02，实例半边），编排今天只拿得到规则引用；与 VerifyDispositionCommand 交入
// 已成型的 RegulatoryDecision 是同一个形状。
type ReleaseContent struct {
	Kind      domain.ReleaseKind
	Authority domain.RegulatoryAuthorityReference
	Condition string
}

// ReceiveExternalResultCommand 携带一条外部监管响应的全部来源。Release 只在放行层给出
// （UC-CC-006 步 5 的放行层，票 mechanism-executor-triage/07 CC-b）：放行层缺它是解释未决，
// 其他层带它是矛盾输入（把放行夹带进低层结果，CONTEXT「任何前一层成功都不能自动生成后一层结果」禁的那种推导），不受理。
type ReceiveExternalResultCommand struct {
	TenantID       domain.TenantID
	SourceID       string
	Layer          domain.ResultLayer
	Role           string
	RawSemantics   string
	ClaimedVersion string
	Attempt        int
	Scope          string
	OccurredAt     time.Time
	ReceivedAt     time.Time
	Release        *ReleaseContent
	// Corrects 是来源明确声明本结果所更正的那一份的来源标识，可缺。缺席即没有更正语义，照同层判法判后续
	// 事件或矛盾；本编排不从业务时间或语义差别猜更正（UC-CC-006「没有更正语义的矛盾结果保持冲突」）。
	Corrects string
	// EnteredBy 是人工录入时的录入人（`OPERATOR/<发行方>#<sub>`），Original 是所凭原件的引用。两格只由操作员口给：
	// 给了录入人就必须给原件——没有原件可查的人工录入等于让人凭记忆造一条监管事实。接口来的两格都空。
	EnteredBy string
	Original  string
	// MayCorrectInterfaceResults 说录入人持有「更正接口送来的海关结果」。只对人工录入有意义；接口来的更正不看它。
	MayCorrectInterfaceResults bool
}

type ReceiveExternalResultResult struct {
	outcome      ExternalResultOutcome
	reason       ExternalResultUndecidedReason
	record       ports.ExternalResultRecord
	hasRecord    bool
	continuation string
	handoff      string
	// cause 与 field 只随`未受理`：哪一格不成立、为什么，给录入的人或通道方改单用。管理台原样示出，不据此分支。
	cause string
	field string
}

func (result ReceiveExternalResultResult) Cause() string { return result.cause }
func (result ReceiveExternalResultResult) Field() string { return result.field }

func resultNotAccepted(cause, field string) ReceiveExternalResultResult {
	return ReceiveExternalResultResult{outcome: ResultNotAccepted, cause: cause, field: field}
}

// interpretationRefusal 说明领域为什么解释不成一层事实。上面已核过的格不再列；这里只分得出领域那一道还会拒的几种。
func interpretationRefusal(command ReceiveExternalResultCommand) ReceiveExternalResultResult {
	switch {
	case command.Attempt <= 0:
		return resultNotAccepted("尝试序号从 1 起。", "attempt")
	case command.Corrects == command.SourceID:
		return resultNotAccepted("一条结果不能更正它自己。", "correctsSourceId")
	case command.ReceivedAt.IsZero():
		return resultNotAccepted("没有接收时刻。", "")
	default:
		return resultNotAccepted("这条结果解释不成一层事实：结果层次不成立。", "layer")
	}
}

// releaseRefusal 说明放行三件为什么立不起来。
func releaseRefusal(release ReleaseContent) ReceiveExternalResultResult {
	switch {
	case release.Kind == domain.ConditionalRelease && release.Condition == "":
		return resultNotAccepted("附条件放行要写明条件。", "release")
	case release.Kind == domain.FullRelease && release.Condition != "":
		return resultNotAccepted("全部放行不带条件。", "release")
	default:
		return resultNotAccepted("放行内容不成立：放行种类与放行机关都要有。", "release")
	}
}

func (result ReceiveExternalResultResult) Outcome() ExternalResultOutcome {
	return result.outcome
}

// UndecidedReason 只在`未决`时非零。
func (result ReceiveExternalResultResult) UndecidedReason() ExternalResultUndecidedReason {
	return result.reason
}

func (result ReceiveExternalResultResult) Record() (ports.ExternalResultRecord, bool) {
	return result.record, result.hasRecord
}

func (result ReceiveExternalResultResult) ContinuationReference() string {
	return result.continuation
}

// ResultHandoffReference 非空说明记录已提交但意图还没交出去，重放会重发同一份。
func (result ReceiveExternalResultResult) ResultHandoffReference() string {
	return result.handoff
}

// ReceiveExternalResultDeps 的 Units 与 Cases 只为辖区回指链服务（范围→单元→案件）：
// 规则选择要的适用辖区在案件本体上，不在外部结果这条链的任何自报字段里。
type ReceiveExternalResultDeps struct {
	Results     ports.ExternalResultStore
	Submissions ports.SubmissionIndex
	Rules       ports.InterpretationRuleView
	Units       ports.DeclarationUnitStore
	Cases       ports.CustomsCaseStore
	Downstream  ports.ExternalResultHandoff
	Clock       ports.Clock
}

type ReceiveExternalResultHandler struct {
	deps ReceiveExternalResultDeps
}

func NewReceiveExternalResultHandler(deps ReceiveExternalResultDeps) *ReceiveExternalResultHandler {
	return &ReceiveExternalResultHandler{deps: deps}
}

// Handle 把一条外部监管响应推进到分层事实：幂等/冲突按内容指纹分界 → 关联原提交
// （找不到→留存不猜）→ 评估时点与适用辖区（取不出→未决）→ 按时点与辖区解析解释
// 规则版本（未配置→未决）→ 领域解释（放行层另落放行事实，拆不出放行三件→未决）→ 更正
// 指向所指那份在册（还没有→未决）→ 同层一致性（同层后续事件照常记下，来源指明的更正形成
// 更正关系，矛盾留存双方并标冲突）→ 原子提交 → 发布意图。
// 意图投递失败不翻结果，重放重发同一份。
func (handler *ReceiveExternalResultHandler) Handle(
	ctx context.Context,
	command ReceiveExternalResultCommand,
) (ReceiveExternalResultResult, error) {
	// 人工录入必带所凭原件；接口来的不带录入人，也就不该带原件这一格。
	switch entered, original := strings.TrimSpace(command.EnteredBy) != "", strings.TrimSpace(command.Original) != ""; {
	case entered && !original:
		return resultNotAccepted("人工录入要带所凭原件的编号或存档引用。", "original"), nil
	case !entered && original:
		return resultNotAccepted("接口送来的结果不带原件这一格。", "original"), nil
	}
	// 全空白的更正指向在这里就拦：它指不到任何一份，若放到归属判断之后，归属不上的那一格会把它当留存收下。
	switch {
	case strings.TrimSpace(command.TenantID.String()) == "":
		return resultNotAccepted("没有租户。", ""), nil
	case strings.TrimSpace(command.SourceID) == "":
		return resultNotAccepted("来源标识没填。", "sourceId"), nil
	case strings.TrimSpace(command.RawSemantics) == "":
		return resultNotAccepted("原始监管语义没填。", "rawSemantics"), nil
	case strings.TrimSpace(command.ClaimedVersion) == "":
		return resultNotAccepted("所属提交版本没填。", "claimedVersion"), nil
	case command.Corrects != "" && strings.TrimSpace(command.Corrects) == "":
		return resultNotAccepted("更正指向是空白的：要更正哪一份就填它的来源标识，不更正就不填。", "correctsSourceId"), nil
	}
	if command.Release != nil && command.Layer != domain.ReleaseResultLayer {
		// 非放行层携带放行三件：把放行夹带进低层结果，正是 CONTEXT「任何前一层成功都不能自动生成后一层结果」禁的那种推导。矛盾输入不进幂等比对——它构造不出任何一层的事实。
		return resultNotAccepted("只有放行层的结果带放行内容。", "release"), nil
	}

	key := ports.ExternalResultKey{TenantID: command.TenantID, SourceID: command.SourceID}
	var releaseContent *domain.ExternalReleaseContent
	if command.Release != nil {
		releaseContent = &domain.ExternalReleaseContent{
			Kind:      command.Release.Kind,
			Authority: command.Release.Authority.String(),
			Condition: command.Release.Condition,
		}
	}
	_, digest, err := domain.CanonicalizeExternalResultPayload(command.Layer, command.RawSemantics, command.ClaimedVersion, command.Attempt, command.Scope, command.OccurredAt, releaseContent, command.Corrects)
	if err != nil {
		return ReceiveExternalResultResult{}, err
	}
	unversioned := ""
	if command.Corrects == "" {
		// 无版本那一版表达不了更正指向，带指向的命令没有无版本摘要可比。
		unversioned = unversionedExternalResultDigest(command)
	}
	existing, found, err := handler.deps.Results.FindByKey(ctx, key)
	if err != nil {
		return resultStoreUndecided(command.SourceID), nil
	}
	if found {
		switch domain.CompareStoredExternalResultDigest(existing.ContentDigest, digest, unversioned) {
		case domain.SamePayload:
			return handler.existingResult(ctx, existing)
		case domain.DifferentPayload:
			// 同一来源响应身份携带不同语义或范围：冲突保留原结果，不按最后到达覆盖。
			return ReceiveExternalResultResult{outcome: ResultSourceConflict}, nil
		default:
			return resultStoreUndecided(command.SourceID), nil
		}
	}

	version, err := domain.NewSubmissionVersionID(command.ClaimedVersion)
	if err != nil {
		return resultNotAccepted("所属提交版本不可用。", "claimedVersion"), nil
	}
	attributed, err := handler.deps.Submissions.FindSubmission(ctx, command.TenantID, version)
	if err != nil {
		return ReceiveExternalResultResult{outcome: ResultUndecided, reason: SubmissionIndexUnavailable,
			continuation: resultContinuation("SUBMISSION_INDEX_UNAVAILABLE", command.SourceID)}, nil
	}
	if !attributed {
		// 归属不上原提交：留存原始响应与其声称的版本，不猜测提交、不补造层次
		// （CONTEXT「不得据此猜测提交、补造缺失层次」）。留存的不是监管事实，不交意图。
		record := ports.ExternalResultRecord{
			Key:            key,
			ContentDigest:  digest,
			Unattributable: true,
			RawSemantics:   command.RawSemantics,
			ClaimedVersion: command.ClaimedVersion,
			RecordedAt:     handler.deps.Clock.Now(),
			EnteredBy:      strings.TrimSpace(command.EnteredBy),
			Original:       strings.TrimSpace(command.Original),
		}
		return handler.commit(ctx, record, ResultUnattributable)
	}

	// 评估时点 = 业务发生或适用时间（ADR-0070 问二甲）。来源未给出（零值）或给出因果
	// 上立不住的值（业务发生晚于接收）即显式未决——绝不改拿消息到达或系统当前时间
	// 顶替，那正是 CONTEXT「不能统一替代规则的法定适用时点」点名禁止的替代，当前指针册子的缺陷不能原样藏进版本化册子。
	if command.OccurredAt.IsZero() ||
		(!command.ReceivedAt.IsZero() && command.OccurredAt.After(command.ReceivedAt)) {
		return ReceiveExternalResultResult{outcome: ResultUndecided, reason: EvaluationInstantUntrusted,
			continuation: resultContinuation("EVALUATION_INSTANT_UNTRUSTED", command.SourceID)}, nil
	}

	// 适用辖区从外部结果回指案件取（ADR-0070 问三甲）：结果范围指名申报单元，单元持有
	// 其案件（ADR-0073），辖区在案件本体上。链上读不回是依赖故障，走不通（范围不指名
	// 在册单元、单元的案件不在册）是解析不出——两格续办动作不同，分开。单辖区租户下
	// 辖区也必须来自这条链，不留「当前唯一辖区」的兜底缝（问三丙的错法）。
	unitID, err := domain.NewDeclarationUnitID(command.Scope)
	if err != nil {
		return resultNotAccepted("结果范围没填：它要指名申报单元。", "scope"), nil
	}
	unit, unitFound, err := handler.deps.Units.FindByID(ctx, command.TenantID, unitID)
	if err != nil {
		return ReceiveExternalResultResult{outcome: ResultUndecided, reason: CaseChainUnavailable,
			continuation: resultContinuation("CASE_CHAIN_UNAVAILABLE", command.SourceID)}, nil
	}
	if !unitFound {
		return ReceiveExternalResultResult{outcome: ResultUndecided, reason: JurisdictionUnresolved,
			continuation: resultContinuation("JURISDICTION_UNRESOLVED", command.SourceID)}, nil
	}
	customsCase, caseFound, err := handler.deps.Cases.FindByID(ctx, command.TenantID, unit.Case())
	if err != nil {
		return ReceiveExternalResultResult{outcome: ResultUndecided, reason: CaseChainUnavailable,
			continuation: resultContinuation("CASE_CHAIN_UNAVAILABLE", command.SourceID)}, nil
	}
	if !caseFound {
		return ReceiveExternalResultResult{outcome: ResultUndecided, reason: JurisdictionUnresolved,
			continuation: resultContinuation("JURISDICTION_UNRESOLVED", command.SourceID)}, nil
	}

	rule, configured, err := handler.deps.Rules.LoadInterpretationRule(
		ctx, command.TenantID, command.Layer, customsCase.Jurisdiction(), command.OccurredAt)
	if err != nil {
		return resultStoreUndecided(command.SourceID), nil
	}
	if !configured {
		// 解释规则是实例半边：该辖区该层在该评估时点无已登记版本即停在未决，不用默认
		// 口径猜监管语义。
		return ReceiveExternalResultResult{outcome: ResultUndecided, reason: InterpretationRuleUnconfigured,
			continuation: resultContinuation("INTERPRETATION_RULE_UNCONFIGURED", command.SourceID)}, nil
	}

	role, err := domain.NewSourceAuthorityRole(command.Role)
	if err != nil {
		return resultNotAccepted("来源角色没填。", "role"), nil
	}
	scope, err := domain.NewDecisionScopeReference(command.Scope)
	if err != nil {
		return resultNotAccepted("结果范围没填。", "scope"), nil
	}
	interpreted, err := domain.InterpretExternalResult(domain.ExternalResultSpec{
		Layer:        command.Layer,
		SourceID:     command.SourceID,
		Role:         role,
		RawSemantics: command.RawSemantics,
		Rule:         rule,
		Version:      version,
		Attempt:      command.Attempt,
		Scope:        scope,
		OccurredAt:   command.OccurredAt,
		ReceivedAt:   command.ReceivedAt,
		Corrects:     command.Corrects,
	})
	if err != nil {
		return interpretationRefusal(command), nil
	}

	// 放行层在分层事实之外还要落成放行事实（UC-CC-006 步 5「各层各范围分别形成」的放行
	// 那一格）。拆不出放行三件是解释未决——不落记录：先记一条「放行」再等人补种类，等于
	// 让一个说不出全部还是部分的放行进了库。
	var release *domain.CustomsReleaseOutcome
	if command.Layer == domain.ReleaseResultLayer {
		if command.Release == nil {
			return ReceiveExternalResultResult{outcome: ResultUndecided, reason: ReleaseSemanticsUninterpreted,
				continuation: resultContinuation("RELEASE_SEMANTICS_UNINTERPRETED", command.SourceID)}, nil
		}
		received, err := domain.ReceiveReleaseOutcome(
			command.Release.Kind, command.Release.Authority, scope, command.Release.Condition, command.ReceivedAt)
		if err != nil {
			return releaseRefusal(*command.Release), nil
		}
		release = &received
	}

	// 所更正那份在不在册先在这里问：同层、同版本那些关系由领域判，这里只分「还没有」与「是一份留存、没有
	// 监管事实可更正」。所指那份一旦在册就不会消失，所以这一读不必与比对读串在同一把锁下。
	if corrected, has := interpreted.Corrects(); has {
		target, found, err := handler.deps.Results.FindByKey(ctx, ports.ExternalResultKey{TenantID: command.TenantID, SourceID: corrected})
		if err != nil {
			return resultStoreUndecided(command.SourceID), nil
		}
		if !found {
			return ReceiveExternalResultResult{outcome: ResultUndecided, reason: CorrectedResultNotRecorded,
				continuation: resultContinuation("CORRECTED_RESULT_NOT_RECORDED", command.SourceID)}, nil
		}
		if target.Unattributable {
			return resultNotAccepted("要更正的那一份没归属上任何提交，只是留存，没有监管事实可更正。", "correctsSourceId"), nil
		}
		if strings.TrimSpace(command.EnteredBy) != "" && !command.MayCorrectInterfaceResults {
			delivered, err := handler.correctsInterfaceResult(ctx, target)
			if err != nil {
				return resultStoreUndecided(command.SourceID), nil
			}
			if delivered {
				return resultNotAccepted("要更正的是海关接口送来的结果，你没有「更正接口送来的海关结果」这项授予。", "correctsSourceId"), nil
			}
		}
	}

	layerFacts, err := handler.deps.Results.LoadForSubmission(ctx, command.TenantID, version)
	if errors.Is(err, ports.ErrLayerFactInconsistent) {
		// 在册的某一行装不回来，重投多少次都是同一行坏：与在册事实配不上层次（同层一致性核对交出
		// ErrInvalidExternalResult）同一格，不答读不动。
		return ReceiveExternalResultResult{}, fmt.Errorf("customs compliance: layer facts of %s: %w", version, err)
	}
	if err != nil {
		return ReceiveExternalResultResult{outcome: ResultUndecided, reason: LayerFactsUnavailable,
			continuation: resultContinuation("LAYER_FACTS_UNAVAILABLE", command.SourceID)}, nil
	}
	record := ports.ExternalResultRecord{
		Key:           key,
		ContentDigest: digest,
		Result:        interpreted,
		Release:       release,
		RecordedAt:    handler.deps.Clock.Now(),
		EnteredBy:     strings.TrimSpace(command.EnteredBy),
		Original:      strings.TrimSpace(command.Original),
	}
	outcome := ResultRecorded
	switch inForce, err := domain.CheckLayerConsistency(layerFacts, domain.LayerFact{Result: interpreted, Release: release}); {
	case errors.Is(err, domain.ErrLayerConflict):
		// 同层冲突：双方事实都留存，不选边、不改当前判断——冲突以标记与结果格显式可见。同层
		// 后续事件与来源指明的更正不走到这里，前者按业务时间、后者按更正关系进入当前判断。
		record.LayerConflict = true
		outcome = ResultLayerConflict
	case errors.Is(err, domain.ErrCorrectionOutsideSubmission):
		// 更正指向跨了提交版本或层次：矛盾输入，构造不出一条同层更正关系。
		return resultNotAccepted("要更正的那一份属于另一版提交。", "correctsSourceId"), nil
	case errors.Is(err, domain.ErrCorrectionAcrossLayers):
		return resultNotAccepted("要更正的那一份在另一层：更正只在同一层里。", "correctsSourceId"), nil
	case err == nil:
		record.CorrectionInForce = inForce
	default:
		// 新到这份由本编排刚解释成形，走到这里是在册事实的放行事实与层次配不上——仓储
		// 不变量已破，不是来源的错，不答未受理；整笔不作答。
		return ReceiveExternalResultResult{}, fmt.Errorf("customs compliance: layer facts of %s: %w", version, err)
	}

	return handler.commit(ctx, record, outcome)
}

// correctsInterfaceResult 说更正 target 会不会改掉接口送来的结果：它自己是接口送来的，或它这条更正链往前指到了一条。只看
// target 自己的话，有授予的人更正过一次之后，谁都能接着更正那一份，照样改掉了接口的结论。更正只指得到已在册的，链不成环。
func (handler *ReceiveExternalResultHandler) correctsInterfaceResult(ctx context.Context, target ports.ExternalResultRecord) (bool, error) {
	for {
		if target.EnteredBy == "" {
			return true, nil
		}
		previous, has := target.Result.Corrects()
		if !has {
			return false, nil
		}
		record, found, err := handler.deps.Results.FindByKey(ctx, ports.ExternalResultKey{TenantID: target.Key.TenantID, SourceID: previous})
		if err != nil || !found {
			return false, errors.Join(err, errCorrectedResultMissing(found, previous))
		}
		target = record
	}
}

func errCorrectedResultMissing(found bool, source string) error {
	if found {
		return nil
	}
	return fmt.Errorf("customs compliance: corrected result %s is not on record", source)
}

func resultStoreUndecided(sourceID string) ReceiveExternalResultResult {
	return ReceiveExternalResultResult{
		outcome:      ResultUndecided,
		reason:       ResultStoreUnavailable,
		continuation: resultContinuation("RESULT_STORE_UNAVAILABLE", sourceID),
	}
}

// commit 提交记录并交发布意图；并发下另一方先提交时读回赢家。
func (handler *ReceiveExternalResultHandler) commit(
	ctx context.Context,
	record ports.ExternalResultRecord,
	outcome ExternalResultOutcome,
) (ReceiveExternalResultResult, error) {
	saved, err := handler.deps.Results.Save(ctx, record)
	if err != nil {
		return resultStoreUndecided(record.Key.SourceID), nil
	}
	switch saved {
	case ports.ExternalResultSaved:
		result := ReceiveExternalResultResult{outcome: outcome, record: record, hasRecord: true}
		handoff, err := handler.handOff(ctx, record)
		if err != nil {
			return ReceiveExternalResultResult{}, err
		}
		result.handoff = handoff
		return result, nil
	case ports.ExternalResultAlreadyRecorded:
		winner, found, err := handler.deps.Results.FindByKey(ctx, record.Key)
		if err != nil || !found {
			return resultStoreUndecided(record.Key.SourceID), nil
		}
		return handler.existingResult(ctx, winner)
	default:
		return ReceiveExternalResultResult{}, fmt.Errorf("%w: %d", ErrUnexpectedResultSave, saved)
	}
}

// existingResult 按已有记录作答并重发同一份意图。
func (handler *ReceiveExternalResultHandler) existingResult(
	ctx context.Context,
	record ports.ExternalResultRecord,
) (ReceiveExternalResultResult, error) {
	handoff, err := handler.handOff(ctx, record)
	if err != nil {
		return ReceiveExternalResultResult{}, err
	}
	return ReceiveExternalResultResult{
		outcome:   ResultExistingResult,
		record:    record,
		hasRecord: true,
		handoff:   handoff,
	}, nil
}

// ErrExternalResultHandoffRejected 是外部结果接收路上的硬失败：记录已落、交发布意图时信封被框架的**确定性**校验
// 拒收（ports.ErrHandoffEnvelopeRejected）。重投同一份永远同一个结果，折成续办引用只会让通道方按 handoffReference
// 重试到死，所以响亮报错、不给结果——装配处的事务壳随之回滚，结果行与信封同生同灭；端点把它映成 4xx 出队交给人
// （票 sa-cc/34 裁决 4）。这条路是 HTTP 单次调用，没有派发器与重投预算，不进任何未决哨兵名单。
var ErrExternalResultHandoffRejected = errors.New(
	"customs compliance: external result handoff envelope rejected by envelope validation")

// handOff 交发布意图。归属不上的留存记录没有可供判断消费的监管事实，不交。投递失败分两格（票 sa-cc/34 裁决 4）：
// 依赖不可用不翻结果、留续办引用重放时重发同一份；信封被确定性拒收则返错，由调用方整笔不作答。
func (handler *ReceiveExternalResultHandler) handOff(
	ctx context.Context,
	record ports.ExternalResultRecord,
) (string, error) {
	if record.Unattributable {
		return "", nil
	}
	err := handler.deps.Downstream.HandOffExternalResult(ctx, ports.ExternalResultHandoffIntent{Record: record})
	if err == nil {
		return "", nil
	}
	if errors.Is(err, ports.ErrHandoffEnvelopeRejected) {
		return "", fmt.Errorf("%w: %w", ErrExternalResultHandoffRejected, err)
	}
	return resultContinuation("EXTERNAL_RESULT_HANDOFF", record.Key.TenantID.String(), record.Key.SourceID), nil
}

func resultContinuation(parts ...string) string {
	digest := sha256.Sum256([]byte(strings.Join(parts, "\x00")))
	return "CONT-" + hex.EncodeToString(digest[:8])
}
