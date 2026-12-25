// Package ports 声明 customs-compliance 应用层与外界的边界。这些只是接口：适配器仍
// 阻断在 Bento 持久化闸门之后（ADR-0017），今天唯一的实现是测试替身。
package ports

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"sort"
	"strconv"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
)

type Clock interface {
	Now() time.Time
}

// ExternalResultKey 是外部监管结果接收的幂等键：同一来源响应身份重复到达返回原结果；
// 同一身份不同内容形成冲突。
type ExternalResultKey struct {
	TenantID domain.TenantID
	SourceID string
}

// ExternalResultRecord 是一次外部结果接收越过提交边界留下的东西。归属不上原提交的
// 响应以 Unattributable 留存原始语义与其声称的版本——留存不猜（CONTEXT「不得据此猜测提交、补造缺失层次」：
// 不得据此猜测提交、补造缺失层次或按最后到达直接改变当前判断）；同层冲突以
// LayerConflict 标记，双方事实都在库里，不选边。
type ExternalResultRecord struct {
	Key            ExternalResultKey
	ContentDigest  string
	Result         domain.ExternalResult
	Unattributable bool
	RawSemantics   string
	ClaimedVersion string
	LayerConflict  bool
	RecordedAt     time.Time
	// EnteredBy 与 Original 只在人工录入的记录上非空：谁照着哪一份原件（回执、通知书的编号或存档引用）录的。接口来的
	// 记录两格都空。它们只进审计、不进内容指纹：同一份海关结果由接口来还是由人录，监管语义相同，证据分量不同，读的人
	// 要分得开。
	EnteredBy string
	Original  string
	// Release 只在放行层的可归属记录上非空：UC-CC-006 步 5 要求放行层在分层事实之外落成
	// 范围与条件明确的放行事实（票 mechanism-executor-triage/07 CC-b）。它与 Result 同一
	// 记录、同一事务——放行结果不是从分层事实推导出来的第二份东西，是同一次接收按来源
	// 权威语义拆出的另一面；分开存只是因为它的形状（种类/机构/条件）不是每一层都有。
	Release *domain.CustomsReleaseOutcome
	// CorrectionInForce 说这份带着来源的更正指向（Result.Corrects）到达时，更正关系在同一范围上生效了：
	// 所更正那份自更正的业务发生时间起不再算数（按时点取，见 domain.ReleaseReading），原记录留作历史。它是接收那一刻的判断，与 LayerConflict 一样只建立不改写；
	// 判法见 domain.CheckLayerConsistency。
	CorrectionInForce bool
}

type ExternalResultSaveOutcome uint8

const (
	ExternalResultSaveOutcomeInvalid ExternalResultSaveOutcome = iota
	ExternalResultSaved
	ExternalResultAlreadyRecorded
)

// ExternalResultStore 按幂等键找回并保存接收记录（写入代数同 ADR-0031），并按提交
// 版本读回同一提交已保存的各层事实供同层一致性比对。读回的放行层事实带着同一次接收
// 拆出的放行事实：放行层的先后按放行种类判，少了它就分不出推进与回退。各份事实连同它的
// 更正指向与更正是否生效一起读回：被生效更正取代的那份只对业务发生时间不早于那份更正的新到结果
// 退出比对，只许更正链尾也靠它判。
//
// LoadForSubmission 必须在随后落册的那笔事务里调，并从这一刻起到事务结束把同一（租户，
// 提交版本）上的另一次比对读挡在外面。读已提交下两份同层结果并发到达时，各自读不到对方
// 尚未提交的那一行，不串行就会双双判「不矛盾」（ADR-0226 决定二）。某一行重建不起来
// 时交出 ErrLayerFactInconsistent。
type ExternalResultStore interface {
	FindByKey(ctx context.Context, key ExternalResultKey) (ExternalResultRecord, bool, error)
	Save(ctx context.Context, record ExternalResultRecord) (ExternalResultSaveOutcome, error)
	LoadForSubmission(
		ctx context.Context,
		tenant domain.TenantID,
		version domain.SubmissionVersionID,
	) ([]domain.LayerFact, error)
}

// ErrConfigurationParentNotRegistered 说一条登记所挂的那一行还没登：关闭义务项挂关闭核对清单，门禁认定与税费、毛重
// 两条规则挂门禁目录。写口先查再写、查不到就交回它而不去撞外键——撞了外键，同一笔事务就中止了，编排答完也提交不了。
var ErrConfigurationParentNotRegistered = errors.New("customs compliance: the registration it hangs on is not registered")

// ErrLayerFactInconsistent 说同层一致性读面读回的某一行装不回领域对象（分层事实或放行事实的列坏了）：仓储
// 不变量已破，重投多少次都是同一行坏。编排认出它就整笔报错，不答读不动——与在册事实的放行事实配不上层次同一格。
var ErrLayerFactInconsistent = errors.New("customs compliance: a booked layer fact cannot be rebuilt")

// SubmissionIndex 按版本找回原提交是否存在。found=false 表示响应声称的提交在本系统
// 没有对应版本——归属不上，留存不猜。
type SubmissionIndex interface {
	FindSubmission(
		ctx context.Context,
		tenant domain.TenantID,
		version domain.SubmissionVersionID,
	) (bool, error)
}

// InterpretationRuleView 按（租户，结果层，适用辖区）在评估时点上解析该层外部响应
// 适用的解释规则版本（选择侧，ADR-0070 决定一/二）。登记册按法定生效区间半开解析：
// evaluatedAt 取业务发生或适用时间，绝不取消息到达或系统当前时间（CONTEXT「不能统一替代规则的法定适用时点」）。
// found=false 表示该辖区该层在该时点没有已登记的规则版本——实例半边未提供时解释停在
// 未决，不用默认口径猜测监管语义，也不拿当前指针兜底。
type InterpretationRuleView interface {
	LoadInterpretationRule(
		ctx context.Context,
		tenant domain.TenantID,
		layer domain.ResultLayer,
		jurisdiction domain.RegulatoryJurisdictionReference,
		evaluatedAt time.Time,
	) (domain.InterpretationRuleReference, bool, error)
}

// ExecutionFactView 按监管决定的范围读回执行方已形成的物理执行事实（NO/TF 拥有，
// 这里只读引用参与核对）。空清单是如实答案——决定推导不出执行，没有事实就是证据
// 不足；依赖调不通作为错误返回。
type ExecutionFactView interface {
	LoadExecutionFacts(
		ctx context.Context,
		tenant domain.TenantID,
		decision domain.RegulatoryDecisionID,
	) ([]domain.ExecutionFact, error)
}

// VerificationKey 是处置执行核对的幂等键：同一决定加同一事实集指纹只出一版核对——
// 事实集变化（新执行事实到达）自然换指纹换版。
type VerificationKey struct {
	TenantID domain.TenantID
	Decision domain.RegulatoryDecisionID
	Digest   string
}

type VerificationSaveOutcome uint8

const (
	VerificationSaveOutcomeInvalid VerificationSaveOutcome = iota
	VerificationSaved
	VerificationAlreadyRecorded
)

// DispositionVerificationStore 按幂等键找回并保存核对判断（写入代数同 ADR-0031）。
type DispositionVerificationStore interface {
	FindByKey(ctx context.Context, key VerificationKey) (domain.DispositionVerification, bool, error)
	Save(
		ctx context.Context,
		key VerificationKey,
		verification domain.DispositionVerification,
	) (VerificationSaveOutcome, error)
}

// VerificationHandoffIntent 把核对结论交给适用下游（案件关闭核对与 VE 的处置协调
// 消费它）。意图由核对键认领，重放重发同一份（ADR-0043）。
type VerificationHandoffIntent struct {
	Key          VerificationKey
	Verification domain.DispositionVerification
}

// VerificationHandoff 把核对结论写入 Outbox（`OutboxVerificationHandoff`）。信封 ID
// 由核对幂等键认领，入队由 outboxintent.EnqueueOnce 承担；重放重发同一份（ADR-0043）。
type VerificationHandoff interface {
	HandOffVerification(ctx context.Context, intent VerificationHandoffIntent) error
}

// ObligationInventoryView 按案件与业务截点盘出全部适用义务的关闭依据项。义务目录
// 与逐项状态来自监管程序与案内事实（实例半边）；configured=false 即该程序的义务
// 目录还没登记——未决，不是「没有义务所以可关」。
type ObligationInventoryView interface {
	LoadObligationItems(
		ctx context.Context,
		tenant domain.TenantID,
		caseRef domain.CustomsCaseID,
		cutoffAt time.Time,
	) ([]domain.ClosureObligationItem, bool, error)
}

type CaseClosureSaveOutcome uint8

const (
	CaseClosureSaveOutcomeInvalid CaseClosureSaveOutcome = iota
	CaseClosureSaved
	CaseClosureAlreadyRecorded
)

// CaseClosureStore 按案件引用找回并保存关闭记录——单个案件不存在部分关闭，一案
// 至多一份关闭记录（重开追加在记录内）。
type CaseClosureStore interface {
	FindByCase(
		ctx context.Context,
		tenant domain.TenantID,
		caseRef domain.CustomsCaseID,
	) (*domain.CustomsCaseClosure, bool, error)
	Save(
		ctx context.Context,
		tenant domain.TenantID,
		closure *domain.CustomsCaseClosure,
	) (CaseClosureSaveOutcome, error)
}

// CaseClosureHandoffIntent 把关闭决定交给适用下游（VE 的案件视图与治理审计消费它）。
type CaseClosureHandoffIntent struct {
	TenantID domain.TenantID
	Closure  *domain.CustomsCaseClosure
}

// CaseClosureHandoff 把关闭决定写入 Outbox（`OutboxCaseClosureHandoff`）。信封 ID
// 由租户加案件引用认领（案件引用跨租户不唯一），入队由 outboxintent.EnqueueOnce
// 承担；重放重发同一份（ADR-0043）。
type CaseClosureHandoff interface {
	HandOffClosure(ctx context.Context, intent CaseClosureHandoffIntent) error
}

type RestrictionSaveOutcome uint8

const (
	RestrictionSaveOutcomeInvalid RestrictionSaveOutcome = iota
	RestrictionSaved
	RestrictionAlreadyRecorded
)

type RestrictionUpdateOutcome uint8

const (
	RestrictionUpdateOutcomeInvalid RestrictionUpdateOutcome = iota
	RestrictionReleaseRecorded
	// RestrictionAlreadySettled：这份限制在册上已经解除了——另一笔解除先落了，或它已不在。解除只落一次，后到的不盖掉
	// 先落的解除依据。
	RestrictionAlreadySettled
)

// AcceptedRegulatoryResults 按来源标识读一条已接收的外部监管结果，供监管限制的建立与解除核依据。外部结果册天然满足它；
// 单立一口是让限制编排的替身不必背整只结果册。
type AcceptedRegulatoryResults interface {
	FindByKey(ctx context.Context, key ExternalResultKey) (ExternalResultRecord, bool, error)
	// Contest 答这条结果此刻还站不站得住。更正关系记在更正它的那一份上、同层冲突的标记只落在后到的一份上，单读这一条
	// 看不出来，所以另问一次。
	Contest(ctx context.Context, key ExternalResultKey) (ResultContest, error)
}

// ResultContest 是一条外部结果此刻的受质疑情形。
type ResultContest struct {
	// Superseded：来源已另交一份生效的更正指向它——这是一条被来源收回的陈述。
	Superseded bool
	// InConflict：同一提交版本、同一层、同一范围上另有一份带同层冲突标记的结果——双方都在册、本上下文不选边。
	InConflict bool
}

