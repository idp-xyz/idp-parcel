package application

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/customscompliance/ports"
)

// ErrUnexpectedSubmissionSave 说明提交库交回了封闭集合以外的写入结果。
var ErrUnexpectedSubmissionSave = errors.New("customs compliance: unexpected declaration submission save outcome")

// DeclarationOutcome 是一次提交申报的应用处理结果。`不再就绪`是业务负向结果——答案
// 已知（恢复动作是重新取得就绪），既不是等依赖的`未决`也不是改请求的`未受理`
// （ADR-0029 按恢复动作分格）。
type DeclarationOutcome uint8

const (
	DeclarationOutcomeInvalid DeclarationOutcome = iota
	DeclarationSubmitted
	DeclarationExistingVersion
	DeclarationSourceConflict
	DeclarationNotReady
	DeclarationNotAuthorized
	DeclarationNotAccepted
	DeclarationUndecided
	DeclarationCaseUnknown
	DeclarationUnitConflict
	DeclarationCorrected
	DeclarationPriorMissing
	DeclarationCorrectionUnbased
)

func (outcome DeclarationOutcome) String() string {
	switch outcome {
	case DeclarationSubmitted:
		return "DECLARATION_SUBMITTED"
	case DeclarationExistingVersion:
		return "EXISTING_VERSION"
	case DeclarationSourceConflict:
		return "SOURCE_CONFLICT"
	case DeclarationNotReady:
		return "NOT_READY"
	case DeclarationNotAuthorized:
		return "NOT_AUTHORIZED"
	case DeclarationNotAccepted:
		return "SOURCE_NOT_ACCEPTED"
	case DeclarationUndecided:
		return "DECLARATION_UNDECIDED"
	case DeclarationCaseUnknown:
		return "CASE_UNKNOWN"
	case DeclarationUnitConflict:
		return "UNIT_CONFLICT"
	case DeclarationCorrected:
		return "DECLARATION_CORRECTED"
	case DeclarationPriorMissing:
		return "PRIOR_SUBMISSION_NOT_FOUND"
	case DeclarationCorrectionUnbased:
		return "CORRECTION_TARGET_NOT_CURRENT"
	default:
		return ""
	}
}

// DeclarationUndecidedReason 指名提交停在哪一步等谁。就绪规则与提交授权各占一格——
// 它们是两条实例缝，未配置分别可见（CONTEXT「提交授权与就绪判断分别形成和失效」）。
type DeclarationUndecidedReason uint8

const (
	DeclarationUndecidedReasonNone DeclarationUndecidedReason = iota
	SubmissionStoreUnavailable
	ReadinessUnavailable
	ReadinessUnconfigured
	AuthorityUnavailable
	AuthorityUnconfigured
	VersionIdentityUnavailable
	CaseAuthorityUnavailable
	UnitStoreUnavailable
	FollowUpStoreUnavailable
	// MemberMeasurementUndetermined：复测后多条而租户没采用形态、发生时间并列，或包裹关联多件作业实物。不挑一条，也不当成没有。
	MemberMeasurementUndetermined
	// MemberMeasurementUnavailable：实测读口报错。与定不下分开，恢复动作是稍后重试，不是去改采用形态。
	MemberMeasurementUnavailable
)

func (reason DeclarationUndecidedReason) String() string {
	switch reason {
	case SubmissionStoreUnavailable:
		return "SUBMISSION_STORE_UNAVAILABLE"
	case ReadinessUnavailable:
		return "READINESS_UNAVAILABLE"
	case ReadinessUnconfigured:
		return "READINESS_UNCONFIGURED"
	case AuthorityUnavailable:
		return "AUTHORITY_UNAVAILABLE"
	case AuthorityUnconfigured:
		return "AUTHORITY_UNCONFIGURED"
	case VersionIdentityUnavailable:
		return "VERSION_IDENTITY_UNAVAILABLE"
	case CaseAuthorityUnavailable:
		return "CASE_LOOKUP_UNAVAILABLE"
	case UnitStoreUnavailable:
		return "UNIT_STORE_UNAVAILABLE"
	case FollowUpStoreUnavailable:
		return "FOLLOW_UP_STORE_UNAVAILABLE"
	case MemberMeasurementUndetermined:
		return "MEMBER_MEASUREMENT_UNDETERMINED"
	case MemberMeasurementUnavailable:
		return "MEMBER_MEASUREMENT_UNAVAILABLE"
	default:
		return ""
	}
}

