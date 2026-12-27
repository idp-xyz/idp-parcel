package application

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/customscompliance/ports"
)

// 动作准入判断（ADR-0206）——消费方（运输履约的出发、交出，以及交付）在动作时同步问：这个对象此刻能不能做这一步。
// 请求驱动（ADR-0137 决定二）：只在请求到达时判一次并记下，来源变化不后台重算。判断记录不入队：今天没有订阅者，
// 消费方把答复随自己的事实同笔保存（票 demo-chain-gaps/32），这里的记录只为「当时凭什么这么答」可查、可重放。
//
// 三源各自的读法不在这里另写：监管限制按时点的适用性在 domain.JudgeActionAdmissibilityAt，内部合规限制的在 domain.JudgeInternalApplicability，门禁读数与放行门禁核对
// 共用 assessReleaseGate，放行事实只读 UC-CC-006 收下的那些。本编排只负责按对象解析出的范围把三源盘齐、交领域折。
// 现有 VerifyReleaseGate 与它交出的 gate-verification.recorded 不因本编排改变——准入判断不登门禁核对册，也
// 不替谁发门禁信封。

// ErrUnexpectedActionAdmissionSave 说判断册交回了封闭集合以外的写入结果。
var ErrUnexpectedActionAdmissionSave = errors.New("customs compliance: unexpected action admission save outcome")

// ActionAdmissionOutcome 是一次准入请求的应用处理结果。`判断已形成`与`已有判断`都带判断；读不动说判断根本没
// 形成——它与判断里的「未决」不是一回事：未决是本上下文读齐了三源后如实答「还缺什么」，读不动是没读齐。
type ActionAdmissionOutcome uint8

const (
	ActionAdmissionOutcomeInvalid ActionAdmissionOutcome = iota
	ActionAdmissionJudged
	ActionAdmissionExisting
	ActionAdmissionNotAccepted
	ActionAdmissionUnreadable
)

func (outcome ActionAdmissionOutcome) String() string {
	switch outcome {
	case ActionAdmissionJudged:
		return "JUDGED"
	case ActionAdmissionExisting:
		return "EXISTING"
	case ActionAdmissionNotAccepted:
		return "NOT_ACCEPTED"
	case ActionAdmissionUnreadable:
		return "UNREADABLE"
	default:
		return ""
	}
}

// ActionAdmissionUnreadableReason 指名读不动的是哪一口，运维据此去救哪个依赖。
type ActionAdmissionUnreadableReason uint8

const (
	ActionAdmissionUnreadableReasonNone ActionAdmissionUnreadableReason = iota
	NodeZoneViewUnavailable
	ObjectScopeViewUnavailable
	RestrictionViewUnavailable
	InternalRestrictionViewUnavailable
	AdmissionGateConditionsUnavailable
	AdmissionDutyPaymentRuleUnavailable
	AdmissionDutyVerificationsUnavailable
	AdmissionWeightDiscrepancyRuleUnavailable
	AdmissionDeclarationSubmissionUnavailable
	AdmissionMemberMeasurementUnavailable
	ReleaseOutcomeViewUnavailable
	ActionAdmissionStoreUnavailable
	CaseRequirementDeclarationUnavailable
	JurisdictionCoverageViewUnavailable
	ParcelCountryViewUnavailable
)