// RestrictionStore 保存监管限制并按范围盘出参与准入判断的限制。Save 的写入代数只
// 管建立（同 ID 重复建立交回 AlreadyRecorded）；解除是同一限制的状态推进，走 Update
// ——限制身份不变，谁先解除成功谁算，重复解除由领域的不再有效拦。
type RestrictionStore interface {
	FindByID(ctx context.Context, tenant domain.TenantID, id domain.RestrictionID) (domain.RegulatoryRestriction, bool, error)
	ListByScope(ctx context.Context, tenant domain.TenantID, scope domain.DecisionScopeReference) ([]domain.RegulatoryRestriction, error)
	Save(ctx context.Context, tenant domain.TenantID, restriction domain.RegulatoryRestriction) (RestrictionSaveOutcome, error)
	Update(ctx context.Context, tenant domain.TenantID, restriction domain.RegulatoryRestriction) (RestrictionUpdateOutcome, error)
}

// RestrictionHandoffIntent 把限制的建立与解除交给适用下游（TF/NO 的门禁执行方消费
// ——它们只执行不豁免）。意图由限制标识认领，重放重发同一份（ADR-0043）。
type RestrictionHandoffIntent struct {
	TenantID    domain.TenantID
	Restriction domain.RegulatoryRestriction
}

// RestrictionHandoff 把限制写入 Outbox（`OutboxRestrictionHandoff`）。信封 ID 由限制
// 标识认领，入队由 outboxintent.EnqueueOnce 承担；重放重发同一份（ADR-0043）。
type RestrictionHandoff interface {
	HandOffRestriction(ctx context.Context, intent RestrictionHandoffIntent) error
}

// GateConditions 是一格门禁目录读出来的：逐项认定，以及目录是否明说这一步不受门禁。受门禁而没有认定，是
// 「只等放行」；不受门禁是另一格，不从空清单推。
type GateConditions struct {
	Findings   []domain.PreconditionFinding
	NotGuarded bool
}

// GateConditionView 按（范围+动作+边界）盘出参与门禁核对的前置条件逐项判断。批次登了自己的目录，目录与两条规则
// 就整份读批次那一格；没登才取本程序全部批次那一格（domain.ProcedureWideScope）。
// configured=false 即作答的那一格没登目录——未决，与目录明说不受门禁分开。
type GateConditionView interface {
	LoadPreconditionFindings(
		ctx context.Context,
		tenant domain.TenantID,
		scope domain.DecisionScopeReference,
		action domain.GuardedAction,
		boundary domain.CustomsProcedureReference,
	) (GateConditions, bool, error)
}

// GateVerificationKey 是门禁核对的幂等键：判断身份三维（范围+动作+边界）加逐项判断
// 指纹——条件状态变化自然换指纹换版，同一状态重复核对不出第二版。
type GateVerificationKey struct {
	TenantID domain.TenantID
	Scope    domain.DecisionScopeReference
	Action   domain.GuardedAction
	Boundary domain.CustomsProcedureReference
	Digest   string
}

// FindingsDigest 是逐项判断的稳定指纹：按前置条件引用排序后连状态拼接。
func FindingsDigest(findings []domain.PreconditionFinding) string {
	digest := sha256.Sum256([]byte(strings.Join(findingDigestLines(findings), "\x00")))
	return hex.EncodeToString(digest[:])
}

// findingDigestLines 是逐项判断在指纹里的行：「引用=状态」按引用排序。状态仍以枚举整数入行——这是本册
// 既有指纹的形，改词形会让已入库的门禁版本全部换指纹；要改与 CredentialGateDigest 同步另起一票。
func findingDigestLines(findings []domain.PreconditionFinding) []string {
	lines := make([]string, 0, len(findings))
	for _, finding := range findings {
		lines = append(lines, finding.Precondition.String()+"="+strconv.Itoa(int(finding.State)))
	}
	sort.Strings(lines)
	return lines
}

type GateVerificationSaveOutcome uint8

const (
	GateVerificationSaveOutcomeInvalid GateVerificationSaveOutcome = iota
	GateVerificationSaved
	GateVerificationAlreadyRecorded
)

// GateVerificationStore 按幂等键找回并保存门禁核对（写入代数同 ADR-0031）。
type GateVerificationStore interface {
	FindByKey(ctx context.Context, key GateVerificationKey) (domain.ReleaseGateVerification, bool, error)
	Save(
		ctx context.Context,
		key GateVerificationKey,
		gate domain.ReleaseGateVerification,
	) (GateVerificationSaveOutcome, error)
}

// GateVerificationHandoffIntent 把门禁核对交给适用下游（TF/NO 的动作执行方消费——
// 门禁满足不生成放行，放行结果仍由外部事实接收）。意图由门禁幂等键认领，重放重发
// 同一份（ADR-0043）。
type GateVerificationHandoffIntent struct {
	Key  GateVerificationKey
	Gate domain.ReleaseGateVerification
}

// GateVerificationHandoff 把门禁核对写入 Outbox（`OutboxGateVerificationHandoff`）。
// 信封 ID 由门禁幂等键认领，入队由 outboxintent.EnqueueOnce 承担；重放重发同一份
// （ADR-0043）。
type GateVerificationHandoff interface {
	HandOffGate(ctx context.Context, intent GateVerificationHandoffIntent) error
}

// ReleaseOnlyGateDigest 是「目录受门禁、没有放行之外的前置条件」那一版门禁的指纹。空清单的认定指纹已有
// 主——目录明说不受门禁那一版；两版结论相反，共用一个指纹会让后一版读回前一版。
func ReleaseOnlyGateDigest() string {
	digest := sha256.Sum256([]byte("release-only"))
	return hex.EncodeToString(digest[:])
}

// GateVersionDigest 是门禁核对内容的稳定指纹：逐项判断（FindingsDigest 的行）加「税费付款」那一道的
// 读数——三态原值与核对版本引用各成一行（票 sa-cc/06）——再加「毛重差异」那一道的读数。读数进指纹的理由：
// 复测换了实测、或提交版本换了，门禁记录带的引用就该指向新的一次比较——那是另一版门禁判断，不是重放。
// 两道都没挂时与 FindingsDigest 逐字节相同；只挂税费付款时与加毛重读数之前的指纹逐字节相同，旧行照旧能撞上。
func GateVersionDigest(
	findings []domain.PreconditionFinding,
	duty domain.DutyPaymentGateReading,
	dutyApplied bool,
	weight domain.WeightDiscrepancyGateReading,
	weightApplied bool,
) string {
	if !dutyApplied && !weightApplied {
		return FindingsDigest(findings)
	}
	lines := findingDigestLines(findings)
	if dutyApplied {
		lines = append(lines, "duty-payment="+duty.Coverage.String()+"/"+duty.Delta.String()+"/"+duty.Validity.String()+
			"@"+duty.Verification.Duty.String()+"/"+duty.Verification.Funds.String()+"/"+duty.Verification.Version)
	}
	if weightApplied {
		lines = append(lines, weightDiscrepancyDigestLines(weight)...)
	}
	digest := sha256.Sum256([]byte(strings.Join(lines, "\x00")))
	return hex.EncodeToString(digest[:])
}

// weightDiscrepancyDigestLines 把毛重差异读数编成指纹行。成员按读数上的顺序入行——Judge 已按包裹引用排定。
// 字段之间用单元分隔符，免得包裹引用或来源身份里的斜线把两格拼成同一行。
func weightDiscrepancyDigestLines(reading domain.WeightDiscrepancyGateReading) []string {
	const field = "\x1f"
	lines := []string{"weight-discrepancy=" + strings.Join([]string{
		reading.State.String(),
		reading.SubmissionVersion.String(),
		reading.MaxDelta,
		reading.Unit,
	}, field)}
	for _, member := range reading.Members {
		within := "false"
		if member.WithinTolerance {
			within = "true"
		}
		lines = append(lines, "weight-member="+strings.Join([]string{
			member.Parcel.String(),
			member.DeclaredWeight,
			member.DeclaredUnit,
			member.DeclaredSource,
			member.MeasuredWeight,
			member.MeasuredUnit,
			member.MeasurementSource,
			within,
		}, field))
	}
	return lines
}

// DutyPaymentGateRuleView 按门禁三维键取回「税费付款」那一道的登记规则（ADR-0137 决定三）。found=false
// 即目录里没有这一道的规则行——门禁编排答「规则未配置」诚实停点，不取任何默认折法；它与目录未登记
// （LoadPreconditionFindings 的 configured=false）是两个停点：目录在而规则缺，等的是登记方给这一道
// 登规则，不是登目录。
type DutyPaymentGateRuleView interface {
	LoadDutyPaymentGateRule(
		ctx context.Context,
		tenant domain.TenantID,
		scope domain.DecisionScopeReference,
		action domain.GuardedAction,
		boundary domain.CustomsProcedureReference,
	) (domain.DutyPaymentGateRule, bool, error)
}

// WeightDiscrepancyGateRuleView 按门禁三维键取回「毛重差异」那一道的登记规则。found=false 即目录里没有
// 这一道的规则行——门禁编排答「规则未配置」，不取零容差、也不把这一道当成已经满足。
type WeightDiscrepancyGateRuleView interface {
	LoadWeightDiscrepancyGateRule(
		ctx context.Context,
		tenant domain.TenantID,
		scope domain.DecisionScopeReference,
		action domain.GuardedAction,
		boundary domain.CustomsProcedureReference,
	) (domain.WeightDiscrepancyGateRule, bool, error)
}

// FollowUpTargetKey 是后续申报动作目标的幂等键：同一触发依据对同一提交版本的同类
// 动作只立一个目标——触发依据换了（新监管要求）或版本换了自然换键。
type FollowUpTargetKey struct {
	TenantID domain.TenantID
	Trigger  domain.FollowUpTriggerReference
	Version  domain.SubmissionVersionID
	Kind     domain.FollowUpActionKind
}

type FollowUpSaveOutcome uint8

const (
	FollowUpSaveOutcomeInvalid FollowUpSaveOutcome = iota
	FollowUpSaved
	FollowUpAlreadyRecorded
)

// FollowUpStore 保存后续动作目标与替代关系。替代关系按目标键定位——一个重报目标
// 至多一份替代关系；生效是同一关系的状态推进，走 UpdateRelation。
type FollowUpStore interface {
	FindTarget(ctx context.Context, key FollowUpTargetKey) (domain.FollowUpTarget, bool, error)
	SaveTarget(ctx context.Context, key FollowUpTargetKey, target domain.FollowUpTarget) (FollowUpSaveOutcome, error)
	FindRelation(ctx context.Context, key FollowUpTargetKey) (domain.ReplacementRelation, bool, error)
	SaveRelation(ctx context.Context, key FollowUpTargetKey, relation domain.ReplacementRelation) (FollowUpSaveOutcome, error)
	UpdateRelation(ctx context.Context, key FollowUpTargetKey, relation domain.ReplacementRelation) error
}

// FollowUpHandoffIntent 把目标形成与替代生效交给适用下游（申报执行方消费目标，VE
// 与案件视图消费生效）。意图由后续动作目标键认领，重放重发同一份（ADR-0043）。
type FollowUpHandoffIntent struct {
	Key      FollowUpTargetKey
	Target   domain.FollowUpTarget
	Relation *domain.ReplacementRelation
}

// FollowUpHandoff 把后续动作目标写入 Outbox（`OutboxFollowUpHandoff`）。信封 ID 由
// 后续动作目标键认领，入队由 outboxintent.EnqueueOnce 承担；重放重发同一份
// （ADR-0043）。
type FollowUpHandoff interface {
	HandOffFollowUp(ctx context.Context, intent FollowUpHandoffIntent) error
}