// SubmitDeclarationCommand 携带一次提交申报的全部输入：单元与组成、所属案件、资料/
// 角色快照引用、发送目标与首次尝试的已知结果。案件维必填（ADR-0073 决定五）：案件
// 先于申报存在，提交前按标识反查核存在——不核等于让调用方随手填一个字符串。
//
// 首次尝试的结果是`已登记待发送`时 SentAt 必须为零值：发送还没发生（ADR-0227 决定四）。运营命令面只走这一格。
type SubmitDeclarationCommand struct {
	TenantID      domain.TenantID
	UnitID        string
	CaseID        string
	Procedure     string
	Members       []string
	Dossier       string
	Roles         string
	Target        string
	InitialResult domain.AttemptResult
	SentAt        time.Time
	// Replaces 是这一批换掉的那一批，可空：撤销了就绪或授权、又没递出去的批次再也递不出去，它的货换一个批次重报。
	Replaces string
}

type SubmitDeclarationResult struct {
	outcome      DeclarationOutcome
	reason       DeclarationUndecidedReason
	record       ports.DeclarationSubmissionRecord
	hasRecord    bool
	continuation string
	handoff      string
	// cause 与 field 只随`未受理`：哪一格不成立、为什么，给提交的人改单用。管理台原样示出，不据此分支。
	cause string
	field string
}

func (result SubmitDeclarationResult) Cause() string { return result.cause }
func (result SubmitDeclarationResult) Field() string { return result.field }

func declarationNotAccepted(cause, field string) SubmitDeclarationResult {
	return SubmitDeclarationResult{outcome: DeclarationNotAccepted, cause: cause, field: field}
}

// fieldRefusal 是受理时某一格不成立的那句话：field 取线格式上的字段名，没有对应的格时留空。
type fieldRefusal struct{ cause, field string }

func (refusal fieldRefusal) Error() string { return refusal.cause }

// refusalOf 取出 err 里的那一格；err 不是 fieldRefusal 时只给 fallback 那句。
func refusalOf(err error, fallback string) fieldRefusal {
	var refusal fieldRefusal
	if errors.As(err, &refusal) {
		return refusal
	}
	return fieldRefusal{cause: fallback}
}

func (result SubmitDeclarationResult) Outcome() DeclarationOutcome {
	return result.outcome
}

// UndecidedReason 只在`未决`时非零。
func (result SubmitDeclarationResult) UndecidedReason() DeclarationUndecidedReason {
	return result.reason
}

func (result SubmitDeclarationResult) Record() (ports.DeclarationSubmissionRecord, bool) {
	return result.record, result.hasRecord
}

func (result SubmitDeclarationResult) ContinuationReference() string {
	return result.continuation
}

// SubmissionHandoffReference 非空说明版本已固定但意图还没交出去，重放会重发同一份。
func (result SubmitDeclarationResult) SubmissionHandoffReference() string {
	return result.handoff
}

type SubmitDeclarationDeps struct {
	Submissions  ports.DeclarationSubmissionStore
	Cases        ports.CustomsCaseStore
	Units        ports.DeclarationUnitStore
	Readiness    ports.ReadinessView
	Authority    ports.SubmissionAuthorityView
	Versions     ports.DeclarationVersionFactory
	Downstream   ports.DeclarationSubmissionHandoff
	Clock        ports.Clock
	Measurements ports.MemberMeasuredWeightView
	// Replacements、SendFacts 与 Lock 只在换掉一批时用：核那一批换过没有、递出去没有，核的时候不让它同时被递出去。
	Replacements ports.DeclarationUnitReplacements
	SendFacts    ports.SubmissionSendFactStore
	Lock         ports.SubmissionSendLock
}

type SubmitDeclarationHandler struct {
	deps SubmitDeclarationDeps
}