func (reason ActionAdmissionUnreadableReason) String() string {
	switch reason {
	case NodeZoneViewUnavailable:
		return "NODE_ZONE_VIEW_UNAVAILABLE"
	case ObjectScopeViewUnavailable:
		return "OBJECT_SCOPE_VIEW_UNAVAILABLE"
	case RestrictionViewUnavailable:
		return "RESTRICTION_VIEW_UNAVAILABLE"
	case InternalRestrictionViewUnavailable:
		return "INTERNAL_RESTRICTION_VIEW_UNAVAILABLE"
	case AdmissionGateConditionsUnavailable:
		return "GATE_CONDITION_VIEW_UNAVAILABLE"
	case AdmissionDutyPaymentRuleUnavailable:
		return "DUTY_PAYMENT_GATE_RULE_VIEW_UNAVAILABLE"
	case AdmissionDutyVerificationsUnavailable:
		return "DUTY_VERIFICATION_VIEW_UNAVAILABLE"
	case AdmissionWeightDiscrepancyRuleUnavailable:
		return "WEIGHT_DISCREPANCY_GATE_RULE_VIEW_UNAVAILABLE"
	case AdmissionDeclarationSubmissionUnavailable:
		return "DECLARATION_SUBMISSION_VIEW_UNAVAILABLE"
	case AdmissionMemberMeasurementUnavailable:
		return "MEMBER_MEASUREMENT_VIEW_UNAVAILABLE"
	case ReleaseOutcomeViewUnavailable:
		return "RELEASE_OUTCOME_VIEW_UNAVAILABLE"
	case ActionAdmissionStoreUnavailable:
		return "ACTION_ADMISSION_STORE_UNAVAILABLE"
	case CaseRequirementDeclarationUnavailable:
		return "CASE_REQUIREMENT_DECLARATION_UNAVAILABLE"
	case JurisdictionCoverageViewUnavailable:
		return "JURISDICTION_COVERAGE_VIEW_UNAVAILABLE"
	case ParcelCountryViewUnavailable:
		return "PARCEL_COUNTRY_VIEW_UNAVAILABLE"
	default:
		return ""
	}
}

// JudgeActionAdmissionCommand 是一次准入请求：租户、对象、动作意图与动作时点。时点是动作发生（或拟发生）的
// 业务时刻，不是请求到达时刻——离线补登的出发按它出发那一刻判。
type JudgeActionAdmissionCommand struct {
	TenantID domain.TenantID
	Object   domain.DeclaredParcelReference
	Intent   domain.ActionIntent
	At       time.Time
}

type JudgeActionAdmissionResult struct {
	outcome     ActionAdmissionOutcome
	reason      ActionAdmissionUnreadableReason
	judgement   domain.ActionAdmissionJudgement
	judgementID string
}

func (result JudgeActionAdmissionResult) Outcome() ActionAdmissionOutcome { return result.outcome }

// UnreadableReason 只在`读不动`时非零。
func (result JudgeActionAdmissionResult) UnreadableReason() ActionAdmissionUnreadableReason {
	return result.reason
}

// Judgement 只在`判断已形成`与`已有判断`上给出。
func (result JudgeActionAdmissionResult) Judgement() (domain.ActionAdmissionJudgement, string, bool) {
	formed := result.outcome == ActionAdmissionJudged || result.outcome == ActionAdmissionExisting
	return result.judgement, result.judgementID, formed
}

func admissionUnreadable(reason ActionAdmissionUnreadableReason) JudgeActionAdmissionResult {
	return JudgeActionAdmissionResult{outcome: ActionAdmissionUnreadable, reason: reason}
}

// JudgeActionAdmissionDeps 是准入编排要问的各口。门禁读口与放行门禁核对同型，生产上接同一批适配器。
type JudgeActionAdmissionDeps struct {
	Zones ports.NodeCustomsZoneView
	// CaseRequirements 答租户登没登过要建案的规则，起讫两端都没登区域、租户也一条区域都没登时才问（领域的
	// TenantCaseRequired）。生产上接建案要求规则册那一只读口。
	CaseRequirements ports.CaseRequirementDeclarationView
	// CaseRules 列登过的建案要求规则：网点在包裹收件国时，拿那一国的进口规则判要不要等进口单（领域的 ImportCaseRequirement）；网点
	// 在寄件国而这一步要离境时，拿那一国的出口规则判是不是声明了不用立（领域的 ExportCaseExemption）。生产上与 CaseRequirements 接
	// 同一本册。
	CaseRules ports.CaseRequirementRuleView
	Scopes    ports.ObjectCustomsScopeView
	// Coverages 答各辖区在动作时点生效的覆盖：对象在案时拿它与这一步所在网点的区域对，辖区外的清关单不读门禁
	// （领域的 ObjectCustomsScope.LocalizeTo）。
	Coverages ports.JurisdictionCoverageInForce
	// ParcelCountries 答对象的寄收两国：一张单的辖区还包括这件包裹在那个方向上的那一国（覆盖名单说不全的海外属地）。
	ParcelCountries ports.ParcelCountryView
	Restrictions    ports.RestrictionScopeView
	// InternalRestrictions 是内部合规限制册的读口，与监管限制册是两本（ADR-0334）；漏接在构造时炸出来，不静默当空册。
	InternalRestrictions ports.InternalRestrictionScopeView
	Conditions           ports.GateConditionView
	DutyRules            ports.DutyPaymentGateRuleView
	DutyVerifications    ports.DutyPaymentStandingView
	WeightRules          ports.WeightDiscrepancyGateRuleView
	Submissions          ports.CurrentDeclarationSubmissionView
	MemberWeights        ports.MemberMeasuredWeightView
	Releases             ports.ReleaseOutcomeView
	Store                ports.ActionAdmissionJudgementStore
	Clock                ports.Clock
}