// ManifestCandidateView 按监管程序、方向与范围盘出可供关联的申报单元候选。空清单
// 是「没有能匹配的」如实答案（引用保持待关联），读不回是依赖故障。
type ManifestCandidateView interface {
	LoadAssociationCandidates(
		ctx context.Context,
		tenant domain.TenantID,
		procedure domain.CustomsProcedureReference,
		direction domain.ManifestDirection,
	) ([]domain.AssociationCandidate, error)
}

type ManifestSaveOutcome uint8

const (
	ManifestSaveOutcomeInvalid ManifestSaveOutcome = iota
	ManifestSaved
	ManifestAlreadyRecorded
)

type ManifestUpdateOutcome uint8

const (
	ManifestUpdateOutcomeInvalid ManifestUpdateOutcome = iota
	ManifestAdvanced
	// ManifestVersionMoved：在册引用已不是这次推进所基于的那一版——另一笔推进先落了。
	ManifestVersionMoved
)

// ManifestStore 按（承运商责任，外部舱单身份）保存受控引用——一家承运商的一份舱单一条当前引用。外部舱单身份是承运商
// 自己编号空间里的号，两家承运商用到同一个号互不相干：键里不带承运商，一家就能占住另一家的号，首登口也成了探测别家
// 舱单在不在册的口。来源版本推进走 Update（原引用与历史关联由领域在新引用内保留），且只在在册版本仍是新引用指回的
// 前版时才落：并发的两笔推进后到的那一笔答版本已移动，不静默盖掉先到的。
// ManualManifestEntry 是一条人工录入留痕：哪一版外部舱单引用是谁照着哪份原件录的。
type ManualManifestEntry struct {
	Tenant    domain.TenantID
	Carrier   domain.CarrierResponsibilityReference
	Manifest  domain.ExternalManifestID
	Version   domain.ManifestSourceVersion
	Procedure domain.CustomsProcedureReference
	Direction domain.ManifestDirection
	Scope     domain.DecisionScopeReference
	EnteredBy string
	Original  string
	EnteredAt time.Time
}

// ManualManifestLedger 记人工录入的外部舱单引用留痕，与引用同一事务落。承运商系统送来的版本没有这一条。
type ManualManifestLedger interface {
	RecordManualManifestEntry(ctx context.Context, entry ManualManifestEntry) error
}

type ManifestStore interface {
	FindByManifest(
		ctx context.Context,
		tenant domain.TenantID,
		carrier domain.CarrierResponsibilityReference,
		manifest domain.ExternalManifestID,
	) (domain.ExternalManifestReference, bool, error)
	Save(
		ctx context.Context,
		tenant domain.TenantID,
		reference domain.ExternalManifestReference,
	) (ManifestSaveOutcome, error)
	Update(
		ctx context.Context,
		tenant domain.TenantID,
		reference domain.ExternalManifestReference,
	) (ManifestUpdateOutcome, error)
	// ConfirmDeclaredByCarrier 记下承运商系统完整声明过在册的这一份：它送来的与在册相同。已记过的不动。
	ConfirmDeclaredByCarrier(ctx context.Context, tenant domain.TenantID, reference domain.ExternalManifestReference) error
	// SupersedeManual 用承运商系统完整声明的 declared 换掉在册的 entered，并在最近那条人工留痕上记下取代时刻。只在在册的仍是
	// entered 时换，且下面三件至少成立两件：在册这一版是人录的、两边版本号相同、承运商系统从没完整声明过这份舱单。
	// 声明过之后人推进了版本，来的旧版是重发；没声明过而承运商推进了版本，来的旧版是迟到——都不退回去。否则答 false。
	SupersedeManual(
		ctx context.Context,
		tenant domain.TenantID,
		entered, declared domain.ExternalManifestReference,
	) (bool, error)
}

// ManifestHandoffIntent 把舱单引用的接受、关联与版本推进交给适用下游（案件视图与
// 申报链消费）。意图由舱单身份认领，重放重发同一份（ADR-0043）。
type ManifestHandoffIntent struct {
	TenantID  domain.TenantID
	Reference domain.ExternalManifestReference
	// SupersedesManual 说这一版取代了人录的那一份。版本号可以与人录的相同，只凭版本认领的意图会被当成重发吞掉。
	SupersedesManual bool
}

// ManifestHandoff 把舱单引用写入 Outbox（`OutboxManifestHandoff`）。信封 ID 由舱单
// 身份认领，入队由 outboxintent.EnqueueOnce 承担；重放重发同一份（ADR-0043）。
type ManifestHandoff interface {
	HandOffManifest(ctx context.Context, intent ManifestHandoffIntent) error
}

// CaseRequirementJudgment 是服务产品与运营责任对「此监管范围要不要建案」的判断。
type CaseRequirementJudgment struct {
	Required bool
	Basis    string
}

// CaseRequirementView 判断当前服务责任是否要求为该范围建立关务案件。规则目录属
// 产品与合同实例；configured=false 即规则未登记——未决，不是「不要求」。
type CaseRequirementView interface {
	JudgeCaseRequirement(
		ctx context.Context,
		tenant domain.TenantID,
		jurisdiction domain.RegulatoryJurisdictionReference,
		direction domain.ManifestDirection,
		procedure domain.CustomsProcedureReference,
	) (CaseRequirementJudgment, bool, error)
}

// CaseRequirementRegistry 是 CaseRequirementView 的写口半边（建案要求规则册，挡的是
// establish_customs_case 那堵 EstablishCaseUndecided 墙，不在 W13 要拆的那几堵之内）。
// 判断内容对两个取值都必须带依据——「答否」与「没答」的续办动作完全不同，写口不得
// 引入任何把未登记折成「不要求」的路径。写入代数与其余五本同（ADR-0031，不 UPSERT）。
type CaseRequirementRegistry interface {
	RegisterCaseRequirementRule(
		ctx context.Context,
		tenant domain.TenantID,
		jurisdiction domain.RegulatoryJurisdictionReference,
		direction domain.ManifestDirection,
		procedure domain.CustomsProcedureReference,
		judgment CaseRequirementJudgment,
	) (CaseConfigurationSaveOutcome, error)
}

// CustomsCaseKey 是关务案件的身份键：固定监管范围四维——同一法律行为一案；同一
// 包裹进入另一独立监管程序自然换键（一包裹可关联多个彼此独立的案件）。
type CustomsCaseKey struct {
	TenantID     domain.TenantID
	Jurisdiction domain.RegulatoryJurisdictionReference
	Direction    domain.ManifestDirection
	Procedure    domain.CustomsProcedureReference
	Obligation   domain.ObligationScopeReference
}

type CustomsCaseSaveOutcome uint8

const (
	CustomsCaseSaveOutcomeInvalid CustomsCaseSaveOutcome = iota
	CustomsCaseSaved
	CustomsCaseAlreadyRecorded
)

// CustomsCaseStore 按身份键找回并保存案件（写入代数同 ADR-0031）。FindByID 是按铸造
// 标识的反查读口（ADR-0073 决定五）：提交链写入前核案件存在靠它——库侧
// customs_case_id_unique 唯一约束现成，范围键的职责收敛为建案幂等（ADR-0069 决定三）。
// Save 只收单据号已落定的案件（domain.CustomsCase.NumberingSettled）。
type CustomsCaseStore interface {
	FindByKey(ctx context.Context, key CustomsCaseKey) (domain.CustomsCase, bool, error)
	FindByID(ctx context.Context, tenant domain.TenantID, id domain.CustomsCaseID) (domain.CustomsCase, bool, error)
	Save(ctx context.Context, key CustomsCaseKey, customsCase domain.CustomsCase) (CustomsCaseSaveOutcome, error)
}

// CaseIdentityFactory 为新案件签发标识。
type CaseIdentityFactory interface {
	MintCaseID(ctx context.Context) (domain.CustomsCaseID, error)
}

// CaseNumberOutcome 是一次案件取号的答案。
type CaseNumberOutcome uint8

const (
	CaseNumberOutcomeInvalid CaseNumberOutcome = iota
	// CaseNumberAssigned：取到了号，随案件落库。
	CaseNumberAssigned
	// CaseNumberingTimeZoneNotConfigured：租户此刻没有生效的单据编号时区。案件照常建立、不带号（ADR-0355 决定七）。
	CaseNumberingTimeZoneNotConfigured
	// CaseNumberingRuleCollision：按此刻生效的规则连取到上限个号都已被用过（ADR-0355 决定八）。这一次建案不落单，
	// 事务必须回滚——取过的流水只有回滚才释放。
	CaseNumberingRuleCollision
)

// CaseNumberAssignment 是一次案件取号的结果；Number 只在 CaseNumberAssigned 时非空。
type CaseNumberAssignment struct {
	Outcome CaseNumberOutcome
	Number  string
}

// CaseDocumentNumbers 是建案取单据号的消费侧端口（ADR-0025、ADR-0355 决定三）：在建案事务的 ctx 里调，号与案件同一
// 事务落库，回滚即释放。关务案件的开立方没有业务时区，日期一律按租户的单据编号时区出，所以这里只交租户；判撞查的是
// 本上下文自己的案件表，由实现接上，编排不经手。交回 error 时事务同样必须回滚。
type CaseDocumentNumbers interface {
	AssignCaseNumber(ctx context.Context, tenant domain.TenantID) (CaseNumberAssignment, error)
}

// CustomsCaseHandoffIntent 把案件建立交给适用下游（申报链与 VE 案件视图消费）。意图
// 由案件键认领，重放重发同一份（ADR-0043）。
type CustomsCaseHandoffIntent struct {
	Key  CustomsCaseKey
	Case domain.CustomsCase
}

// CustomsCaseHandoff 把案件建立写入 Outbox（`OutboxCustomsCaseHandoff`）。信封 ID 由
// 案件键认领，入队由 outboxintent.EnqueueOnce 承担；重放重发同一份（ADR-0043）。
type CustomsCaseHandoff interface {
	HandOffCase(ctx context.Context, intent CustomsCaseHandoffIntent) error
}

// ExternalResultHandoffIntent 把已提交的接收记录交给判断与核对消费。意图由幂等键
// 认领，重放重发同一份（ADR-0043 同款纪律）；归属不上的留存记录没有可供判断消费的
// 监管事实，不产生意图。
type ExternalResultHandoffIntent struct {
	Record ExternalResultRecord
}

// ExternalResultHandoff 把接收记录写入 Outbox（`OutboxExternalResultHandoff`）。
type ExternalResultHandoff interface {
	HandOffExternalResult(ctx context.Context, intent ExternalResultHandoffIntent) error
}

type DeclarationUnitSaveOutcome uint8

const (
	DeclarationUnitSaveOutcomeInvalid DeclarationUnitSaveOutcome = iota
	DeclarationUnitSaved
	DeclarationUnitAlreadyRecorded
)

// DeclarationUnitStore 是申报单元的持久化本体（ADR-0073 决定一：CONTEXT 要求「独立身份和可追溯组成」，jsonb 快照给不出独立身份）。Save 只建立、无更新路径——「同一单元的案件维不得变更」由此在结构上承载（决定二）：同键已在册答`已有记录`，内容是否
// 一致由编排读回自己比，换案件即换（替代）单元。FindByID 供提交链取回单元身份与案件
// 维（重放一致性核对与意图载荷取数）；「案件→单元集」的反向查询按表上案件列带索引
// 查询即得（决定三），今天没有消费方，端口不预设方法。
type DeclarationUnitStore interface {
	Save(
		ctx context.Context,
		tenant domain.TenantID,
		unit domain.DeclarationUnit,
		formedAt time.Time,
	) (DeclarationUnitSaveOutcome, error)
	FindByID(
		ctx context.Context,
		tenant domain.TenantID,
		unit domain.DeclarationUnitID,
	) (domain.DeclarationUnit, bool, error)
}