func NewSubmitDeclarationHandler(deps SubmitDeclarationDeps) (*SubmitDeclarationHandler, error) {
	switch {
	case deps.Submissions == nil:
		return nil, fmt.Errorf("%w: declaration submission store", ErrNilDependency)
	case deps.Cases == nil:
		return nil, fmt.Errorf("%w: declaration submission cases", ErrNilDependency)
	case deps.Units == nil:
		return nil, fmt.Errorf("%w: declaration submission units", ErrNilDependency)
	case deps.Readiness == nil:
		return nil, fmt.Errorf("%w: declaration submission readiness", ErrNilDependency)
	case deps.Authority == nil:
		return nil, fmt.Errorf("%w: declaration submission authority", ErrNilDependency)
	case deps.Versions == nil:
		return nil, fmt.Errorf("%w: declaration submission versions", ErrNilDependency)
	case deps.Downstream == nil:
		return nil, fmt.Errorf("%w: declaration submission handoff", ErrNilDependency)
	case deps.Clock == nil:
		return nil, fmt.Errorf("%w: declaration submission clock", ErrNilDependency)
	case deps.Measurements == nil:
		// 缺了读口不能当成「都没称过」：没称过与读不动是两种答复。
		return nil, fmt.Errorf("%w: declaration submission member measurements", ErrNilDependency)
	case deps.Replacements == nil:
		return nil, fmt.Errorf("%w: declaration submission unit replacements", ErrNilDependency)
	case deps.SendFacts == nil:
		return nil, fmt.Errorf("%w: declaration submission send facts", ErrNilDependency)
	case deps.Lock == nil:
		return nil, fmt.Errorf("%w: declaration submission send lock", ErrNilDependency)
	}
	return &SubmitDeclarationHandler{deps: deps}, nil
}