type JudgeActionAdmissionHandler struct {
	deps JudgeActionAdmissionDeps
}

// NewJudgeActionAdmissionHandler 构造门逐口拒 nil（形照 NewVerifyReleaseGateHandler）：装配疏漏在进程启动时炸出来，
// 不等第一次出发。
func NewJudgeActionAdmissionHandler(deps JudgeActionAdmissionDeps) (*JudgeActionAdmissionHandler, error) {
	for _, dependency := range []struct {
		name    string
		missing bool
	}{
		{"node customs zone view", deps.Zones == nil},
		{"case requirement declaration view", deps.CaseRequirements == nil},
		{"object customs scope view", deps.Scopes == nil},
		{"jurisdiction coverage view", deps.Coverages == nil},
		{"parcel country view", deps.ParcelCountries == nil},
		{"case requirement rule view", deps.CaseRules == nil},
		{"restriction scope view", deps.Restrictions == nil},
		{"internal restriction scope view", deps.InternalRestrictions == nil},
		{"gate condition view", deps.Conditions == nil},
		{"duty payment gate rule view", deps.DutyRules == nil},
		{"current duty verification view", deps.DutyVerifications == nil},
		{"weight discrepancy gate rule view", deps.WeightRules == nil},
		{"current declaration submission view", deps.Submissions == nil},
		{"member measured weight view", deps.MemberWeights == nil},
		{"release outcome view", deps.Releases == nil},
		{"action admission judgement store", deps.Store == nil},
		{"clock", deps.Clock == nil},
	} {
		if dependency.missing {
			return nil, fmt.Errorf("%w: action admission %s", ErrNilDependency, dependency.name)
		}
	}
	return &JudgeActionAdmissionHandler{deps: deps}, nil
}