// DeclarationUnitReplacements 答一个申报单元有没有被别的单元替代。
type DeclarationUnitReplacements interface {
	// FindReplacementOf 交回替代了这个单元的那一个；还没有被替代时第二个返回值为假。
	FindReplacementOf(
		ctx context.Context,
		tenant domain.TenantID,
		unit domain.DeclarationUnitID,
	) (domain.DeclarationUnitID, bool, error)
}

// DeclarationSubmissionKey 是提交申报的幂等键：同一逻辑申报目标（租户+申报单元+监管
// 程序）重复提交返回原版本，不重复形成（CONTEXT「首次实际对外发送前都必须形成不可覆盖的提交版本」）。
type DeclarationSubmissionKey struct {
	TenantID  domain.TenantID
	Unit      domain.DeclarationUnitID
	Procedure domain.CustomsProcedureReference
}

// DeclarationSubmissionRecord 是一次提交申报越过提交边界留下的东西：不可覆盖的提交
// 版本与首次发送尝试。
type DeclarationSubmissionRecord struct {
	Key           DeclarationSubmissionKey
	ContentDigest string
	Version       domain.CustomsSubmissionVersion
	Attempt       domain.SubmissionAttempt
	RecordedAt    time.Time
	// CorrectedFrom 指名被本版本更正的前一版（原案内更正/补充，CONTEXT「原提交及其结果永久保留」）；
	// 零值即首版。替代关系由源上下文随更正一并给出（VE CONTEXT「来源事实替代关系」
	// 的所有权句），这一格就是它的来处——下游消费按它登记替代，不自行推断谁更正了谁。
	CorrectedFrom domain.SubmissionVersionID
}

type DeclarationSubmissionSaveOutcome uint8

const (
	DeclarationSubmissionSaveOutcomeInvalid DeclarationSubmissionSaveOutcome = iota
	DeclarationSubmissionSaved
	DeclarationSubmissionAlreadyRecorded
)

// DeclarationCorrectionSaveOutcome 是原案内更正写入的封闭两格。`当前版已被换`不是
// 错误——并发更正先落或迟到重放都会撞上它，调用方读回当前版再按内容分格作答；没有
// 覆盖格是有意的：更正只允许接在当前版之后，接旧版等于把版本链改写成树。
type DeclarationCorrectionSaveOutcome uint8

const (
	DeclarationCorrectionSaveOutcomeInvalid DeclarationCorrectionSaveOutcome = iota
	DeclarationCorrectionSaved
	DeclarationCorrectionCurrentMoved
)

// CurrentDeclarationSubmissionView 是放行门禁核对要的那一窄读口：按逻辑申报目标取当前提交版本。
// DeclarationSubmissionStore 已有同名方法，持久化适配器直接满足，不再为门禁另写一份查询。
type CurrentDeclarationSubmissionView interface {
	FindByKey(ctx context.Context, key DeclarationSubmissionKey) (DeclarationSubmissionRecord, bool, error)
}

// DeclarationSubmissionStore 按幂等键找回并保存提交申报（写入代数同 ADR-0031）。
// FindByKey 交回当前版；FindByVersion 按版本读回留存版本（原案内更正后原版本永久
// 保留，CONTEXT「原提交及其结果永久保留」——下游按信封宣告的版本取数，不受当前版推进影响）。
// SaveCorrection 在同一事务里把 CorrectedFrom 指名的当前版转为非当前并落新版本行，
// 前版内容一列不改。

type DeclarationSubmissionStore interface {
	FindByKey(ctx context.Context, key DeclarationSubmissionKey) (DeclarationSubmissionRecord, bool, error)
	FindByVersion(
		ctx context.Context,
		tenant domain.TenantID,
		version domain.SubmissionVersionID,
	) (DeclarationSubmissionRecord, bool, error)
	Save(ctx context.Context, record DeclarationSubmissionRecord) (DeclarationSubmissionSaveOutcome, error)
	SaveCorrection(ctx context.Context, record DeclarationSubmissionRecord) (DeclarationCorrectionSaveOutcome, error)
}

// ReadinessView 取申报单元的就绪判断。found=false 表示资格目录/就绪规则未配置——
// 实例半边未提供时停在未决；found=true 而判断已失效即`不再就绪`，由调用方按业务
// 结果分格（就绪与授权分别形成和失效，CONTEXT「提交授权与就绪判断分别形成和失效」）。
type ReadinessView interface {
	LoadReadiness(
		ctx context.Context,
		tenant domain.TenantID,
		unit domain.DeclarationUnitID,
	) (domain.ReadinessJudgment, bool, error)
}

// SubmissionAuthorityView 取申报单元的提交授权判断。与就绪读口同形三态：found=false
// 表示授权未配置（实例半边）；found=true 而判断已失效即`授权已失效`——分别形成和
// 失效的那半边在形状上有格可表，适配器不必把失效谎报成未配置或仍有效（CONTEXT「提交授权与就绪判断分别形成和失效」）。
type SubmissionAuthorityView interface {
	LoadSubmissionAuthority(
		ctx context.Context,
		tenant domain.TenantID,
		unit domain.DeclarationUnitID,
	) (domain.SubmissionAuthorization, bool, error)
}

// CaseConfigurationSaveOutcome 是案件配置登记册的写入代数。只有两格，与本上下文其余
// 写口一致（ADR-0031）：`已登记`是业务答案不是错误。**没有覆盖格是有意的**——登记册
// 的写入方一律不做 UPSERT，同键已在册就交回`已登记`，内容是否一致由编排读回既有登记
// 自己比（同 SubmitDeclarationHandler 先 FindByKey 再比指纹那条路）。把比对放在编排
// 而不是 SQL 里，是为了让「重放同一份」与「换了内容」这两件事在用例结果上分得开。
type CaseConfigurationSaveOutcome uint8

const (
	CaseConfigurationSaveOutcomeInvalid CaseConfigurationSaveOutcome = iota
	CaseConfigurationRegistered
	CaseConfigurationAlreadyRegistered
)

// ReadinessRegistry 是 ReadinessView 的写口半边。就绪判断的内容属实例半边，但**放进
// 库里的那条受控路径属机制半边**——没有它，租户上线时这本册子今天没处配（W13）。
//
// 登记与撤销分成两个方法，不合成一个 Save：撤销是同一判断的状态推进而不是另一次登记
// （撤销不是删除，原依据与形成时间原样留在行内），合成一个写口就会让「重新登记」有机会
// 顶掉已撤销那一行的原依据。
type ReadinessRegistry interface {
	RegisterReadiness(
		ctx context.Context,
		tenant domain.TenantID,
		judgment domain.ReadinessJudgment,
	) (CaseConfigurationSaveOutcome, error)
	RevokeReadiness(
		ctx context.Context,
		tenant domain.TenantID,
		judgment domain.ReadinessJudgment,
	) error
}

// SubmissionAuthorityRegistry 是 SubmissionAuthorityView 的写口半边。与就绪分表分口
// ——两条轨分别形成和失效（CONTEXT「提交授权与就绪判断分别形成和失效」），一个写口写两张表就等于让它们同生同灭。
//
// 同 SubmissionAuthorityView 的告诫：**这本册子不是接入认证**。这里登记的是「这个申报
// 单元有没有有效的提交授权依据」，不是「这个请求来自哪个租户」——租户是入参。
type SubmissionAuthorityRegistry interface {
	GrantSubmissionAuthority(
		ctx context.Context,
		tenant domain.TenantID,
		authorization domain.SubmissionAuthorization,
	) (CaseConfigurationSaveOutcome, error)
	RevokeSubmissionAuthority(
		ctx context.Context,
		tenant domain.TenantID,
		authorization domain.SubmissionAuthorization,
	) error
}

// InterpretationRuleRegistry 是 InterpretationRuleView 的写口半边。登记面按
// （租户，结果层，适用辖区，法定生效区间起）立键（ADR-0070 问一甲）。
//
// 终点不是登记输入：每个版本以开放区间进册，**后继版本登记时前版终点落定为后继起点**
// ——那是换版的唯一路径，与就绪/授权的撤销同款（状态推进，原规则与起点原样留在行内），
// 不是覆盖。W13 的不可覆盖语义在多版本形状下保持：同全键重放交回`已登记`由编排比对，
// 同键异 rule_ref 是冲突；起点早于既有开放版或撞进已闭合区间的登记同样只会交回
// `已登记`，读回比不上即冲突——历史区间是已记录的选择依据，不接受追改。登记因此
// 按生效起点升序进行。
type InterpretationRuleRegistry interface {
	RegisterInterpretationRule(
		ctx context.Context,
		tenant domain.TenantID,
		layer domain.ResultLayer,
		jurisdiction domain.RegulatoryJurisdictionReference,
		rule domain.InterpretationRuleReference,
		appliesFrom time.Time,
	) (CaseConfigurationSaveOutcome, error)
}

// ObligationRegistration 是一项关闭义务的登记内容：义务项加它的适用区间。区间必须
// 随项给出——盘点按业务截点进行（LoadObligationItems 走半开区间），没有区间的义务项
// 任何一次截点都盘不进来，等于登记了却永远不参与关闭判断。AppliesUntil 零值表示尚无
// 终点，不是「已失效」。
type ObligationRegistration struct {
	Item         domain.ClosureObligationItem
	AppliesFrom  time.Time
	AppliesUntil time.Time
}

// ObligationInventoryRegistry 是 ObligationInventoryView 的写口半边。
//
// 目录与明细分两个方法，和读口分两张表同一个理由：目录在场与明细行数是两个独立信号。
// 只登明细不登目录，读口答`未配置`；只登目录不登明细，读口答「已登记且本截点空清单」
// ——后者是「此案在此截点无适用义务」的如实答案，登记方必须能单独表达它。
type ObligationInventoryRegistry interface {
	RegisterObligationCatalog(
		ctx context.Context,
		tenant domain.TenantID,
		caseRef domain.CustomsCaseID,
		registeredAt time.Time,
	) (CaseConfigurationSaveOutcome, error)
	RegisterObligationItem(
		ctx context.Context,
		tenant domain.TenantID,
		caseRef domain.CustomsCaseID,
		registration ObligationRegistration,
	) (CaseConfigurationSaveOutcome, error)
}

// GateConditionRegistry 是 GateConditionView 的写口半边。目录与逐项判断分两个方法，
// 同义务盘点的理由。目录行带「不受门禁」一格：目录未登记是未决，明说不受门禁才放过，登记方必须分得开，
// 否则就是用「查不到」冒充「不受管」。
type GateConditionRegistry interface {
	RegisterGateCatalog(
		ctx context.Context,
		tenant domain.TenantID,
		scope domain.DecisionScopeReference,
		action domain.GuardedAction,
		boundary domain.CustomsProcedureReference,
		notGuarded bool,
		registeredAt time.Time,
	) (CaseConfigurationSaveOutcome, error)
	RegisterGateFinding(
		ctx context.Context,
		tenant domain.TenantID,
		scope domain.DecisionScopeReference,
		action domain.GuardedAction,
		boundary domain.CustomsProcedureReference,
		finding domain.PreconditionFinding,
	) (CaseConfigurationSaveOutcome, error)
}