// Handle 把一个申报单元推进到不可覆盖的提交版本：受理（单元+案件+资料/角色快照）→
// 幂等/冲突按内容指纹分界（重放返原版本不重形成，CONTEXT「首次实际对外发送前都必须形成不可覆盖的提交版本」；重放的案件一致性对单元
// 本体核）→ 案件反查核存在（悬空引用拒绝，ADR-0073 决定五）→ 就绪读口（未配置→
// 未决；不再就绪→业务负向）→ 提交授权（与就绪分开，CONTEXT「提交授权与就绪判断分别形成和失效」）→
// 单元本体落册（同键异身份→冲突，ADR-0073 决定一/二）→ FixSubmissionVersion+
// InitialAttempt → 原子提交 → 发布意图（载荷带案件维）。
func (handler *SubmitDeclarationHandler) Handle(
	ctx context.Context,
	command SubmitDeclarationCommand,
) (SubmitDeclarationResult, error) {
	unit, err := formUnit(command)
	if err != nil {
		refusal := refusalOf(err, "申报单元形成不了。")
		return declarationNotAccepted(refusal.cause, refusal.field), nil
	}
	dossier, err := domain.NewDossierSnapshotReference(command.Dossier)
	if err != nil {
		return declarationNotAccepted("申报资料快照没填。", "dossier"), nil
	}
	roles, err := domain.NewRoleSnapshotReference(command.Roles)
	if err != nil {
		return declarationNotAccepted("角色快照没填。", "roles"), nil
	}
	// 首次尝试的结果与发送时间先在受理处配对（domain.AttemptSendTimeMatches）：等到成版那一步才拒，单元行已经落了。
	if strings.TrimSpace(command.TenantID.String()) == "" {
		return declarationNotAccepted("没有租户。", ""), nil
	}
	if strings.TrimSpace(command.Target) == "" {
		return declarationNotAccepted("发送目标没填。", "target"), nil
	}
	if !domain.AttemptSendTimeMatches(command.InitialResult, command.SentAt) {
		return declarationNotAccepted("首次尝试的结果与发送时间对不上：已登记待发送不带发送时间，其余结果必须带。", ""), nil
	}

	key := ports.DeclarationSubmissionKey{
		TenantID:  command.TenantID,
		Unit:      unit.ID(),
		Procedure: unit.Procedure(),
	}
	_, digest, err := domain.CanonicalizeDeclarationPayload(command.Procedure, command.Dossier, command.Roles, command.Members)
	if err != nil {
		return SubmitDeclarationResult{}, err
	}
	existing, found, err := handler.deps.Submissions.FindByKey(ctx, key)
	if err != nil {
		return submissionStoreUndecided(command.UnitID), nil
	}
	if found {
		switch domain.CompareStoredDigest(existing.ContentDigest, digest, unversionedDeclarationDigest(command)) {
		case domain.DifferentPayload:
			// 同一逻辑申报目标携带不同组成或快照：已固定版本不可覆盖，不在这里顶替。
			// 保留单元身份的修订走原案内更正/补充（CorrectDeclarationHandler，要先有
			// 已形成的后续动作目标）；不保留身份的走撤销重报（新逻辑申报目标）。
			return SubmitDeclarationResult{outcome: DeclarationSourceConflict}, nil
		case domain.UnknownPayloadShape:
			return submissionStoreUndecided(command.UnitID), nil
		}
		// 重复提交：返回原版本，不重复形成（CONTEXT「首次实际对外发送前都必须形成不可覆盖的提交版本」）。内容指纹不含案件维（案件属
		// 单元身份不属提交内容），重放的案件一致性对单元本体核——同单元换案件不是
		// 重放，是撞上「案件维成立即定」（ADR-0073 决定二）。
		stored, unitFound, err := handler.deps.Units.FindByID(ctx, command.TenantID, unit.ID())
		if err != nil {
			return unitStoreUndecided(command.UnitID), nil
		}
		if !unitFound {
			// 提交在册而单元本体缺行是坏状态：Save 把单元钉在提交之前，缺行不该可见。
			return unitStoreUndecided(command.UnitID), nil
		}
		if !sameUnitIdentity(stored, unit) {
			return SubmitDeclarationResult{outcome: DeclarationUnitConflict}, nil
		}
		return handler.existingResult(ctx, existing, stored.Case()), nil
	}

	// 案件先于申报存在（ADR-0073 决定五）：按铸造标识反查核在册，悬空引用在入库前
	// 拒绝——建案后重来，不是重试能消化的未决。
	if _, caseFound, err := handler.deps.Cases.FindByID(ctx, command.TenantID, unit.Case()); err != nil {
		return SubmitDeclarationResult{outcome: DeclarationUndecided, reason: CaseAuthorityUnavailable,
			continuation: declarationContinuation("CASE_LOOKUP_UNAVAILABLE", command.UnitID)}, nil
	} else if !caseFound {
		return SubmitDeclarationResult{outcome: DeclarationCaseUnknown}, nil
	}
	if replaced, has := unit.Replaces(); has {
		if answer, stop := handler.checkReplaced(ctx, command.TenantID, unit, replaced); stop {
			return answer, nil
		}
	}

	readiness, configured, err := handler.deps.Readiness.LoadReadiness(ctx, command.TenantID, unit.ID())
	if err != nil {
		return SubmitDeclarationResult{outcome: DeclarationUndecided, reason: ReadinessUnavailable,
			continuation: declarationContinuation("READINESS_UNAVAILABLE", command.UnitID)}, nil
	}
	if !configured {
		// 就绪规则/资格目录是实例半边：未配置停在未决，不默认就绪。
		return SubmitDeclarationResult{outcome: DeclarationUndecided, reason: ReadinessUnconfigured,
			continuation: declarationContinuation("READINESS_UNCONFIGURED", command.UnitID)}, nil
	}
	if !readiness.Effective() {
		// 不再就绪：原判断保留但不得继续支持实际提交——业务负向，重新取得就绪再来。
		return SubmitDeclarationResult{outcome: DeclarationNotReady}, nil
	}

	authorization, granted, err := handler.deps.Authority.LoadSubmissionAuthority(ctx, command.TenantID, unit.ID())
	if err != nil {
		return SubmitDeclarationResult{outcome: DeclarationUndecided, reason: AuthorityUnavailable,
			continuation: declarationContinuation("AUTHORITY_UNAVAILABLE", command.UnitID)}, nil
	}
	if !granted {
		// 授权与就绪分别形成和失效：就绪在场也顶替不了授权（CONTEXT「提交授权与就绪判断分别形成和失效」）。
		return SubmitDeclarationResult{outcome: DeclarationUndecided, reason: AuthorityUnconfigured,
			continuation: declarationContinuation("AUTHORITY_UNCONFIGURED", command.UnitID)}, nil
	}
	if !authorization.Effective() {
		// 授权已失效：原授予保留但不得继续支持实际提交——业务负向，重新取得授权再来
		//（与不再就绪平行的另一条轨，恢复动作提示不再错成「等实例参数」）。
		return SubmitDeclarationResult{outcome: DeclarationNotAuthorized}, nil
	}

	// 就绪与授权都过了才读实测。答未决时还没有单元行，也还没有消耗版本号。
	// 已有版本的重放在内容指纹那一步就返回了，不会因为后来复测把已固定的毛重改掉。
	weights, undecided, stop := loadMemberMeasuredWeights(ctx, handler.deps.Measurements, command.TenantID, unit)
	if stop {
		return undecided, nil
	}

	// 单元本体先于版本落册（ADR-0073 决定一/二）：同键已在册就读回比对——同一单元
	// 换案件、换程序或换组成都是身份冲突，绝不顶替；输给身份竞争的请求不再消耗版本
	// 标识。单元行落了而后续步骤失败只留下一个已形成的单元（CONTEXT：进行中可以形成
	// 一个或多个申报单元），重试自然续上。
	saved, err := handler.deps.Units.Save(ctx, command.TenantID, unit, handler.deps.Clock.Now())
	if err != nil {
		return unitStoreUndecided(command.UnitID), nil
	}
	if saved == ports.DeclarationUnitAlreadyRecorded {
		stored, unitFound, err := handler.deps.Units.FindByID(ctx, command.TenantID, unit.ID())
		if err != nil || !unitFound {
			return unitStoreUndecided(command.UnitID), nil
		}
		if !sameUnitIdentity(stored, unit) {
			return SubmitDeclarationResult{outcome: DeclarationUnitConflict}, nil
		}
	}

	versionID, err := handler.deps.Versions.NextSubmissionVersion(ctx)
	if err != nil {
		return SubmitDeclarationResult{outcome: DeclarationUndecided, reason: VersionIdentityUnavailable,
			continuation: declarationContinuation("VERSION_IDENTITY_UNAVAILABLE", command.UnitID)}, nil
	}
	version, err := domain.FixSubmissionVersion(domain.CustomsSubmissionVersionSpec{
		ID:            versionID,
		Unit:          unit,
		Dossier:       dossier,
		Roles:         roles,
		Readiness:     readiness,
		Authorization: authorization,
		FixedAt:       handler.deps.Clock.Now(),
		MemberWeights: weights,
	})
	if err != nil {
		// 就绪与授权上面已核过；走到这里是组成与实测毛重配不上（非成员、重复或缺测）这一类快照不成立。
		return declarationNotAccepted("提交版本形成不了：组成与它们的实测毛重配不上。", "members"), nil
	}
	attempt, err := domain.InitialAttempt(version, command.Target, command.InitialResult, command.SentAt)
	if err != nil {
		return declarationNotAccepted("首次发送尝试形成不了：发送目标或尝试结果不成立。", "target"), nil
	}

	return handler.commit(ctx, ports.DeclarationSubmissionRecord{
		Key:           key,
		ContentDigest: digest,
		Version:       version,
		Attempt:       attempt,
		RecordedAt:    handler.deps.Clock.Now(),
	}, unit.Case())
}