// Handle 读区域 → 定适用动作（起讫两端都没登时另读租户登没登过区域）→ 解析对象范围 → 盘限制、门禁、放行 → 领域折叠 → 按内容派生标识记下。任何一口读不动
// 都在折叠前停下答`读不动`：半份三源折出的放行是假放行。error 只留给编程错误。
func (handler *JudgeActionAdmissionHandler) Handle(
	ctx context.Context,
	command JudgeActionAdmissionCommand,
) (JudgeActionAdmissionResult, error) {
	if blankTenant(command.TenantID) ||
		strings.TrimSpace(command.Object.String()) == "" ||
		command.Intent.Kind().String() == "" ||
		command.At.IsZero() {
		return JudgeActionAdmissionResult{outcome: ActionAdmissionNotAccepted}, nil
	}
	// 截到微秒再用：判断册与消费方的库都只存到微秒，标识若带着更细的位，消费方读回时点重问就派生出另一个标识
	// （见 ports.ActionAdmissionJudgementID）。区域、限制、放行也按这个值读，判断与它记下的时点是同一刻。
	command.At = command.At.Truncate(time.Microsecond)

	zones := make([]domain.NodeZoneReading, 0, 2)
	for _, node := range command.Intent.ZoneNodes() {
		entry, found, err := handler.deps.Zones.LoadNodeCustomsZone(ctx, command.TenantID, node, command.At)
		if err != nil {
			return admissionUnreadable(NodeZoneViewUnavailable), nil
		}
		reading := domain.NodeZoneReading{Node: node}
		if found {
			reading.Zone, reading.Registered = entry.Zone, true
		}
		zones = append(zones, reading)
	}
	applicability, err := domain.DetermineGuardedActions(command.Intent, zones)
	if err != nil {
		return JudgeActionAdmissionResult{}, err
	}
	// 起讫两端都没登区域时再问一句租户登没登过区域：不在册的对象这一道答未配置还是不列，取决于它（领域判，
	// ADR-0300）。判得出跨区时这一句进不了答复；一端已登时领域从读数自己认得租户登过——这两种问了只多一次读、
	// 多一处读不动。
	tenantZonesInForce := false
	if applicability.CrossZone() == domain.CrossZoneUndetermined &&
		len(applicability.UnregisteredNodes()) == len(command.Intent.ZoneNodes()) {
		tenantZonesInForce, err = handler.deps.Zones.AnyNodeCustomsZoneInForce(ctx, command.TenantID, command.At)
		if err != nil {
			return admissionUnreadable(NodeZoneViewUnavailable), nil
		}
	}
	// 一条区域都没登时再问租户声明过要建案没有：声明过的是跨境租户，没立案的包裹跨区那一道答未配置，不放过。
	tenantCaseRequired := false
	if applicability.CrossZone() == domain.CrossZoneUndetermined &&
		len(applicability.UnregisteredNodes()) == len(command.Intent.ZoneNodes()) && !tenantZonesInForce {
		tenantCaseRequired, err = handler.deps.CaseRequirements.AnyCaseRequiredRule(ctx, command.TenantID)
		if err != nil {
			return admissionUnreadable(CaseRequirementDeclarationUnavailable), nil
		}
	}

	scope, err := handler.deps.Scopes.LoadObjectCustomsScope(ctx, command.TenantID, command.Object)
	if err != nil {
		return admissionUnreadable(ObjectScopeViewUnavailable), nil
	}
	// 这一步所在网点的区域当得成国家码时，才问这件包裹从哪国寄、往哪国收：在案的据此把辖区外的单挪开（LocalizeTo），网点在收件
	// 国的再问那一国的进口要不要建案（ImportCaseRequirement），从寄件国离境而手上没有这一侧的单的，再问那一国的出口是不是声明了
	// 不用立（ExportCaseExemption）。区域当不成国家码时一口都不读——多读一口只多一处读不动，没用这套
	// 登法的租户不该被它挡住。
	at, found := domain.NodeZoneReading{}, false
	for _, reading := range zones {
		if reading.Node == command.Intent.Node() {
			at, found = reading, true
		}
	}
	if !found {
		entry, registered, err := handler.deps.Zones.LoadNodeCustomsZone(ctx, command.TenantID, command.Intent.Node(), command.At)
		if err != nil {
			return admissionUnreadable(NodeZoneViewUnavailable), nil
		}
		at = domain.NodeZoneReading{Node: command.Intent.Node()}
		if registered {
			at.Zone, at.Registered = entry.Zone, true
		}
	}
	importRequired, exportExempt := domain.ImportCaseRequirement{}, domain.ExportCaseExemption{}
	if country, known := at.ZoneCountry(); known {
		parcel, parcelKnown, err := handler.deps.ParcelCountries.LoadParcelCountries(ctx, command.TenantID, command.Object)
		if err != nil {
			return admissionUnreadable(ParcelCountryViewUnavailable), nil
		}
		inBooks := len(scope.Units) > 0 || len(scope.CasesWithoutUnit) > 0
		importing := parcelKnown && parcel.Delivery == country && parcel.Sender != country
		exporting := parcelKnown && parcel.Sender == country && parcel.Delivery != country && applicability.CrossZone() == domain.CrossZoneCrossing
		if inBooks || importing || exporting {
			coverages, err := handler.deps.Coverages.JurisdictionCoveragesInForce(ctx, command.TenantID, command.At)
			if err != nil {
				return admissionUnreadable(JurisdictionCoverageViewUnavailable), nil
			}
			if inBooks {
				scope = scope.LocalizeTo(at, coverages, parcel, parcelKnown)
			}
			exporting = exporting && len(scope.Units) == 0 && len(scope.CasesWithoutUnit) == 0
			if importing || exporting {
				rules, err := handler.deps.CaseRules.ListCaseRequirementRules(ctx, command.TenantID)
				if err != nil {
					return admissionUnreadable(CaseRequirementDeclarationUnavailable), nil
				}
				if importing {
					importRequired = importCaseRequirement(country, rules, coverages)
				} else {
					exportExempt = exportCaseExemption(country, rules, coverages)
				}
			}
		}
	}

	restrictionScopes := []domain.DecisionScopeReference{}
	objectScope, err := domain.NewDecisionScopeReference(command.Object.String())
	if err != nil {
		return JudgeActionAdmissionResult{}, err
	}
	restrictionScopes = append(restrictionScopes, objectScope)
	for _, unit := range scope.Units {
		restrictionScopes = append(restrictionScopes, unit.Scope)
	}
	for _, elsewhere := range scope.Elsewhere {
		if elsewhere.Scope.String() != "" {
			restrictionScopes = append(restrictionScopes, elsewhere.Scope)
		}
	}
	var restrictions []domain.RegulatoryRestriction
	for _, decisionScope := range distinctScopes(restrictionScopes) {
		listed, err := handler.deps.Restrictions.ListByScope(ctx, command.TenantID, decisionScope)
		if err != nil {
			return admissionUnreadable(RestrictionViewUnavailable), nil
		}
		restrictions = append(restrictions, listed...)
	}
	// 内部合规限制册另读一口，读不动指名它自己：不当作无内部限制，也不折成未决（ADR-0334 决定六）。
	var internalRestrictions []domain.InternalRestriction
	for _, decisionScope := range distinctScopes(restrictionScopes) {
		listed, err := handler.deps.InternalRestrictions.ListInternalByScope(ctx, command.TenantID, decisionScope)
		if err != nil {
			return admissionUnreadable(InternalRestrictionViewUnavailable), nil
		}
		internalRestrictions = append(internalRestrictions, listed...)
	}

	gated := applicability.Guarded()
	if applicability.CrossZone() == domain.CrossZoneUndetermined {
		// 跨区待定时也要读跨区那一道：对象带不带跨区的门，决定这一道答未配置还是不列（领域判）。
		gated = append(gated, domain.CrossCustomsMovement)
	}
	sources := releaseGateSources{
		conditions:        handler.deps.Conditions,
		dutyRules:         handler.deps.DutyRules,
		dutyVerifications: handler.deps.DutyVerifications,
		weightRules:       handler.deps.WeightRules,
		submissions:       handler.deps.Submissions,
		memberWeights:     handler.deps.MemberWeights,
	}
	var gates []domain.GateReading
	for _, action := range gated {
		for _, unit := range scope.Units {
			reading, unreadable, err := readGate(ctx, sources, command.TenantID, action, unit)
			if err != nil {
				return JudgeActionAdmissionResult{}, err
			}
			if unreadable != ActionAdmissionUnreadableReasonNone {
				return admissionUnreadable(unreadable), nil
			}
			gates = append(gates, reading)
		}
	}

	var releases []domain.ReleaseReading
	unitScopes := make([]domain.DecisionScopeReference, 0, len(scope.Units))
	for _, unit := range scope.Units {
		unitScopes = append(unitScopes, unit.Scope)
	}
	for _, decisionScope := range distinctScopes(unitScopes) {
		listed, err := handler.deps.Releases.ListReleaseOutcomes(ctx, command.TenantID, decisionScope)
		if err != nil {
			return admissionUnreadable(ReleaseOutcomeViewUnavailable), nil
		}
		releases = append(releases, listed...)
	}

	judgement, err := domain.JudgeActionAdmission(domain.ActionAdmissionInput{
		Object:               command.Object,
		Intent:               command.Intent,
		At:                   command.At,
		Zones:                zones,
		TenantZonesInForce:   tenantZonesInForce,
		TenantCaseRequired:   tenantCaseRequired,
		Scope:                scope,
		ImportCaseRequired:   importRequired,
		ExportCaseExempt:     exportExempt,
		Restrictions:         restrictions,
		InternalRestrictions: internalRestrictions,
		Gates:                gates,
		Releases:             releases,
		JudgedAt:             handler.deps.Clock.Now(),
	})
	if err != nil {
		return JudgeActionAdmissionResult{}, err
	}

	judgementID := ports.ActionAdmissionJudgementID(command.TenantID, judgement)
	saved, err := handler.deps.Store.SaveActionAdmissionJudgement(ctx, command.TenantID, judgementID, judgement)
	if errors.Is(err, ports.ErrActionAdmissionJudgementRejected) {
		return JudgeActionAdmissionResult{}, err
	}
	if err != nil {
		return admissionUnreadable(ActionAdmissionStoreUnavailable), nil
	}
	switch saved {
	case ports.ActionAdmissionSaved:
		return JudgeActionAdmissionResult{outcome: ActionAdmissionJudged, judgement: judgement, judgementID: judgementID}, nil
	case ports.ActionAdmissionAlreadyRecorded:
		judgedAt, found, err := handler.deps.Store.FindActionAdmissionJudgedAt(ctx, command.TenantID, judgementID)
		if err != nil || !found {
			return admissionUnreadable(ActionAdmissionStoreUnavailable), nil
		}
		return JudgeActionAdmissionResult{
			outcome:     ActionAdmissionExisting,
			judgement:   judgement.AsRecordedAt(judgedAt),
			judgementID: judgementID,
		}, nil
	default:
		return JudgeActionAdmissionResult{}, fmt.Errorf("%w: %d", ErrUnexpectedActionAdmissionSave, saved)
	}
}