// DutyPaymentGateRuleRegistry 是门禁目录里「税费付款」那一道规则行的写口（票 sa-cc/06，ADR-0137 决定三）。
// 它挂在门禁目录既有登记册上、与目录行同键——规则与认定是同一道门的两种登法，再开一册是同一把键的
// 第二张表；一个目录行至多一条规则（规则换了走复核，不覆盖）。写入代数与其余登记册同（ADR-0031，
// 不 UPSERT）：同键已在册交回`已登记`，内容是否同一份由编排读回自己比。规则的取值属实例半边，本口
// 不写任何默认。registeredBy 是登记人（发行方#sub），空串即受控命令那一路、没有操作者；它不是规则内容，
// 重放比对不看它，同键重登也不改写原行的登记人。
type DutyPaymentGateRuleRegistry interface {
	RegisterDutyPaymentGateRuleBy(
		ctx context.Context,
		tenant domain.TenantID,
		scope domain.DecisionScopeReference,
		action domain.GuardedAction,
		boundary domain.CustomsProcedureReference,
		rule domain.DutyPaymentGateRule,
		registeredBy string,
	) (CaseConfigurationSaveOutcome, error)
}

// WeightDiscrepancyGateRuleRegistry 是门禁目录里「毛重差异」那一道规则行的写口。与税费付款规则同一把三维键、
// 同一本目录；写入代数同样不 UPSERT。容差取值属租户，本口不写任何默认。registeredBy 同 DutyPaymentGateRuleRegistry。
type WeightDiscrepancyGateRuleRegistry interface {
	RegisterWeightDiscrepancyGateRuleBy(
		ctx context.Context,
		tenant domain.TenantID,
		scope domain.DecisionScopeReference,
		action domain.GuardedAction,
		boundary domain.CustomsProcedureReference,
		rule domain.WeightDiscrepancyGateRule,
		registeredBy string,
	) (CaseConfigurationSaveOutcome, error)
}

// DeclarationVersionFactory 签发提交版本标识。
type DeclarationVersionFactory interface {
	NextSubmissionVersion(ctx context.Context) (domain.SubmissionVersionID, error)
}

// DeclarationSubmissionHandoffIntent 把已固定的提交版本交给发送通道与外部结果核对
// 消费。意图由幂等键认领，重放重发同一份（ADR-0043 同款纪律）。Case 是单元所属案件
// （载荷补案件引用、不进分区键，ADR-0069 决定四/ADR-0073 决定五）；提交行不存案件列
// ——单元表那一列是这条边唯一的存储（决定三），意图从编排在手的单元身份取。
type DeclarationSubmissionHandoffIntent struct {
	Record DeclarationSubmissionRecord
	Case   domain.CustomsCaseID
}

// DeclarationSubmissionHandoff 把提交版本写入 Outbox（`OutboxDeclarationSubmissionHandoff`）。
// 信封 ID 由幂等键（租户+申报单元+监管程序）认领，入队由 outboxintent.EnqueueOnce 承担。
type DeclarationSubmissionHandoff interface {
	HandOffDeclarationSubmission(ctx context.Context, intent DeclarationSubmissionHandoffIntent) error
}

// CaseRequirementRuleEntry 是建案要求规则登记册的一行：监管范围三维与判断内容。依据
// 随行透出——「不要求」也是有依据的答案，上列时藏掉依据就分不出它与「没登记」。
type CaseRequirementRuleEntry struct {
	Jurisdiction domain.RegulatoryJurisdictionReference
	Direction    domain.ManifestDirection
	Procedure    domain.CustomsProcedureReference
	Judgment     CaseRequirementJudgment
}

// InterpretationRuleEntry 是解释规则登记册的一行：选择键三维、法定生效区间与规则引用
// （ADR-0070 问一甲的登记面形状）。AppliesUntil 零值即尚无终点（开放版），与
// ObligationRegistration 同约定——终点不是登记输入，它在后继版本登记时落定。
type InterpretationRuleEntry struct {
	Layer        domain.ResultLayer
	Jurisdiction domain.RegulatoryJurisdictionReference
	Rule         domain.InterpretationRuleReference
	AppliesFrom  time.Time
	AppliesUntil time.Time
}

// RuleCatalogueRead 是合规规则库的伴生列表读口（ADR-0077 Decision 一/五）：管理台
// 主数据页上列两本规则登记册——建案要求规则与解释规则。上列范围按词汇对照裁定：
// 这两本按监管维度立键、登记的是规则内容（ADR-0070 称两者同为关务规则）；案件配置里
// 就绪/提交授权/关闭义务/门禁条件四本按申报单元、案件或决定范围立键，是案件处理的
// 运行态，不属规则库页，不在本读口。
//
// 查阅不触发判断、决定或披露——它接存储读面，不接应用编排（分界句沿
// /shipment-request-views 先例）。不拓宽既有写口与判断读口：扩既有接口会拆全部测试
// 替身，伴生读口另立（ADR-0077 Decision 五）。租户维在方法签名上；limit 必须为正，
// 页大小由接入面按渠道契约裁决，读口只拒绝无意义的取值。翻页、排序与筛选照 ADR-0144：查询对象由端点按
// CaseRequirementRulePages / InterpretationRulePages 解出，读口答「本页 + 下一游标 + 总数」。
type RuleCatalogueRead interface {
	ListCaseRequirementRules(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[CaseRequirementRuleEntry], error)
	ListInterpretationRules(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[InterpretationRuleEntry], error)
}

// ClosureObligationCatalogueEntry 是关闭义务目录上列的一行：目录行（案件与登记时间）
// 连同该案全部已登记义务项。Items 直接用登记面的 ObligationRegistration——上列回显的
// 就是登记进去的东西（义务项加适用区间），不为读面另铸第二种词形。空 Items 是「目录
// 已登记、当前无义务项」的如实一格；整行缺席才是「目录未登记 → 未决」（0008 迁移
// 自注：这两格含义相反，压成一个信号会把未决读成可关）。
type ClosureObligationCatalogueEntry struct {
	Case         domain.CustomsCaseID
	RegisteredAt time.Time
	Items        []ObligationRegistration
}

// CaseRegisterCatalogueRead 是案件配置登记册的伴生列表读口（ADR-0077 Decision 一/五）：
// 管理台 customs-cases 页上列三本——就绪判断、提交授权与关闭义务目录（票
// admin-web-page-wiring-frontier/04 的归属裁决）。四本案件配置册的另一本（门禁条件）
// 归 customs-restrictions 页，随该页的读口另立，不进本口；建案要求与解释规则两本是
// 规则库页的（RuleCatalogueRead 注释里那条词汇对照）。三本各一个方法，封闭集从代码
// 里读得出来（判据同 CommercialRelationCatalogueRead）。
//
// 就绪与授权两口直接交回领域判断对象：撤销态在对象上有格可表（Revocation 出口），
// 上列不必另造行形状——把失效读成未配置或仍有效正是这两个类型要挡的误读，读口换个
// 扁平行形状就等于把那道门拆了重考一遍。不拓宽 LoadReadiness / LoadSubmissionAuthority
// / LoadObligationItems 三个点读口：点读按键伺候编排判断（义务盘点还带业务截点），
// 上列按租户伺候查阅，两个调用面各答各的问题，扩点读签名会拆全部编排侧测试替身
// （ADR-0077 Decision 五）。租户在签名上、limit 非正拒、空册答空列表。各册的查询声明是 ReadinessJudgmentPages、
// SubmissionAuthorityPages、ClosureObligationPages（ADR-0144）。
type CaseRegisterCatalogueRead interface {
	ListReadinessJudgments(
		ctx context.Context,
		tenant domain.TenantID, customers customerscope.Visibility,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[domain.ReadinessJudgment], error)
	ListSubmissionAuthorities(
		ctx context.Context,
		tenant domain.TenantID, customers customerscope.Visibility,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[domain.SubmissionAuthorization], error)
	ListClosureObligations(
		ctx context.Context,
		tenant domain.TenantID, customers customerscope.Visibility,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ClosureObligationCatalogueEntry], error)
}

// GateConditionCatalogueEntry 是门禁条件目录上列的一行：目录行（范围+动作+边界三维
// 键、是否不受门禁与登记时间）连同该门禁全部已登记的前置条件认定。Findings 直接用领域的
// PreconditionFinding——认定封闭三值刻意没有「未知」格，读回集外取值在适配器上抛，
// 不为读面折出第四格。NotGuarded 是目录明说这一步不受门禁；受门禁而 Findings 空是「只等放行」；
// 整行缺席才是「目录未登记 → 未决」。
type GateConditionCatalogueEntry struct {
	Scope        domain.DecisionScopeReference
	Action       domain.GuardedAction
	Boundary     domain.CustomsProcedureReference
	NotGuarded   bool
	RegisteredAt time.Time
	Findings     []domain.PreconditionFinding
	// DutyPaymentRule 是「税费付款」那一道登的规则（ADR-0137 决定三：目录行正文从「认定」扩成
	// 「认定或规则」，既有认定行一字不变）；nil 即这一道尚未登规则——门禁编排在那一格答「规则
	// 未配置」，上列如实透出空位而不替它填。
	DutyPaymentRule *domain.DutyPaymentGateRule
	// WeightDiscrepancyRule 是「毛重差异」那一道登的规则；nil 即尚未登，上列不替它填容差。
	WeightDiscrepancyRule *domain.WeightDiscrepancyGateRule
}

// GateConditionCatalogueRead 是门禁条件登记册的伴生列表读口（ADR-0077 Decision
// 一/五）：管理台 customs-restrictions 页上列目录与认定两表（票
// admin-web-page-wiring-frontier/04 的归属裁决、06 实施）。案件配置四册的另外三本归
// customs-cases 页（CaseRegisterCatalogueRead 注释里那条对照）。不拓宽
// LoadPreconditionFindings 点读口：点读按（范围+动作+边界）三维键伺候门禁编排，上列
// 按租户伺候查阅，两个调用面各答各的问题（ADR-0077 Decision 五）。租户在签名上、
// limit 非正拒、空册答空列表；查询声明是 GateConditionPages（ADR-0144）。
type GateConditionCatalogueRead interface {
	ListGateConditions(
		ctx context.Context,
		tenant domain.TenantID, customers customerscope.Visibility,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[GateConditionCatalogueEntry], error)
}

// CandidatePortEntry 是口岸目录登记册的一行：口岸标识、所在国与生效区间。所属区域与
// 适用性判断都不在册（区域维未建模，适用性是判断链的产物）。Country 零值即这一版没登
// 国家——迁移 0040 之前登下的版本都是这一格，新登记必须带。
// AppliesUntil 零值即尚无终点（开放版），与 InterpretationRuleEntry 同约定——终点
// 不是登记输入，它在后继版本登记时落定。
//
// DisplayName 是这一版可选的显示名称（ADR-0353），零值即没登。它是登记内容的一格，不是目录事实：关务适用性判断的快照
// 读口不取它。
type CandidatePortEntry struct {
	Port         domain.CustomsPortReference
	DisplayName  domain.CustomsPortDisplayName
	Country      domain.CustomsPortCountry
	AppliesFrom  time.Time
	AppliesUntil time.Time
}

// DeclarationPathEntry 是申报路径目录登记册的一行：路径标识、三维路径事实（口岸、
// 方向、申报模式）与生效区间。区间约定同 CandidatePortEntry。
type DeclarationPathEntry struct {
	Path         domain.DeclarationPathReference
	Route        domain.DeclarationPathRoute
	AppliesFrom  time.Time
	AppliesUntil time.Time
}