// formUnit 拒的时候交回 fieldRefusal，指出是哪一格。
func formUnit(command SubmitDeclarationCommand) (domain.DeclarationUnit, error) {
	unitID, err := domain.NewDeclarationUnitID(command.UnitID)
	if err != nil {
		return domain.DeclarationUnit{}, fieldRefusal{cause: "申报单元标识没填。", field: "unitId"}
	}
	customsCase, err := domain.NewCustomsCaseID(command.CaseID)
	if err != nil {
		return domain.DeclarationUnit{}, fieldRefusal{cause: "关务案件标识没填。", field: "caseId"}
	}
	procedure, err := domain.NewCustomsProcedureReference(command.Procedure)
	if err != nil {
		return domain.DeclarationUnit{}, fieldRefusal{cause: "监管程序没填。", field: "procedure"}
	}
	if len(command.Members) == 0 {
		return domain.DeclarationUnit{}, fieldRefusal{cause: "申报单元至少要有一件包裹。", field: "members"}
	}
	members := make([]domain.DeclaredParcelReference, 0, len(command.Members))
	for _, raw := range command.Members {
		member, err := domain.NewDeclaredParcelReference(raw)
		if err != nil {
			return domain.DeclarationUnit{}, fieldRefusal{cause: "组成里有一件包裹的引用是空的。", field: "members"}
		}
		members = append(members, member)
	}
	unit, err := domain.FormDeclarationUnit(unitID, customsCase, procedure, members)
	if err != nil {
		// 各格都单独核过了，剩下的只有同一件包裹列了两次。
		return domain.DeclarationUnit{}, fieldRefusal{cause: "组成里同一件包裹列了两次。", field: "members"}
	}
	if command.Replaces == "" {
		return unit, nil
	}
	replaced, err := domain.NewDeclarationUnitID(command.Replaces)
	if err != nil {
		return domain.DeclarationUnit{}, fieldRefusal{cause: "要换掉的那一批是空白的：不换就不填。", field: "replacesUnit"}
	}
	if unit, err = unit.Replacing(replaced); err != nil {
		return domain.DeclarationUnit{}, fieldRefusal{cause: "一批换不掉它自己：重报要用新的批次号。", field: "replacesUnit"}
	}
	return unit, nil
}