// readGate 读一个单元在其程序下对一个动作的门禁，把门禁编排的停点译成领域读数；依赖故障译成读不动。认定清单
// 折不出结论也归读不动、指名门禁目录那一口：目录读口交回的认定本该都经领域构造重建过，折不出就是那一口交回了
// 坏行，与放行读口读到坏行同一归法——救它要去查那一口，不是改编排。
func readGate(
	ctx context.Context,
	sources releaseGateSources,
	tenant domain.TenantID,
	action domain.GuardedAction,
	unit domain.UnitScope,
) (domain.GateReading, ActionAdmissionUnreadableReason, error) {
	assessment, err := assessReleaseGate(ctx, sources, tenant, unit.Scope, action, unit.Procedure)
	if err != nil {
		return domain.GateReading{}, ActionAdmissionUnreadableReasonNone, err
	}
	reading := domain.GateReading{Action: action, Scope: unit.Scope, Procedure: unit.Procedure}
	switch assessment.reason {
	case VerifyGateUndecidedReasonNone:
		if assessment.foldRefused {
			return domain.GateReading{}, AdmissionGateConditionsUnavailable, nil
		}
		reading.State = domain.GateReadingFormed
		reading.Conclusion = assessment.conclusion
		reading.Preconditions = assessment.preconditions()
	case GateCatalogNotConfigured:
		reading.State = domain.GateReadingCatalogNotRegistered
	case DutyPaymentGateRuleNotConfigured:
		reading.State = domain.GateReadingDutyRuleNotRegistered
	case DutyPaymentFindingRegisteredBesideRule:
		reading.State = domain.GateReadingDutyFindingBesideRule
	case DutyVerificationAbsent:
		reading.State = domain.GateReadingDutyVerificationAbsent
	case DutyVerificationPending:
		reading.State = domain.GateReadingDutyVerificationPending
	case WeightDiscrepancyGateRuleNotConfigured:
		reading.State = domain.GateReadingWeightRuleNotRegistered
	case WeightDiscrepancyFindingRegisteredBesideRule:
		reading.State = domain.GateReadingWeightFindingBesideRule
	case DeclarationSubmissionAbsent:
		reading.State = domain.GateReadingDeclarationSubmissionAbsent
	case GateMemberMeasurementAbsent:
		reading.State = domain.GateReadingMemberMeasurementAbsent
	case GateMemberMeasurementUndetermined:
		reading.State = domain.GateReadingMemberMeasurementUndetermined
	case GateConditionViewUnavailable:
		return domain.GateReading{}, AdmissionGateConditionsUnavailable, nil
	case DutyPaymentGateRuleViewUnavailable:
		return domain.GateReading{}, AdmissionDutyPaymentRuleUnavailable, nil
	case DutyVerificationViewUnavailable:
		return domain.GateReading{}, AdmissionDutyVerificationsUnavailable, nil
	case WeightDiscrepancyGateRuleViewUnavailable:
		return domain.GateReading{}, AdmissionWeightDiscrepancyRuleUnavailable, nil
	case DeclarationSubmissionViewUnavailable:
		return domain.GateReading{}, AdmissionDeclarationSubmissionUnavailable, nil
	case GateMemberMeasurementViewUnavailable:
		return domain.GateReading{}, AdmissionMemberMeasurementUnavailable, nil
	default:
		return domain.GateReading{}, ActionAdmissionUnreadableReasonNone,
			fmt.Errorf("customs compliance: gate assessment stopped at %s, which the admission judgement does not read", assessment.reason)
	}
	return reading, ActionAdmissionUnreadableReasonNone, nil
}