// PortsPathsRegistry 是口岸目录与申报路径目录两本登记册的写口半边。目录内容属实例
// 半边（真实口岸与路径待 PAR-NET-02 / PAR-CUS-01），但放进库里的那条受控路径属机制
// 半边——没有它，「口岸与申报路径」页今天没处配（判据同 ReadinessRegistry 那句）。
//
// 版本代数照 InterpretationRuleRegistry：起点随登记给出并入键，终点不是输入——后继
// 版本登记时前版终点落定为后继起点（换版），rule 侧那条「历史区间不接受追改」在这里
// 一字不差成立。写入代数与其余登记册同（ADR-0031，不 UPSERT）：撞键与撞重叠都折成
// `已登记`交回，内容是否同一份由编排读回自己比。
type PortsPathsRegistry interface {
	RegisterCandidatePort(
		ctx context.Context,
		tenant domain.TenantID,
		port domain.CustomsPortReference,
		displayName domain.CustomsPortDisplayName,
		country domain.CustomsPortCountry,
		appliesFrom time.Time,
	) (CaseConfigurationSaveOutcome, error)
	RegisterDeclarationPath(
		ctx context.Context,
		tenant domain.TenantID,
		path domain.DeclarationPathReference,
		route domain.DeclarationPathRoute,
		appliesFrom time.Time,
	) (CaseConfigurationSaveOutcome, error)
}

// PortsPathsView 按键在评估时点上解析目录版本（半开区间，判据同
// InterpretationRuleView）。它伺候两个调用面：登记编排的冲突判定按请求起点读回在册
// 版本逐字段比对；候选读取按业务时点取当刻有效版本。found=false 即该键该时点无已
// 登记版本——实例半边未提供时停在未决，不拿开放版或当前时间兜底。
type PortsPathsView interface {
	LoadCandidatePort(
		ctx context.Context,
		tenant domain.TenantID,
		port domain.CustomsPortReference,
		evaluatedAt time.Time,
	) (CandidatePortEntry, bool, error)
	LoadDeclarationPath(
		ctx context.Context,
		tenant domain.TenantID,
		path domain.DeclarationPathReference,
		evaluatedAt time.Time,
	) (DeclarationPathEntry, bool, error)
}

// ParcelDeclarationFacts 是本上下文按正式包裹引用交出的三件独立事实（读面为 parcel-shipment
// 的「资料修订阶段」判断而立，ADR-0118 决定四拆出的票 ps-port-remainder/05）：该包裹此刻是不是
// 某个尚无提交版本的申报单元的成员、有没有已固定的提交版本把它写进组成快照、它所在的案件
// 有没有当前已关闭的。三格各答各的，不折成一个「关务阶段」——哪一格压过哪一格是消费方的
// 判断，本上下文只说自己册子里有什么。
//
// 没有`不知道`那一格：这几册都是本上下文自己的，读回来了就是知道；一个包裹不在任何单元、
// 任何版本、任何案件里，三格皆否是如实答案，不是「答不出」。「读面未接」那一格归消费方的
// 适配器说，本口不替它说。
//
// 「已关闭」按生命周期读：有关闭决定且没有受控重开记录。重开后案件处于「重新打开」，再次
// 关闭要重新盘点、形成新的关闭决定（CONTEXT 生命周期「重新打开 → 已关闭」那一句）；今天一案
// 一份关闭记录装不下第二个关闭期，重开过的案件在本读面上因此读作未关闭，模型长出第二个
// 关闭期时本格随之改。「所在案件」取两路之并：案件建立时的直接包裹关联（CaseParcelAssociation），
// 以及经该包裹当前所在申报单元的案件维——两路都是本上下文自己写下的关联，漏掉任一路都会把
// 一个已关闭的案件读成没关。
//
// 「尚无提交版本的申报单元」不算被替代的单元：原申报单元不能继续使用（CONTEXT「替代申报单元」），它的形成中不再是这个包裹的形成中。已固定的提交版本按组成快照反查、永久保留，
// 不随单元被替代而消失——交出去的那一份就是交出去了，替代改变的是后续怎么办，不是它有没有
// 发生。
type ParcelDeclarationFacts struct {
	// MemberOfUnsubmittedUnit 该包裹是至少一个尚无提交版本、且未被替代的申报单元的成员。
	MemberOfUnsubmittedUnit bool
	// InFixedSubmissionVersion 至少一个已固定的提交版本的组成快照含该包裹。
	InFixedSubmissionVersion bool
	// InClosedCase 该包裹所在的案件里至少一个当前已关闭（有关闭决定、无重开）。
	InClosedCase bool
}

// ParcelDeclarationFactsView 按（租户 + 正式包裹引用）读 ParcelDeclarationFacts。依赖调不通作为
// 错误返回；空册三格皆否。它不拓宽 DeclarationUnitStore / DeclarationSubmissionStore /
// CaseClosureStore 三个按键的点读口：点读伺候提交链与关闭编排，本口伺候另一个上下文按包裹
// 键的一次同步询问，扩点读签名会拆全部编排侧替身（判据同 ADR-0077 Decision 五）。
type ParcelDeclarationFactsView interface {
	LoadParcelDeclarationFacts(
		ctx context.Context,
		tenant domain.TenantID,
		parcel domain.DeclaredParcelReference,
	) (ParcelDeclarationFacts, error)
}

// CredentialRegistry 是监管凭证登记册的写口半边（票 mechanism-executor-triage/07 CC-a）。
// 凭证实例（真实签发机构、持有人、程序、期限、额度）属实例半边（PAR-CUS-04 待提供），
// 但放进库里的那条受控路径属机制半边——判据同 ReadinessRegistry 那句：没有它，租户
// 上线时这本册子没处配，UC-CC-003 步 7「核验监管凭证」也没有可读的对象。
//
// 键是（租户，凭证身份）：RegulatoryCredential 是「不可变版本」，一身份一版——换期限
// 或换额度是另一张凭证（另一个身份），不是覆盖。次数额度的占用/释放/核销另有生命周期
// （UC-CC-005 步 7/9、UC-CC-006 步 7），不在本册：这里登的是凭证本身，不是余额。写入
// 代数与其余登记册同（ADR-0031，不 UPSERT）：同键已在册交回`已登记`，内容是否同一份由
// 编排读回自己比。
//
// operationEvidence 是这一版的操作证据：经哪个渠道、由谁登记（ADR-0236 决定三）。空即这一路不记登记人。它只进审计，不是凭证
// 内容：不进 CCC-1 比对、不进适用性判断，同键已在册时不顶替先到那一版的。
type CredentialRegistry interface {
	RegisterCredential(
		ctx context.Context,
		tenant domain.TenantID,
		credential domain.RegulatoryCredential,
		operationEvidence string,
	) (CaseConfigurationSaveOutcome, error)
}

// CredentialView 按凭证身份取回在册版本。found=false 即该凭证未登记——实例半边未提供
// 时，消费侧（凭证适用性判断）停在「凭证未登记」，不把它读成「不适用」：前者等登记，
// 后者是判断结论，续办动作不同。
type CredentialView interface {
	LoadCredential(
		ctx context.Context,
		tenant domain.TenantID,
		credential domain.CredentialID,
	) (domain.RegulatoryCredential, bool, error)
}

// CredentialGateKey 是凭证门禁判断的幂等键：判断身份三维（租户、申报单元、凭证身份）加内容
// 指纹（票 sa-cc/04，ADR-0137 决定一）。同键同内容重放不出第二版；程序、持有人、截至时点、
// 结论、依据或责任角色任一变了自然换指纹追加新版，不覆盖——与税费付款核对的键同形。就绪判断
// 要绑定的「对门禁记录版本的不可变引用」就是这把键：门禁记录版本不可变，引用它就是保存它。
type CredentialGateKey struct {
	TenantID   domain.TenantID
	Unit       domain.DeclarationUnitID
	Credential domain.CredentialID
	Digest     string
}

// CredentialGateDigest 是一条凭证门禁判断的内容指纹：程序、持有人、截至时点、结论、依据引用、
// 责任角色。判断时刻不进指纹——重放时时钟已经走了，而重放比的是内容不是时刻（判据同
// sameCollaboration 不比形成时间）；身份三维在键上，也不进。结论以封闭词形入指纹而不以枚举整数：
// 整数是声明顺序的副产品，枚举中间插一格旧指纹会静默失配，词形是登记册与库列共用的稳定名。
func CredentialGateDigest(judgment domain.CredentialGateJudgment) string {
	digest := sha256.Sum256([]byte(strings.Join([]string{
		judgment.Procedure().String(),
		judgment.Holder().String(),
		judgment.AsOf().UTC().Format(time.RFC3339Nano),
		judgment.Conclusion().String(),
		judgment.Basis().String(),
		judgment.Role().String(),
	}, "\x00")))
	return hex.EncodeToString(digest[:])
}

// CredentialGateRecord 是一条凭证门禁判断越过提交边界留下的东西：幂等键加领域判断对象。键上的
// 三维与指纹必须与对象说的是同一件事，由写口核（判据同 SaveVerification）。
type CredentialGateRecord struct {
	Key      CredentialGateKey
	Judgment domain.CredentialGateJudgment
}

// CredentialGateRegistry 是凭证门禁判断登记册的写口半边。判断由评估请求驱动、算一次登一次
// （ADR-0137 决定二），写口不 UPSERT、没有 UPDATE 路径：来源变化让既有判断失效是就绪判断那一层
// 的事（`不再就绪`），不改门禁记录。写入代数与其余登记册同（ADR-0031）：同键已在册交回`已登记`
// ——键含指纹，撞键即同内容，编排不必再读回比。
type CredentialGateRegistry interface {
	RegisterCredentialGate(ctx context.Context, record CredentialGateRecord) (CaseConfigurationSaveOutcome, error)
}

// CredentialGateView 按幂等键取回一版门禁判断。就绪判断的编排（UC-CC-003 步 10–11，后继票）按
// 引用回读它绑定的那一版；found=false 即那一版不存在——引用指空是调用方编程错误还是记录尚未
// 落地，由调用方按自己的上下文判，读口不替它选。
type CredentialGateView interface {
	LoadCredentialGate(ctx context.Context, key CredentialGateKey) (CredentialGateRecord, bool, error)
}

// DutyCollaborationStore 保存税费付款协作事项并按（范围，税费引用，义务依据）取回（UC-CC-009 步 4–5，
// 票 mechanism-executor-triage/07 CC-c）。一个范围对一份税费义务依据至多一份协作事项：核定税费格按税费引用
// 立键；明确无需付款格带税费引用即只说那一笔，税费引用为空即说整个范围。两格各占一行，税费更正换税费引用
// 自然换行，历史不覆盖。写入代数与其余登记册同（ADR-0031，不 UPSERT）：同键已在册交回
// `已登记`，内容是否同一份由编排读回自己比。
type DutyCollaborationStore interface {
	FindCollaboration(
		ctx context.Context,
		tenant domain.TenantID,
		scope domain.DecisionScopeReference,
		duty domain.AssessedDutyReference,
		kind domain.DutyObligationKind,
	) (domain.DutyPaymentCollaboration, bool, error)
	SaveCollaboration(
		ctx context.Context,
		tenant domain.TenantID,
		collaboration domain.DutyPaymentCollaboration,
	) (CaseConfigurationSaveOutcome, error)
}