// checkReplaced 核要换掉的那一批换不换得：同一张清关单上的、撤销过就绪或授权的、没递出去的、还没被别的批次换掉的。递出去了的海关已经
// 收到，换一个批次再报就是同一批货报两次。第二个返回值为真就停在这里，答第一个。
func (handler *SubmitDeclarationHandler) checkReplaced(
	ctx context.Context,
	tenant domain.TenantID,
	unit domain.DeclarationUnit,
	replaced domain.DeclarationUnitID,
) (SubmitDeclarationResult, bool) {
	refuse := func(cause string) (SubmitDeclarationResult, bool) {
		return declarationNotAccepted(cause, "replacesUnit"), true
	}
	stored, found, err := handler.deps.Units.FindByID(ctx, tenant, replaced)
	switch {
	case err != nil:
		return unitStoreUndecided(unit.ID().String()), true
	case !found:
		return refuse("要换掉的那一批不在册。")
	case stored.Case() != unit.Case():
		return refuse("要换掉的那一批不是这张清关单上的。")
	}
	record, submitted, err := handler.deps.Submissions.FindByKey(ctx, ports.DeclarationSubmissionKey{
		TenantID: tenant, Unit: replaced, Procedure: stored.Procedure(),
	})
	if err != nil {
		return submissionStoreUndecided(unit.ID().String()), true
	}
	if submitted {
		if err := handler.deps.Lock.LockSubmissionSend(ctx, tenant, record.Version.ID()); err != nil {
			return submissionStoreUndecided(unit.ID().String()), true
		}
		_, sent, err := handler.deps.SendFacts.FindSendFact(ctx, tenant, record.Version.ID(), record.Attempt.Sequence())
		if err != nil {
			return submissionStoreUndecided(unit.ID().String()), true
		}
		if sent || record.Attempt.Result() != domain.AttemptRegisteredPendingSend {
			return refuse("那一批已经递给海关了，不能换一个批次再报一次。")
		}
	}
	// 取了锁再看有没有被换掉：两个人同时拿两个新批次换同一批，后到的那个要看得见先到的。
	if replacement, already, err := handler.deps.Replacements.FindReplacementOf(ctx, tenant, replaced); err != nil {
		return unitStoreUndecided(unit.ID().String()), true
	} else if already && replacement != unit.ID() {
		return refuse("那一批已经换成 " + replacement.String() + " 了。")
	}
	lapsed, err := unitLapsed(ctx, handler.deps.Readiness, handler.deps.Authority, tenant, replaced)
	if err != nil {
		return SubmitDeclarationResult{outcome: DeclarationUndecided, reason: ReadinessUnavailable,
			continuation: declarationContinuation("READINESS_UNAVAILABLE", unit.ID().String())}, true
	}
	if !lapsed {
		return refuse("那一批还有效，照它递就行；要重报先撤销它。")
	}
	return SubmitDeclarationResult{}, false
}