func distinctScopes(scopes []domain.DecisionScopeReference) []domain.DecisionScopeReference {
	seen := make(map[domain.DecisionScopeReference]bool, len(scopes))
	distinct := make([]domain.DecisionScopeReference, 0, len(scopes))
	for _, scope := range scopes {
		if seen[scope] {
			continue
		}
		seen[scope] = true
		distinct = append(distinct, scope)
	}
	return distinct
}

// importCaseRequirement 挑出某国进口一侧答要建案的规则，收窄法与待建清关单（pendingCaseCandidates.forSide）一致：辖区登了覆盖的，
// 覆盖到这一国才算；没登覆盖的无从排除，照旧算——宁可多等一张单，不放过一道。
func importCaseRequirement(
	country string,
	rules []ports.CaseRequirementRuleEntry,
	coverages map[string]domain.JurisdictionCoverage,
) domain.ImportCaseRequirement {
	required := domain.ImportCaseRequirement{Country: country}
	for _, rule := range rules {
		if rule.Direction != domain.ImportManifest || !rule.Judgment.Required {
			continue
		}
		if coverage, registered := coverages[rule.Jurisdiction.String()]; registered && !coverage.Covers(country) {
			continue
		}
		if !slices.Contains(required.Jurisdictions, rule.Jurisdiction) {
			required.Jurisdictions = append(required.Jurisdictions, rule.Jurisdiction)
		}
	}
	return required
}

// exportCaseExemption 判某国出口一侧是不是声明了不用立清关单：覆盖到这一国的辖区登了答不要求的出口规则，又没有一条管得到这一国
// 的出口规则答要建案。没登覆盖的辖区说不准管不管这一国，两头都往等单那边算：它答要建案的照算，它答不要求的不算声明。
func exportCaseExemption(
	country string,
	rules []ports.CaseRequirementRuleEntry,
	coverages map[string]domain.JurisdictionCoverage,
) domain.ExportCaseExemption {
	exempt := domain.ExportCaseExemption{Country: country}
	for _, rule := range rules {
		if rule.Direction != domain.ExportManifest {
			continue
		}
		coverage, registered := coverages[rule.Jurisdiction.String()]
		if registered && !coverage.Covers(country) {
			continue
		}
		if rule.Judgment.Required {
			return domain.ExportCaseExemption{}
		}
		if registered && !slices.Contains(exempt.Jurisdictions, rule.Jurisdiction) {
			exempt.Jurisdictions = append(exempt.Jurisdictions, rule.Jurisdiction)
		}
	}
	return exempt
}