// ExternalFundsFactRegistration 是外部资金事实到本上下文的入向登记内容（UC-CC-009 步 6 的
// CC 半边）：稳定来源引用连同来源身份、付款人、金额、币种与业务时间。真实付款归银行/支付
// 系统拥有，这里登的是**引用与其最低业务语义**，供步 7 关联核对读——不是资金所有权的
// 副本，没有任何一列会被本上下文改写或推导。AmountMinor 按币种最小单位计，与 SA 侧
// AdoptFundsFactCommand 同约定。Payer 是领域上的一格：来源提供了引用，或来源显式未提供——
// CONTEXT「未提供或不适用必须明确记录」，「未提供」进登记册也进核对（票 sa-cc/12 做法 1）。
//
// 一事实多版本、一版本一行（票 sa-cc/13 裁决 1）：Version 是提供方那一版的字面，与信封所指同源；幂等键是
// （引用 + 版本）——同版本同内容是重放，同版本换内容是真冲突（同一版本两个来源各说一套），新版本是新一行。
// Corrects 是提供方给的「本版更正前一版」回指，零值即首版；本上下文照登不校验前版是否已到——版本链的
// 权威在提供方，迟到的前版按它自己的版本进、不按到达顺序覆盖（UC-CC-009「保留全部版本和原事实」）。
type ExternalFundsFactRegistration struct {
	Fact        domain.ExternalFundsFactReference
	Version     domain.FundsFactVersion
	Corrects    domain.FundsFactVersion
	Source      string
	Payer       domain.FundsPayer
	Currency    string
	AmountMinor int64
	OccurredAt  time.Time
}

// AdoptedFundsFact 是按 `settlement-accounting` 采用信封所带的引用回查到的一条已采用事实的
// 内容——入向登记（ExternalFundsFactRegistration）最少要读的几维：来源身份、付款人、金额、
// 币种、业务时间。本上下文只读它来登引用，不把它复制成第二处权威：金额与币种的权威仍在
// `settlement-accounting`，这里登的是核对所需维度（票 sa-cc/03 红线）。Payer 由消费侧适配器
// 从提供方的 `(value, bool)` 译成本上下文的一格（票 sa-cc/12 裁决 3）：提供方显式缺席即
// FundsPayerNotProvided，本上下文照样收下——要不要付款人是核对时对着真实程序的规则问的事。
// Version 与 Corrects 是提供方那一版的版本字面与回指前版（票 sa-cc/13 做法 2）：更正 / 撤销在提供方
// 是回指原事实的新版本，本上下文要把它登成新一行才进得来，所以读口把两维一并带出；Corrects 零值即首版。
type AdoptedFundsFact struct {
	Version     domain.FundsFactVersion
	Corrects    domain.FundsFactVersion
	Source      string
	Payer       domain.FundsPayer
	Currency    string
	AmountMinor int64
	OccurredAt  time.Time
}

// AdoptedFundsFactSource 按（租户、资金事实引用、采用版本）向 `settlement-accounting` 取回
// 已采用事实的内容（票 sa-cc/03 裁决：走 SA 的只读口、取信封所指的那一版而不取 latest）。
// 消费侧适配器 `adapters/settlementaccounting` 实现它；`application` 不 import 提供方。
// found=false 即那一版在提供方还看不见——是续办不是毒丸，重投会改变结果。
type AdoptedFundsFactSource interface {
	LoadAdoptedFundsFact(
		ctx context.Context,
		tenant domain.TenantID,
		fact domain.ExternalFundsFactReference,
		version string,
	) (AdoptedFundsFact, bool, error)
}

// ExternalFundsFactRegister 是外部资金事实入向登记册的两半。事实按（引用 + 版本）幂等（同键重登
// 交回`已登记`，内容由编排读回比；票 sa-cc/13 裁决 1）；「待关联」不是列而是派生——没有任何核对引用它的
// 事实就是待关联，所以这里没有状态推进的写口。这条缝的另一半（SA 在事实采用时发信封、
// CC 以 inbox 消费者接进本口）由票 sa-cc/02（SA 采用发信封）与 sa-cc/03（本上下文的
// `adapters/inbox` 消费者 → AdoptedFundsFactSource 回查 → ReceiveFundsFact）接上。
//
// 两个读口分工：LoadFundsFactVersion 按（租户、事实、版本）点读一版——核对（VerifyPayment）按命令所指的
// 那一版读前置与付款人维，新版本到达形成新核对版本的编排（RederiveDutyVerificationsOnFundsFactVersion）读新到
// 的那一版；found=false 即那一版没接收过。「最近接收的那一版」这个读口自票 sa-cc/19 起退役：核对引用的是事实
// 的哪一版而不是事实身份，「最近接收」在两版并存时答的是到达顺序，不是任何一版核对所指（UC-CC-009「不按到达
// 顺序覆盖」）。ListFundsFactVersions 按接收先后列全部版本、每版带回指前版——「登记册看得见新版本与回指」
// （票 sa-cc/13 裁决 2）就是这一口；空切片即一版都没接收。
type ExternalFundsFactRegister interface {
	RegisterFundsFact(
		ctx context.Context,
		tenant domain.TenantID,
		registration ExternalFundsFactRegistration,
	) (CaseConfigurationSaveOutcome, error)
	LoadFundsFactVersion(
		ctx context.Context,
		tenant domain.TenantID,
		fact domain.ExternalFundsFactReference,
		version domain.FundsFactVersion,
	) (ExternalFundsFactRegistration, bool, error)
	ListFundsFactVersions(
		ctx context.Context,
		tenant domain.TenantID,
		fact domain.ExternalFundsFactReference,
	) ([]ExternalFundsFactRegistration, error)
}

// PayerRequirementRuleRegistry 是「真实程序要不要求付款人」规则册的写口（票 sa-cc/12 裁决 1，形照
// ADR-0137 决定三的规则型目录行）：按（租户、监管程序）一行至多一条规则。它不挂在门禁目录那一族上——
// 那族按（范围、动作、边界）每份申报一行，而「某程序核对时要不要付款人」是程序的属性、与哪份申报无关，
// 挂上去等于让每份申报各登一遍同一句话。写入代数同其余登记册（ADR-0031，不 UPSERT）：同键已在册交回
// `已登记`，内容是否同一份由编排读回自己比；改规则走复核另登。规则的取值属实例半边，本口不写任何默认。
type PayerRequirementRuleRegistry interface {
	RegisterPayerRequirement(
		ctx context.Context,
		tenant domain.TenantID,
		procedure domain.CustomsProcedureReference,
		requirement domain.PayerRequirement,
	) (CaseConfigurationSaveOutcome, error)
}

// PayerRequirementRuleView 按（租户、监管程序）取回「要不要求付款人」的规则。found=false 即这个程序还没
// 登这一条——核对编排答「规则未配置」诚实停点，不取任何默认（AGENTS 红线）；它与「程序要求而来源未提供」
// 是两格：这一格等的是登记方补规则，那一格等的是来源补事实（ADR-0029 按恢复动作分格）。
type PayerRequirementRuleView interface {
	LoadPayerRequirement(
		ctx context.Context,
		tenant domain.TenantID,
		procedure domain.CustomsProcedureReference,
	) (domain.PayerRequirement, bool, error)
}

// DutyVerificationKey 是税费付款核对的幂等键：核对身份三维（税费版本、资金事实、范围）加
// 内容指纹——三轴、关联依据、监管程序或资金事实版本变了自然换指纹换版（迟到事实按新版本追加，
// 不按到达顺序覆盖，UC-CC-009 核对规则那句），同一内容重复核对不出第二版。程序与资金版本折进
// 指纹而不加一维（票 sa-cc/22 裁决 2、sa-cc/19 裁决 3）：这份键形在 0016 主键、0019 门禁读数、SA 采用表、
// 信封载荷与信封 ID 上各存一份，加维每一处都得跟着改。新行的指纹是领域 CanonicalizeDutyVerificationPayload
// 的 CCC-1 形；CCC-1 之前入册的行键上是无版本指纹，由应用层 unversionedVerificationDigest 算。
type DutyVerificationKey struct {
	TenantID domain.TenantID
	Duty     domain.AssessedDutyReference
	Funds    domain.ExternalFundsFactReference
	Scope    domain.DecisionScopeReference
	Digest   string
}

// DutyVerificationRecord 是一次核对越过提交边界留下的东西：领域核对对象加关联依据——依据
// 不在领域对象里（它是「凭什么把这笔资金关联到这版税费」的证据引用，不是核对的三轴），
// 却是 UC-CC-009「金额相等不能单独作为关联；无权威依据时待关联」那句要审计的东西。付款人维
// 按哪个真实程序的规则判、比的是资金事实的哪一版，都在领域对象上（DutyPaymentVerification.Procedure /
// FundsVersion，票 sa-cc/22 / sa-cc/19），随对象一起越过边界、落成 0022 的 `procedure_ref` 与 0023 的 `funds_version`。
type DutyVerificationRecord struct {
	Key          DutyVerificationKey
	Verification domain.DutyPaymentVerification
	Basis        string
}

// DutyVerificationStore 按幂等键找回并保存核对（写入代数同 ADR-0031）。
//
// ListVerificationsByFundsFact 按（租户、资金事实）列这条事实的全部核对版本、按核对时刻升序（同一时刻按指纹
// 字典序）——「资金事实新版本到达 → 该事实有没有既往核对版本、各谱系最近一版是哪版」（票 sa-cc/19 裁决 2）
// 这一问就是它答的；空切片即这条事实从没被核对过。它不按范围、不按税费过滤：一条事实可以被关联到多个
// （税费、范围、程序）谱系，谱系怎么分是编排的事。
//
// LoadCurrentVerification 取一笔税费在一个范围上现在算数的那一版，口径与 DutyPaymentStandingView 逐笔取的「当前」同一份；
// found=false 即这一笔还没核对过。
type DutyVerificationStore interface {
	FindVerification(ctx context.Context, key DutyVerificationKey) (DutyVerificationRecord, bool, error)
	LoadCurrentVerification(
		ctx context.Context,
		tenant domain.TenantID,
		scope domain.DecisionScopeReference,
		duty domain.AssessedDutyReference,
	) (DutyVerificationRecord, bool, error)
	ListVerificationsByFundsFact(
		ctx context.Context,
		tenant domain.TenantID,
		funds domain.ExternalFundsFactReference,
	) ([]DutyVerificationRecord, error)
	SaveVerification(ctx context.Context, record DutyVerificationRecord) (CaseConfigurationSaveOutcome, error)
}

// AssessedDutyStanding 是一笔核定税费此刻的核对：Verified=false 即这一笔还没有任何一版核对，Current 是零值。
type AssessedDutyStanding struct {
	Duty     domain.AssessedDutyReference
	Current  DutyVerificationRecord
	Verified bool
}

// DutyPaymentStanding 是一个申报范围此刻要付的税费各站在哪。一个范围常有几笔（关税、增值税、补缴各一份核定），逐笔列，
// 不拿最近核对的那一笔替全部作答。
//
//   - 要付的来自付款协作事项，和监管核定到这个范围上、还没有人登付款协作事项的税费：没人定谁付不等于不用付。监管已经更正的那一份换成更正后的那一份——旧那份的核对说的是旧数，不能算到新数头上。
//   - 登过明确无需付款依据的，那份依据管在它之前登下的各笔（只说其中一笔的，只管那一笔）；在它之后又登下的（或又更正过来的）照样要付，留在 Duties 里。
//     NotRequired 只在 Duties 为空时作答：真是靠那份依据空的，假是还没人说过要不要付——后者不是无需付款。
type DutyPaymentStanding struct {
	Duties      []AssessedDutyStanding
	NotRequired bool
}

// DutyPaymentStandingView 按（租户、申报范围）取回上面那份读数，伺候放行门禁里「税费付款」那一道。每笔的当前一版＝核对时刻
// （VerifiedAt）最新的那一版，同一时刻并存的两版按指纹字典序取定，让「当前」在同一份数据上只有一个答案。监管程序是核对记录的
// 依据维，不是过滤维，所以不按边界过滤；门禁的边界在门禁自己的键上。Duties 按税费引用排序。
type DutyPaymentStandingView interface {
	LoadDutyPaymentStanding(
		ctx context.Context,
		tenant domain.TenantID,
		scope domain.DecisionScopeReference,
	) (DutyPaymentStanding, error)
}