// sameUnitIdentity 比较单元身份内容：案件、程序、替代了谁与组成集合。组成按排序比——形成顺序
// 不构成不同的组成（与提交内容指纹同一口径）；形成时刻是记录事实不是身份内容，不比。
func sameUnitIdentity(stored, formed domain.DeclarationUnit) bool {
	if stored.Case() != formed.Case() || stored.Procedure() != formed.Procedure() {
		return false
	}
	storedReplaces, _ := stored.Replaces()
	formedReplaces, _ := formed.Replaces()
	if storedReplaces != formedReplaces {
		return false
	}
	storedMembers := memberStrings(stored)
	formedMembers := memberStrings(formed)
	if len(storedMembers) != len(formedMembers) {
		return false
	}
	for index := range storedMembers {
		if storedMembers[index] != formedMembers[index] {
			return false
		}
	}
	return true
}

func memberStrings(unit domain.DeclarationUnit) []string {
	members := make([]string, 0, len(unit.Members()))
	for _, member := range unit.Members() {
		members = append(members, member.String())
	}
	sort.Strings(members)
	return members
}

func submissionStoreUndecided(unitID string) SubmitDeclarationResult {
	return SubmitDeclarationResult{
		outcome:      DeclarationUndecided,
		reason:       SubmissionStoreUnavailable,
		continuation: declarationContinuation("SUBMISSION_STORE_UNAVAILABLE", unitID),
	}
}

func unitStoreUndecided(unitID string) SubmitDeclarationResult {
	return SubmitDeclarationResult{
		outcome:      DeclarationUndecided,
		reason:       UnitStoreUnavailable,
		continuation: declarationContinuation("UNIT_STORE_UNAVAILABLE", unitID),
	}
}

// commit 提交记录并交发布意图；并发下另一方先提交时读回赢家。赢家与本请求同键即
// 同单元，单元的案件维已在前一步核过一致，意图照用它。
func (handler *SubmitDeclarationHandler) commit(
	ctx context.Context,
	record ports.DeclarationSubmissionRecord,
	customsCase domain.CustomsCaseID,
) (SubmitDeclarationResult, error) {
	saved, err := handler.deps.Submissions.Save(ctx, record)
	if err != nil {
		return submissionStoreUndecided(record.Key.Unit.String()), nil
	}
	switch saved {
	case ports.DeclarationSubmissionSaved:
		result := SubmitDeclarationResult{outcome: DeclarationSubmitted, record: record, hasRecord: true}
		result.handoff = handler.handOff(ctx, record, customsCase)
		return result, nil
	case ports.DeclarationSubmissionAlreadyRecorded:
		winner, found, err := handler.deps.Submissions.FindByKey(ctx, record.Key)
		if err != nil || !found {
			return submissionStoreUndecided(record.Key.Unit.String()), nil
		}
		return handler.existingResult(ctx, winner, customsCase), nil
	default:
		return SubmitDeclarationResult{}, fmt.Errorf("%w: %d", ErrUnexpectedSubmissionSave, saved)
	}
}

// existingResult 按已有记录作答并重发同一份意图。
func (handler *SubmitDeclarationHandler) existingResult(
	ctx context.Context,
	record ports.DeclarationSubmissionRecord,
	customsCase domain.CustomsCaseID,
) SubmitDeclarationResult {
	return SubmitDeclarationResult{
		outcome:   DeclarationExistingVersion,
		record:    record,
		hasRecord: true,
		handoff:   handler.handOff(ctx, record, customsCase),
	}
}

// handOff 交发布意图。投递失败不翻结果，留续办引用重放时重发同一份。
func (handler *SubmitDeclarationHandler) handOff(
	ctx context.Context,
	record ports.DeclarationSubmissionRecord,
	customsCase domain.CustomsCaseID,
) string {
	intent := ports.DeclarationSubmissionHandoffIntent{Record: record, Case: customsCase}
	if err := handler.deps.Downstream.HandOffDeclarationSubmission(ctx, intent); err == nil {
		return ""
	}
	return declarationContinuation("DECLARATION_SUBMISSION_HANDOFF", record.Key.TenantID.String(), record.Key.Unit.String())
}

func declarationContinuation(parts ...string) string {
	digest := sha256.Sum256([]byte(strings.Join(parts, "\x00")))
	return "CONT-" + hex.EncodeToString(digest[:8])
}