// DutyPaymentVerificationHandoffIntent 把一版已形成的税费付款核对交给 `settlement-accounting`
// （UC-CC-009 步 8 的结算交接；SA 的实际代垫成立判断以「关务税费及付款核对」为输入之一，票
// sa-cc/05）。意图由核对幂等键认领——三维身份加内容指纹就是核对版本，迟到事实换指纹换版，
// 每版各自一封；重放同一版由 outboxintent.EnqueueOnce 吞掉（ADR-0043）。
//
// 载荷只带引用：租户、申报范围、税费引用、资金事实引用与版本指纹。覆盖 / 差额 / 有效性三轴
// **不进信封**——CC 是核对的权威，SA 按引用回读 DutyVerificationStore 取那一版；信封带上结论
// 就成了第二处口径，而「核对形成」本身也不是「代垫成立」（SA CONTEXT：任一单项输入不能
// 直接推导）。Verification 随意图交进来只为适配器取核对时刻作 OccurredAt。
type DutyPaymentVerificationHandoffIntent struct {
	Key          DutyVerificationKey
	Verification domain.DutyPaymentVerification
}

// ErrHandoffEnvelopeRejected 表示交接口铸出的信封被框架的**确定性**校验拒收（形状、长度、字符集）：同一份输入
// 重投永远同一个结果，与「Outbox 存储不可用」那类重投会变的失败是两格（票 sa-cc/29 裁决 2）。交接口用它包住
// 框架的拒收错误交出来，编排据此把前者当硬失败人动手、后者当未决重投——不分格就会以未决之名耗尽失败预算
// （platform/dispatch 派发器失败码头注点名的反例）。
var ErrHandoffEnvelopeRejected = errors.New("customs compliance: handoff envelope rejected by envelope validation")

// DutyPaymentVerificationHandoff 把核对版本写入 Outbox（`OutboxDutyPaymentVerificationHandoff`）。
// 信封 ID 由核对幂等键认领（折成定长指纹形，票 sa-cc/29 裁决 1），分区主体是「租户 / 申报范围」——同一范围的
// 核对版本链排一条队（ADR-0069 决定二的口径：ID 管幂等、分区键管顺序），入队由 outboxintent.EnqueueOnce 承担。
// 信封被框架确定性校验拒收时交回的错误 errors.Is ErrHandoffEnvelopeRejected；别的失败都是依赖不可用。
type DutyPaymentVerificationHandoff interface {
	HandOffDutyPaymentVerification(ctx context.Context, intent DutyPaymentVerificationHandoffIntent) error
}

// PortsPathsCatalogueRead 是两本目录的伴生列表读口（ADR-0077 Decision 一/五）：
// 管理台 customs-ports-paths 页上列口岸目录与申报路径目录两册（票
// admin-remainder-mechanism-batch/03）。查阅不触发判断、决定或披露——它接存储读面，
// 不接应用编排；全部版本连同区间原样上列，区间判读留给读者（判据同关闭义务上列不
// 下推截点那条）。不拓宽 PortsPathsView 点读口：点读按键与时点伺候判断，上列按租户
// 伺候查阅。租户在签名上、limit 非正拒、空册答空列表；查询声明是 CandidatePortPages / DeclarationPathPages /
// NodeCustomsZonePages（ADR-0144）。节点关务区域同在这一页登，读也并在这里，不为它另立一个读口。
type PortsPathsCatalogueRead interface {
	ListCandidatePorts(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[CandidatePortEntry], error)
	ListDeclarationPaths(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[DeclarationPathEntry], error)
	ListNodeCustomsZones(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[NodeCustomsZoneCatalogueEntry], error)
}

// NodeCustomsZoneCatalogueEntry 是节点关务区域登记册上列的一行：点读那一行（节点、区域与生效区间）外加登记时刻与登记人。
// 后两格只在上列里有，点读伺候准入判断用不着它们。RegisteredAt 与 RegisteredBy 零值即没记——迁移 0044 之前登的行没有登记
// 时刻，受控命令登的与 0044 之前登的行没有登记人，都不读成任何时刻或任何人。
type NodeCustomsZoneCatalogueEntry struct {
	NodeCustomsZoneEntry
	RegisteredAt time.Time
	RegisteredBy string
}

// DutyPaymentGateRuleEntry 是「税费付款」规则册上列的一行：门禁三维键、规则本身与登记时刻。每把键至多一行、不分版本——
// 同键换规则答内容冲突，没有顶替的路。RegisteredBy 空串即没记登记人，约定同 NodeCustomsZoneEntry。
type DutyPaymentGateRuleEntry struct {
	Scope        domain.DecisionScopeReference
	Action       domain.GuardedAction
	Boundary     domain.CustomsProcedureReference
	Rule         domain.DutyPaymentGateRule
	RegisteredAt time.Time
	RegisteredBy string
}

// WeightDiscrepancyGateRuleEntry 是「毛重差异」规则册上列的一行，键、版本与登记人约定同 DutyPaymentGateRuleEntry。
type WeightDiscrepancyGateRuleEntry struct {
	Scope        domain.DecisionScopeReference
	Action       domain.GuardedAction
	Boundary     domain.CustomsProcedureReference
	Rule         domain.WeightDiscrepancyGateRule
	RegisteredAt time.Time
	RegisteredBy string
}

// PayerRequirementEntry 是付款人要求册上列的一行：哪个监管程序核对税费付款时要不要写明付款人，什么时候登的。
type PayerRequirementEntry struct {
	Procedure    domain.CustomsProcedureReference
	Requirement  domain.PayerRequirement
	RegisteredAt time.Time
}

// GateRuleCatalogueRead 是两条门禁规则册的伴生列表读口（ADR-0077 Decision 一/五）：管理台 customs-restrictions 页上列
// 已登的规则，上线向导拿它对门禁目录核两条规则登齐没有。不拓宽 DutyPaymentGateRuleView / WeightDiscrepancyGateRuleView
// 点读口：点读按三维键伺候门禁编排，上列按租户伺候查阅。租户在签名上、limit 非正拒、空册答空列表；查询声明是
// DutyPaymentGateRulePages / WeightDiscrepancyGateRulePages（ADR-0144）。
type GateRuleCatalogueRead interface {
	ListDutyPaymentGateRules(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[DutyPaymentGateRuleEntry], error)
	ListWeightDiscrepancyGateRules(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[WeightDiscrepancyGateRuleEntry], error)
	ListPayerRequirements(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[PayerRequirementEntry], error)
}

// CredentialCatalogueEntry 是监管凭证登记册上列的一行：在册的不可变凭证版本连同登记
// 时间。凭证本体直接用领域对象——身份、签发机构、持有人、程序、有效期两端、次数额度在
// 对象上各有出口，「来源未提供次数额度」与「有额度」的区分也在对象上有格可表（Uses 的
// 第二个返回值），上列不为读面另铸扁平行形状再把那道区分重考一遍。RegisteredAt 是登记
// 这一动作的库时钟，不是凭证的任何业务时间（0014 自注），随行透出让读者分得开「何时
// 登进来」与「何时有效」。
type CredentialCatalogueEntry struct {
	Credential   domain.RegulatoryCredential
	RegisteredAt time.Time
	// OperationEvidence 是登记这一版的操作证据（ADR-0236 决定三），空即这一路不记登记人。随行透出供审计读，不是凭证内容。
	OperationEvidence string
}

// CredentialCatalogueRead 是监管凭证登记册的伴生列表读口（ADR-0077 Decision 一/五）：
// 管理台 customs-cases 页上列凭证册（票 sa-cc/10 裁决：凭证是 UC-CC-003 就绪门禁第 4 道
// 的依据，读签挂在就绪与授权签旁）。不拓宽 CredentialView 点读口：点读按凭证身份伺候
// 适用性判断，上列按租户伺候查阅，两个调用面各答各的问题。按租户上列、不按客户过滤
// ——本口是运营侧查阅面，客户面的隔离句（UC-CC-003：任一客户查询不得获知其他客户的
// 存在）由客户面自己守，这里不代它过滤也不冒充它。租户在签名上、limit 非正拒、空册答
// 空列表；查询声明是 CredentialPages（ADR-0144）。
type CredentialCatalogueRead interface {
	ListCredentials(
		ctx context.Context,
		tenant domain.TenantID,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[CredentialCatalogueEntry], error)
}

// DutyCollaborationCatalogueRead 是税费付款协作事项登记册的伴生列表读口（ADR-0077
// Decision 一/五）：管理台 customs-restrictions 页上列协作事项（票 sa-cc/10 裁决：协作
// 事项随它的消费方付款核对落在门禁两表旁）。直接交回领域对象：义务依据两格（核定税费 /
// 明确无需付款）在对象上以 Duty / NoPayBasis 两个带布尔的出口分得开，第三种「没有结果
// 所以不用付」在类型上没有格——换个扁平行形状就等于给它留出一格。不拓宽
// DutyCollaborationStore 的 FindCollaboration 点读口：点读按（范围，税费引用）伺候核对
// 编排，上列按租户伺候查阅。租户在签名上、limit 非正拒、空册答空列表；查询声明是
// DutyCollaborationPages（ADR-0144）。
type DutyCollaborationCatalogueRead interface {
	ListDutyCollaborations(
		ctx context.Context,
		tenant domain.TenantID, customers customerscope.Visibility,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[domain.DutyPaymentCollaboration], error)
}

// RestrictionCatalogueRead 是监管限制与内部合规限制两册的伴生列表读口：现在谁扣着哪一批货、拦哪几步、凭什么、解没解除。两册
// 各列各的，行直接用领域对象——内部那一种的覆盖项与决定都在对象上，适用性由读者按时点推，不在这里折成一个「已解除」。限制的
// 范围指着申报单元或包裹，按客户收窄同税费两册；内部限制的覆盖项有一项看不见，整条不列。
type RestrictionCatalogueRead interface {
	ListRegulatoryRestrictions(
		ctx context.Context,
		tenant domain.TenantID, customers customerscope.Visibility,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[domain.RegulatoryRestriction], error)
	ListInternalRestrictions(
		ctx context.Context,
		tenant domain.TenantID, customers customerscope.Visibility,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[domain.InternalRestriction], error)
}

// DutyVerificationCatalogueRead 是税费付款核对登记册的伴生列表读口（ADR-0077 Decision
// 一/五）：管理台 customs-restrictions 页上列核对版本。行直接用 DutyVerificationRecord
// ——上列回显的就是登记进去的东西（幂等键含核对版本指纹、三轴核对对象、关联依据），不为
// 读面另铸第二种词形（判据同 ClosureObligationCatalogueEntry 复用 ObligationRegistration）。
// 三轴逐格原值透出、不折总状态（ADR-0137 决定三；CONTEXT「分别表达，不能实现为一组互斥总状态」）；「待关联」是资金事实册上的派生（ExternalFundsFactRegister 注释），不是核对
// 册的列，本口不代算它，也不推任何别的派生。全部版本连同指纹原样上列——迟到事实按新版本
// 追加、不按到达顺序覆盖，哪一版是当前是读者按 VerifiedAt 判读的事。不拓宽
// FindVerification 点读口。租户在签名上、limit 非正拒、空册答空列表；查询声明是 DutyVerificationPages（ADR-0144）。
type DutyVerificationCatalogueRead interface {
	ListDutyVerifications(
		ctx context.Context,
		tenant domain.TenantID, customers customerscope.Visibility,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[DutyVerificationRecord], error)
}
