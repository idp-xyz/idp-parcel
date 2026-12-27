package domain

import (
	"errors"
	"fmt"
	"slices"
	"sort"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/refdata"
)

// 本文件是「动作准入判断」的领域折叠（ADR-0206）：对一个对象、一次动作意图、一个动作时点，逐适用动作把
// 三源——限制（监管限制与内部合规限制两本册，ADR-0241、ADR-0334）、放行门禁核对、外部放行结果——折成封闭答复。
// 三源各自的判断仍在各自那里（监管限制适用性在 regulatory_restriction.go，内部合规限制适用性在
// internal_compliance_restriction.go，门禁结论在 duty_release.go 的 FoldGateConclusion，放行结果由 UC-CC-006
// 接收）；这里只决定三者怎么合在一起说「这一步能不能走」，不重算任何一源。

var (
	ErrInvalidAdmissionInput = errors.New("customs compliance: invalid action admission input")
	ErrGateReadingMissing    = errors.New("customs compliance: a declaration scope has no gate reading for an applicable action")
)

// AdmissionAnswer 是动作准入判断的封闭五格。取值次序即折叠时的压制次序（大者压小者）：阻断压过一切——
// 外部放行不自动解除限制（监管限制要一份引用已接受监管结果的解除，内部合规限制要责任来源的解除决定）、门禁满足不答放行；未配置压过未决——缺配置的那一格重投不会自己好，要人去配；
// 未决压过放行——还缺东西就不能说能走；放行压过不受门禁——有一道门过了，就不是「本就没有门」。
type AdmissionAnswer uint8

const (
	AdmissionAnswerInvalid AdmissionAnswer = iota
	AdmissionNotGuarded
	AdmissionAdmitted
	AdmissionUndecided
	AdmissionNotConfigured
	AdmissionBlocked
)

func (answer AdmissionAnswer) valid() bool {
	return slices.Contains(AdmissionAnswers(), answer)
}

// AdmissionAnswers 交出封闭五格的全集，按压制次序排（轻在前、阻断在末）。valid 与读面按 Admits 挑格都从这里取，不按常量的
// 次序数区间——将来插一格进来，区间就会悄悄多算或少算；读面挑同一刻最重的一份也按这里的次序。
func AdmissionAnswers() []AdmissionAnswer {
	return []AdmissionAnswer{AdmissionNotGuarded, AdmissionAdmitted, AdmissionUndecided, AdmissionNotConfigured, AdmissionBlocked}
}

// Admits 答这一格是否让动作过门：放行与不受门禁过；未决、未配置、阻断都不过——压制次序里未决及以上都是「还不能走」，
// 差的只是缺东西、缺配置还是被挡。运营查阅「卡关」的对象按这一格判，不另立一张词表。
func (answer AdmissionAnswer) Admits() bool {
	return answer == AdmissionNotGuarded || answer == AdmissionAdmitted
}

func (answer AdmissionAnswer) String() string {
	switch answer {
	case AdmissionNotGuarded:
		return "NOT_GUARDED"
	case AdmissionAdmitted:
		return "ADMITTED"
	case AdmissionUndecided:
		return "UNDECIDED"
	case AdmissionNotConfigured:
		return "NOT_CONFIGURED"
	case AdmissionBlocked:
		return "BLOCKED"
	default:
		return ""
	}
}

// AdmissionCause 是一条答复依据的种类。每种依据只属于一格答复（Answer）：答复由依据推出，不另存一份可与
// 依据对不上的结论。
type AdmissionCause uint8

const (
	AdmissionCauseInvalid AdmissionCause = iota

	// 不受门禁
	CauseGateNotApplicable
	CauseOutsideCustomsBooks
	// CauseOutsideCaseJurisdiction 是这张清关单的辖区覆盖不到这一步所在的网点（见 ObjectCustomsScope.LocalizeTo）。
	CauseOutsideCaseJurisdiction
	// CauseExportCaseNotRequired 是寄件国的出口声明了不用立清关单（见 ExportCaseExemption）：离境那一道没有单可等。
	CauseExportCaseNotRequired

	// 放行
	CauseReleasedInFull

	// 未决
	CauseCustomsScopeUnresolved
	CauseDeclarationUnitNotFormed
	CauseDutyVerificationAbsent
	CauseDutyVerificationPending
	CauseDeclarationSubmissionAbsent
	CauseMemberMeasurementAbsent
	CauseMemberMeasurementUndetermined
	CauseReleasePartialOnly
	CauseReleaseConditionalOnly
	CauseGateReleaseDiscrepancy
	// 内部合规限制的覆盖项在动作时点待确认或冲突：来源如实写下的业务状态，不阻断也不放行；续办不同（去确认来源，或去裁冲突），
	// 所以是两种依据（ADR-0334 决定四）。
	CauseInternalRestrictionUnconfirmed
	CauseInternalRestrictionConflicting
	// CauseImportCaseNotEstablished 是包裹已在收件国境内、那一国的进口答要建案，它却还不在那一侧的任何清关单里（见
	// ImportCaseRequirement）：进口国海关放行要凭进口申报，没立单就没有可等的放行。续办是去建单，不是去配置。
	CauseImportCaseNotEstablished

	// 未配置
	CauseNodeZoneNotRegistered
	CauseGateCatalogNotRegistered
	CauseDutyPaymentRuleNotRegistered
	CauseDutyPaymentFindingBesideRule
	CauseWeightDiscrepancyRuleNotRegistered
	CauseWeightDiscrepancyFindingBesideRule

	// 阻断
	// CauseRestrictionInForce 沿用旧词，专指监管限制：已记下的判断与消费方留存的依据字串不换标识（ADR-0334 决定四）。
	CauseRestrictionInForce
	CauseInternalRestrictionInForce
	CauseGateUnmet
	CauseGatePartiallyMet
	CauseGateConflicting
	CauseReleaseNotReceived
)

// Answer 是这种依据所属的那一格。
func (cause AdmissionCause) Answer() AdmissionAnswer {
	switch cause {
	case CauseGateNotApplicable, CauseOutsideCustomsBooks, CauseOutsideCaseJurisdiction, CauseExportCaseNotRequired:
		return AdmissionNotGuarded
	case CauseReleasedInFull:
		return AdmissionAdmitted
	case CauseCustomsScopeUnresolved, CauseDeclarationUnitNotFormed,
		CauseDutyVerificationAbsent, CauseDutyVerificationPending,
		CauseDeclarationSubmissionAbsent, CauseMemberMeasurementAbsent, CauseMemberMeasurementUndetermined,
		CauseReleasePartialOnly, CauseReleaseConditionalOnly, CauseGateReleaseDiscrepancy,
		CauseInternalRestrictionUnconfirmed, CauseInternalRestrictionConflicting, CauseImportCaseNotEstablished:
		return AdmissionUndecided
	case CauseNodeZoneNotRegistered, CauseGateCatalogNotRegistered,
		CauseDutyPaymentRuleNotRegistered, CauseDutyPaymentFindingBesideRule,
		CauseWeightDiscrepancyRuleNotRegistered, CauseWeightDiscrepancyFindingBesideRule:
		return AdmissionNotConfigured
	case CauseRestrictionInForce, CauseInternalRestrictionInForce, CauseGateUnmet, CauseGatePartiallyMet,
		CauseGateConflicting, CauseReleaseNotReceived:
		return AdmissionBlocked
	default:
		return AdmissionAnswerInvalid
	}
}

func (cause AdmissionCause) String() string {
	switch cause {
	case CauseGateNotApplicable:
		return "GATE_NOT_APPLICABLE"
	case CauseOutsideCustomsBooks:
		return "OUTSIDE_CUSTOMS_BOOKS"
	case CauseOutsideCaseJurisdiction:
		return "OUTSIDE_CASE_JURISDICTION"
	case CauseExportCaseNotRequired:
		return "EXPORT_CASE_NOT_REQUIRED"
	case CauseReleasedInFull:
		return "RELEASED_IN_FULL"
	case CauseCustomsScopeUnresolved:
		return "CUSTOMS_SCOPE_UNRESOLVED"
	case CauseDeclarationUnitNotFormed:
		return "DECLARATION_UNIT_NOT_FORMED"
	case CauseDutyVerificationAbsent:
		return "DUTY_VERIFICATION_ABSENT"
	case CauseDutyVerificationPending:
		return "DUTY_VERIFICATION_PENDING"
	case CauseDeclarationSubmissionAbsent:
		return "DECLARATION_SUBMISSION_ABSENT"
	case CauseMemberMeasurementAbsent:
		return "MEMBER_MEASUREMENT_ABSENT"
	case CauseMemberMeasurementUndetermined:
		return "MEMBER_MEASUREMENT_UNDETERMINED"
	case CauseReleasePartialOnly:
		return "RELEASE_PARTIAL_ONLY"
	case CauseReleaseConditionalOnly:
		return "RELEASE_CONDITIONAL_ONLY"
	case CauseGateReleaseDiscrepancy:
		return "GATE_RELEASE_DISCREPANCY"
	case CauseImportCaseNotEstablished:
		return "IMPORT_CASE_NOT_ESTABLISHED"
	case CauseNodeZoneNotRegistered:
		return "NODE_ZONE_NOT_REGISTERED"
	case CauseGateCatalogNotRegistered:
		return "GATE_CATALOG_NOT_REGISTERED"
	case CauseDutyPaymentRuleNotRegistered:
		return "DUTY_PAYMENT_RULE_NOT_REGISTERED"
	case CauseDutyPaymentFindingBesideRule:
		return "DUTY_PAYMENT_FINDING_BESIDE_RULE"
	case CauseWeightDiscrepancyRuleNotRegistered:
		return "WEIGHT_DISCREPANCY_RULE_NOT_REGISTERED"
	case CauseWeightDiscrepancyFindingBesideRule:
		return "WEIGHT_DISCREPANCY_FINDING_BESIDE_RULE"
	case CauseInternalRestrictionUnconfirmed:
		return "INTERNAL_RESTRICTION_UNCONFIRMED"
	case CauseInternalRestrictionConflicting:
		return "INTERNAL_RESTRICTION_CONFLICTING"
	case CauseInternalRestrictionInForce:
		return "INTERNAL_RESTRICTION_IN_FORCE"
	case CauseRestrictionInForce:
		return "RESTRICTION_IN_FORCE"
	case CauseGateUnmet:
		return "GATE_UNMET"
	case CauseGatePartiallyMet:
		return "GATE_PARTIALLY_MET"
	case CauseGateConflicting:
		return "GATE_CONFLICTING"
	case CauseReleaseNotReceived:
		return "RELEASE_NOT_RECEIVED"
	default:
		return ""
	}
}

// AdmissionBasis 是一条答复依据：种类、它落在哪个申报范围与监管程序上（对象级依据两者皆为零值），以及
// 指得回去的来源——限制标识、前置条件引用、放行结果的来源标识或未登记的节点。来源按字典序存，同一份依据
// 只有一种写法，判断标识才可重算。
type AdmissionBasis struct {
	Cause     AdmissionCause
	Scope     DecisionScopeReference
	Procedure CustomsProcedureReference
	Sources   []string
}

func newBasis(cause AdmissionCause, scope DecisionScopeReference, procedure CustomsProcedureReference, sources ...string) AdmissionBasis {
	sorted := append([]string(nil), sources...)
	sort.Strings(sorted)
	return AdmissionBasis{Cause: cause, Scope: scope, Procedure: procedure, Sources: sorted}
}

// UnitScope 是对象当前所在的一个申报单元：单元即门禁与放行所说的「明确申报范围」，程序取单元自己的，辖区与方向取所属案件的。
// 辖区或方向为零值即读回时没给，LocalizeTo 不拿它判辖区内外。
type UnitScope struct {
	Scope        DecisionScopeReference
	Procedure    CustomsProcedureReference
	Jurisdiction RegulatoryJurisdictionReference
	Direction    ManifestDirection
}

// CaseScope 是对象已在案、却还不在该案任何当前单元里的一张案件：程序、辖区与方向都取案件的。
type CaseScope struct {
	Procedure    CustomsProcedureReference
	Jurisdiction RegulatoryJurisdictionReference
	Direction    ManifestDirection
}

// ParcelCountries 是对象的寄件国与收件国（码原样，没报的一端为空）。
type ParcelCountries struct {
	Sender   string
	Delivery string
}

// ownCountry 是这件包裹在某个方向上的那一国：出口是寄件国，进口是收件国。
func (countries ParcelCountries) ownCountry(direction ManifestDirection) string {
	switch direction {
	case ExportManifest:
		return countries.Sender
	case ImportManifest:
		return countries.Delivery
	default:
		return ""
	}
}

// ImportCaseRequirement 是这一步所在之处要立进口清关单的声明：网点在包裹的收件国（不是寄件国），那一国的进口有答要建案的
// 规则——哪些规则管得到这一国，与待建清关单同一个收窄法（辖区登了覆盖的要覆盖到）。Jurisdictions 为空即不要求。
//
// 只看进口一侧：出口国境内的段（揽收、干线到口岸）不等出口申报，离境那一道跨区自会要这一侧有案可依或声明不用立；货一进进口国就在海关
// 监管之下，没有进口申报就没有放行，在那一国的每一步都该停下等单。
type ImportCaseRequirement struct {
	Country       string
	Jurisdictions []RegulatoryJurisdictionReference
}

// ExportCaseExemption 是寄件国一侧声明了出口不用立清关单：网点在包裹的寄件国（不是收件国），覆盖到这一国的辖区登了答不要求的
// 出口规则，而且没有一条管得到这一国的出口规则答要建案。Jurisdictions 是声明了不要求的那几个辖区，为空即没有这份声明。
//
// 这是租户带依据登过的答案，不是缺配置：没登规则、规则的辖区没登覆盖（说不准管不管这一国）都不算声明，离境照旧等立案。
type ExportCaseExemption struct {
	Country       string
	Jurisdictions []RegulatoryJurisdictionReference
}

// hasImportCase 是对象在这一步所在之处有没有一张进口方向的单：方向没读回的也算——它自己的门禁照样读，不另扣一道。
func (scope ObjectCustomsScope) hasImportCase() bool {
	for _, unit := range scope.Units {
		if unit.Direction != ExportManifest {
			return true
		}
	}
	for _, pending := range scope.CasesWithoutUnit {
		if pending.Direction != ExportManifest {
			return true
		}
	}
	return false
}

// ZoneCountry 是这一步所在网点登的区域当国家 / 地区码读：网点登了区域、码在产品的国家 / 地区目录里才答 true。
func (reading NodeZoneReading) ZoneCountry() (string, bool) {
	if !reading.Registered {
		return "", false
	}
	country := reading.Zone.String()
	_, known := refdata.Country(country)
	return country, known
}

// ElsewhereScope 是对象所在、但辖区覆盖不到这一步所在网点的一个单元或一张未成单元的案件（后者 Scope 为零值），连同判出
// 「在辖区外」的那个网点与它登的区域——依据指得回去。
type ElsewhereScope struct {
	Scope        DecisionScopeReference
	Procedure    CustomsProcedureReference
	Jurisdiction RegulatoryJurisdictionReference
	Node         NetworkNodeReference
	Zone         CustomsZoneReference
}

// ObjectCustomsScope 是本上下文按对象引用从自己的册子里解析出的关务范围（ADR-0206 决定四）：对象当前所在
// 的申报单元（被替代的不算），以及对象已在案、却还不在该案任何当前单元里的那些案件——后者说明对象
// 受关务管、只是范围还没成形。Elsewhere 只由 LocalizeTo 填。三格皆空即对象不在本上下文任何案件与单元里。
type ObjectCustomsScope struct {
	Units            []UnitScope
	CasesWithoutUnit []CaseScope
	Elsewhere        []ElsewhereScope
}

// inBooks 是对象在这一步所在之处有案可依：只数辖区里的单元与案件。只在别国辖区里有案的对象，跨区移动照「不在册」答未决——
// 过关务边界要有这一侧的案可依，或这一侧声明了不用立（ExportCaseExemption）；进口单立了、出口单还没立的包裹不能因为有一张外国的单就出境。
func (scope ObjectCustomsScope) inBooks() bool {
	return len(scope.Units) > 0 || len(scope.CasesWithoutUnit) > 0
}

// LocalizeTo 把辖区覆盖不到这一步所在网点的单元与案件挪进 Elsewhere：一张清关单只管它辖区里的动作。出口单管到货离境
// 为止（离境那一步的跨区移动仍在出口国网点上问，照旧受它管）；进口单从货进了进口国才管——包裹还在出口国时就立好的进口
// 单，若照旧逐单元读门禁，出口国里每一步都要等进口国海关放行，而进口国只在货到之后才放行，包裹就永远出不了境。
//
// 辖区是覆盖名单加上这件包裹在这张单方向上的那一国（进口看收件国，出口看寄件国）：覆盖只收窄待建清关单的候选，建案可以对着
// 名单之外的国家建（海外属地、过渡期安排），那一国照样在这张单的辖区里。
//
// 只在说得准的时候挪：网点登了区域、区域写的是国家 / 地区码、包裹的寄收两国读得出、案件辖区登了此刻生效的覆盖，且这一国
// 既不在覆盖里、也不是包裹在这个方向上的那一国。区域写的不是国家码（如保税区一类更细的区域）、辖区没登覆盖、包裹国家读不出、
// 案件辖区或方向没读回，都照旧算在辖区内——宁可多问一道门，不放过一道。限制不按辖区挪：监管限制与内部合规限制自己写明约束
// 哪些动作（对方海关的「不得装载」就是在出口国生效的），由 restrictionBases 照旧读 Elsewhere 里的单元。
func (scope ObjectCustomsScope) LocalizeTo(
	at NodeZoneReading,
	coverages map[string]JurisdictionCoverage,
	parcel ParcelCountries,
	parcelKnown bool,
) ObjectCustomsScope {
	country, known := at.ZoneCountry()
	if !known || !parcelKnown {
		return scope
	}
	outside := func(jurisdiction RegulatoryJurisdictionReference, direction ManifestDirection) bool {
		if !jurisdiction.valid() || !direction.valid() {
			return false
		}
		own := parcel.ownCountry(direction)
		if own == "" || own == country {
			return false
		}
		coverage, registered := coverages[jurisdiction.String()]
		return registered && !coverage.Covers(country)
	}
	localized := ObjectCustomsScope{Elsewhere: slices.Clone(scope.Elsewhere)}
	for _, unit := range scope.Units {
		if outside(unit.Jurisdiction, unit.Direction) {
			localized.Elsewhere = append(localized.Elsewhere, ElsewhereScope{
				Scope: unit.Scope, Procedure: unit.Procedure, Jurisdiction: unit.Jurisdiction, Node: at.Node, Zone: at.Zone,
			})
			continue
		}
		localized.Units = append(localized.Units, unit)
	}
	for _, pending := range scope.CasesWithoutUnit {
		if outside(pending.Jurisdiction, pending.Direction) {
			localized.Elsewhere = append(localized.Elsewhere, ElsewhereScope{
				Procedure: pending.Procedure, Jurisdiction: pending.Jurisdiction, Node: at.Node, Zone: at.Zone,
			})
			continue
		}
		localized.CasesWithoutUnit = append(localized.CasesWithoutUnit, pending)
	}
	return localized
}

// GateReadingState 是某申报范围在某程序下对某动作的门禁读法。除「已形成」外的各格都是门禁编排自己的诚实
// 停点（verify_release_gate.go 的 VerifyGateUndecidedReason 里非依赖故障的那几格），依赖读不动不在此列——
// 那时判断根本没形成。
type GateReadingState uint8

const (
	GateReadingStateInvalid GateReadingState = iota
	GateReadingFormed
	GateReadingCatalogNotRegistered
	GateReadingDutyRuleNotRegistered
	GateReadingDutyFindingBesideRule
	GateReadingDutyVerificationAbsent
	GateReadingDutyVerificationPending
	GateReadingWeightRuleNotRegistered
	GateReadingWeightFindingBesideRule
	GateReadingDeclarationSubmissionAbsent
	GateReadingMemberMeasurementAbsent
	GateReadingMemberMeasurementUndetermined
)

func (state GateReadingState) valid() bool {
	return state >= GateReadingFormed && state <= GateReadingMemberMeasurementUndetermined
}

// GateReading 是一次门禁读数。Conclusion 与 Preconditions 只在「已形成」上有意义。
type GateReading struct {
	Action        GuardedAction
	Scope         DecisionScopeReference
	Procedure     CustomsProcedureReference
	State         GateReadingState
	Conclusion    GateConclusion
	Preconditions []PreconditionReference
}

// ReleaseReading 是一份已接收、未记同层冲突的放行事实及其业务发生或适用时间。同层冲突的那份不进来：CC 对
// 冲突双方都留存、当前判断不因后到的一方改变（ADR-0197 决定五同一理由）。
//
// 被来源明确更正取代的那份照样进来，SupersededAt 带取代它的那份更正的业务发生或适用时间；没被取代时为零。
// 当前判断按所问时点取（ADR-0226 决定三）：所问时点早于更正发生，这份仍算数；不早于，就由更正那份答。更正
// 那份另作一份读数、按它自己的业务发生时间算数，不继承原结果的时间——否则收窄更正会把更正之前那段时间的
// 放行也改写掉，放宽更正又会让更正之前的动作提前读到全部放行。
type ReleaseReading struct {
	Source       string
	Release      CustomsReleaseOutcome
	OccurredAt   time.Time
	SupersededAt time.Time
}

// inForceAt 说这份放行读数在所问时点是否算数：已经发生，且还没被生效更正取代。
func (reading ReleaseReading) inForceAt(at time.Time) bool {
	if reading.OccurredAt.After(at) {
		return false
	}
	return reading.SupersededAt.IsZero() || reading.SupersededAt.After(at)
}

// ActionAdmissionFinding 是一个适用动作的答复与支撑它的依据（只列出与答复同格的那些）。
type ActionAdmissionFinding struct {
	Action GuardedAction
	Answer AdmissionAnswer
	Bases  []AdmissionBasis
}

// ActionAdmissionInput 是一次准入判断的全部输入。限制、门禁与放行读数由编排按对象解析出的范围盘好送进来；
// 本折叠不读任何册子。
//
// TenantZonesInForce 说这个租户在动作时点至少有一个节点的关务区域在生效区间内——它已经按节点登区域，跨关务
// 区域的移动在它那里是真问题（ADR-0300）。折叠取它与区域读数的并：起讫有一端读数已登，就已说明租户登过区域，
// 这一位不必另问，零值也不与读数相抵。起讫两端都没登时只有它说得出，编排那时必须读回它，读不到就停在读不动，
// 不得拿零值顶替：零值把一个跨境租户当成了纯境内租户，正是 ADR-0300 要堵的那一格。
//
// TenantCaseRequired 说这个租户登过一条答「要建案」的建案要求规则：一条区域都没登，它也已声明自己做跨境清关，跨区
// 那一道同样是真问题。只在起讫两端都没登、TenantZonesInForce 又为假时才要读，读法与零值纪律同上。
type ActionAdmissionInput struct {
	Object             DeclaredParcelReference
	Intent             ActionIntent
	At                 time.Time
	Zones              []NodeZoneReading
	TenantZonesInForce bool
	TenantCaseRequired bool
	Scope              ObjectCustomsScope
	// ImportCaseRequired 是这一步所在之处要不要立进口清关单（见 ImportCaseRequirement）；零值即不要求。
	ImportCaseRequired ImportCaseRequirement
	// ExportCaseExempt 是寄件国的出口声明了不用立清关单（见 ExportCaseExemption）；零值即没有声明。
	ExportCaseExempt ExportCaseExemption
	Restrictions     []RegulatoryRestriction
	// InternalRestrictions 是内部合规限制册上的限制（另一本册，不与 Restrictions 混用，ADR-0334）。空册不产生依据，
	// 也不是「无内部限制」的结论。
	InternalRestrictions []InternalRestriction
	Gates                []GateReading
	Releases             []ReleaseReading
	JudgedAt             time.Time
}

// ActionAdmissionJudgement 是一次动作准入判断。类型上没有「放行结果」——准入答放行只说这一步此刻可走，
// 放行结果仍只由外部事实接收（CONTEXT「门禁满足不生成放行」）。
type ActionAdmissionJudgement struct {
	object   DeclaredParcelReference
	intent   ActionIntent
	at       time.Time
	zones    []NodeZoneReading
	cross    CrossZoneState
	findings []ActionAdmissionFinding
	answer   AdmissionAnswer
	judgedAt time.Time
}

func (judgement ActionAdmissionJudgement) Object() DeclaredParcelReference { return judgement.object }
func (judgement ActionAdmissionJudgement) Intent() ActionIntent            { return judgement.intent }
func (judgement ActionAdmissionJudgement) At() time.Time                   { return judgement.at }
func (judgement ActionAdmissionJudgement) CrossZone() CrossZoneState       { return judgement.cross }
func (judgement ActionAdmissionJudgement) Answer() AdmissionAnswer         { return judgement.answer }
func (judgement ActionAdmissionJudgement) JudgedAt() time.Time             { return judgement.judgedAt }

func (judgement ActionAdmissionJudgement) Zones() []NodeZoneReading {
	return append([]NodeZoneReading(nil), judgement.zones...)
}

func (judgement ActionAdmissionJudgement) Findings() []ActionAdmissionFinding {
	findings := make([]ActionAdmissionFinding, 0, len(judgement.findings))
	for _, finding := range judgement.findings {
		bases := make([]AdmissionBasis, 0, len(finding.Bases))
		for _, basis := range finding.Bases {
			basis.Sources = append([]string(nil), basis.Sources...)
			bases = append(bases, basis)
		}
		finding.Bases = bases
		findings = append(findings, finding)
	}
	return findings
}

// AsRecordedAt 交回同一判断、判断时刻换成册上首次记下的那一刻。重放命中已有记录时用：内容由判断标识钉住，
// 册上那份与此刻重算的这份只差判断时刻。
func (judgement ActionAdmissionJudgement) AsRecordedAt(judgedAt time.Time) ActionAdmissionJudgement {
	recorded := judgement
	recorded.judgedAt = judgedAt.UTC()
	return recorded
}

// JudgeActionAdmission 逐适用动作折三源，再把各动作压成整次答复（压制次序见 AdmissionAnswer）。
//
// 每个动作的折法：
//   - 限制：对象自身与各当前单元上，动作时点有效且约束本动作的限制（监管限制或内部合规限制）一律阻断——外部放行不自动解除
//     限制；内部合规限制的覆盖项在动作时点待确认或冲突时答未决并指名那条限制，册上没有记录不产生依据（ADR-0334）。
//   - 范围：对象不在任何案件与单元里时，跨区移动答未决（跨关务边界必须有案可依，等立案），除非寄件国的出口声明了不用立清关单，
//     那时答不受门禁并指名国家与辖区；其余受门禁动作答不受门禁（本上下文没有任何东西约束它）；已在案却未成单元的程序答未决。
//   - 门禁 × 放行，逐单元：门禁未形成按停点归未配置或未决；不适用即不受门禁；满足时看动作时点前生效的放行
//     ——全部放行才放行，只有部分或附条件放行答未决（说不出本件放没放、条件成没成），一份都没有答阻断；
//     未满足、部分满足、冲突答阻断，但已有全部放行时答未决——内部判断与外部决定不一致要处置，不能用内部
//     结果覆盖外部事实，也不能当作没看见。
//
// 跨区待定（起讫有一端未登记区域）时，对象确实带着跨区的门——某单元的跨区门禁目录登了且这一道不是
// 「不受门禁」，或有限制约束跨区移动——就答未配置并指名未登记的节点（ADR-0206 决定二）。对象不在任何案件与
// 单元里、而租户是跨境租户（动作时点已有节点登了区域，或登过一条答要建案的建案要求规则）时同样答未配置并指名
// 节点：两端都登了区域时这一道会答未决，不登反而放过，跨境租户漏登节点就让没立案的包裹从那里静默出去
// （ADR-0300）。其余情形这一道不列，免得既没登区域、也没声明要建案的纯境内租户为了不被挡而去登区域。
func JudgeActionAdmission(input ActionAdmissionInput) (ActionAdmissionJudgement, error) {
	if !input.Object.valid() || input.At.IsZero() || input.JudgedAt.IsZero() {
		return ActionAdmissionJudgement{}, ErrInvalidAdmissionInput
	}
	applicability, err := DetermineGuardedActions(input.Intent, input.Zones)
	if err != nil {
		return ActionAdmissionJudgement{}, err
	}
	if err := input.validateSources(); err != nil {
		return ActionAdmissionJudgement{}, err
	}

	findings := make([]ActionAdmissionFinding, 0, len(applicability.guarded)+1)
	for _, action := range applicability.guarded {
		finding, err := input.judgeAction(action)
		if err != nil {
			return ActionAdmissionJudgement{}, err
		}
		findings = append(findings, finding)
	}
	if applicability.crossZone == CrossZoneUndetermined {
		matters, err := input.crossZoneMatters()
		if err != nil {
			return ActionAdmissionJudgement{}, err
		}
		if matters {
			sources := make([]string, 0, len(applicability.unregistered))
			for _, node := range applicability.unregistered {
				sources = append(sources, node.String())
			}
			findings = append(findings, ActionAdmissionFinding{
				Action: CrossCustomsMovement,
				Answer: AdmissionNotConfigured,
				Bases: []AdmissionBasis{newBasis(CauseNodeZoneNotRegistered,
					DecisionScopeReference{}, CustomsProcedureReference{}, sources...)},
			})
		}
	}

	answer := AdmissionAnswerInvalid
	for _, finding := range findings {
		if finding.Answer > answer {
			answer = finding.Answer
		}
	}
	if !answer.valid() {
		return ActionAdmissionJudgement{}, ErrInvalidAdmissionInput
	}

	zones := make([]NodeZoneReading, 0, len(input.Zones))
	for _, node := range input.Intent.ZoneNodes() {
		for _, reading := range input.Zones {
			if reading.Node == node {
				zones = append(zones, reading)
				break
			}
		}
	}
	return ActionAdmissionJudgement{
		object:   input.Object,
		intent:   input.Intent,
		at:       input.At.UTC(),
		zones:    zones,
		cross:    applicability.crossZone,
		findings: findings,
		answer:   answer,
		judgedAt: input.JudgedAt.UTC(),
	}, nil
}

func (input ActionAdmissionInput) validateSources() error {
	for _, unit := range input.Scope.Units {
		if !unit.Scope.valid() || !unit.Procedure.valid() {
			return ErrInvalidAdmissionInput
		}
	}
	for _, pending := range input.Scope.CasesWithoutUnit {
		if !pending.Procedure.valid() {
			return ErrInvalidAdmissionInput
		}
	}
	for _, elsewhere := range input.Scope.Elsewhere {
		if !elsewhere.Procedure.valid() || !elsewhere.Jurisdiction.valid() || !elsewhere.Node.valid() || !elsewhere.Zone.valid() {
			return ErrInvalidAdmissionInput
		}
	}
	for _, gate := range input.Gates {
		if !gate.Action.valid() || !gate.Scope.valid() || !gate.Procedure.valid() || !gate.State.valid() {
			return ErrInvalidAdmissionInput
		}
		if gate.State == GateReadingFormed && !gate.Conclusion.valid() {
			return ErrInvalidAdmissionInput
		}
	}
	for _, restriction := range input.InternalRestrictions {
		if !restriction.id.valid() {
			return ErrInvalidAdmissionInput
		}
	}
	for _, release := range input.Releases {
		if release.Source == "" || !release.Release.kind.valid() || !release.Release.scope.valid() || release.OccurredAt.IsZero() {
			return ErrInvalidAdmissionInput
		}
	}
	return nil
}

// objectScope 是对象自身作为限制范围的写法：限制可以直接落在一个包裹上，不必经申报单元。
func (input ActionAdmissionInput) objectScope() DecisionScopeReference {
	return DecisionScopeReference{input.Object.requiredValue}
}

// restrictionBases 盘出两本限制册对本动作的依据，按范围各成条目：监管限制有效、内部合规限制有效、冲突、待确认各一条。
func (input ActionAdmissionInput) restrictionBases(action GuardedAction) ([]AdmissionBasis, error) {
	scopes := []DecisionScopeReference{input.objectScope()}
	for _, unit := range input.Scope.Units {
		scopes = append(scopes, unit.Scope)
	}
	for _, elsewhere := range input.Scope.Elsewhere {
		if elsewhere.Scope.valid() {
			scopes = append(scopes, elsewhere.Scope)
		}
	}
	seen := make(map[DecisionScopeReference]bool, len(scopes))
	var bases []AdmissionBasis
	for _, scope := range scopes {
		if seen[scope] {
			continue
		}
		seen[scope] = true
		admissibility, err := JudgeActionAdmissibilityAt(action, scope, input.Restrictions, input.At)
		if err != nil {
			return nil, err
		}
		if !admissibility.Admissible() {
			sources := make([]string, 0, len(admissibility.blockedBy))
			for _, id := range admissibility.blockedBy {
				sources = append(sources, id.String())
			}
			bases = append(bases, newBasis(CauseRestrictionInForce, scope, CustomsProcedureReference{}, sources...))
		}
		internal, err := JudgeInternalApplicability(action, scope, input.InternalRestrictions, input.At)
		if err != nil {
			return nil, err
		}
		for _, grid := range []struct {
			cause AdmissionCause
			ids   []InternalRestrictionID
		}{
			{CauseInternalRestrictionInForce, internal.inForce},
			{CauseInternalRestrictionConflicting, internal.conflicting},
			{CauseInternalRestrictionUnconfirmed, internal.unconfirmed},
		} {
			if len(grid.ids) == 0 {
				continue
			}
			sources := make([]string, 0, len(grid.ids))
			for _, id := range grid.ids {
				sources = append(sources, id.String())
			}
			bases = append(bases, newBasis(grid.cause, scope, CustomsProcedureReference{}, sources...))
		}
	}
	return bases, nil
}

func (input ActionAdmissionInput) gateFor(action GuardedAction, unit UnitScope) (GateReading, error) {
	for _, gate := range input.Gates {
		if gate.Action == action && gate.Scope == unit.Scope && gate.Procedure == unit.Procedure {
			return gate, nil
		}
	}
	return GateReading{}, fmt.Errorf("%w: %s %s %s", ErrGateReadingMissing, action, unit.Scope, unit.Procedure)
}

// unitBases 是一个单元上门禁 × 放行那一半的依据（折法见 JudgeActionAdmission 头注）。
func (input ActionAdmissionInput) unitBases(action GuardedAction, unit UnitScope) ([]AdmissionBasis, error) {
	gate, err := input.gateFor(action, unit)
	if err != nil {
		return nil, err
	}
	on := func(cause AdmissionCause, sources ...string) []AdmissionBasis {
		return []AdmissionBasis{newBasis(cause, unit.Scope, unit.Procedure, sources...)}
	}
	switch gate.State {
	case GateReadingCatalogNotRegistered:
		return on(CauseGateCatalogNotRegistered), nil
	case GateReadingDutyRuleNotRegistered:
		return on(CauseDutyPaymentRuleNotRegistered), nil
	case GateReadingDutyFindingBesideRule:
		return on(CauseDutyPaymentFindingBesideRule), nil
	case GateReadingDutyVerificationAbsent:
		return on(CauseDutyVerificationAbsent), nil
	case GateReadingDutyVerificationPending:
		return on(CauseDutyVerificationPending), nil
	case GateReadingWeightRuleNotRegistered:
		return on(CauseWeightDiscrepancyRuleNotRegistered), nil
	case GateReadingWeightFindingBesideRule:
		return on(CauseWeightDiscrepancyFindingBesideRule), nil
	case GateReadingDeclarationSubmissionAbsent:
		return on(CauseDeclarationSubmissionAbsent), nil
	case GateReadingMemberMeasurementAbsent:
		return on(CauseMemberMeasurementAbsent), nil
	case GateReadingMemberMeasurementUndetermined:
		return on(CauseMemberMeasurementUndetermined), nil
	}
	if gate.Conclusion == GateNotApplicable {
		return on(CauseGateNotApplicable), nil
	}

	var full, partial, conditional []string
	for _, release := range input.Releases {
		if release.Release.scope != unit.Scope || !release.inForceAt(input.At) {
			continue
		}
		switch release.Release.kind {
		case FullRelease:
			full = append(full, release.Source)
		case PartialRelease:
			partial = append(partial, release.Source)
		case ConditionalRelease:
			conditional = append(conditional, release.Source)
		}
	}
	preconditions := make([]string, 0, len(gate.Preconditions))
	for _, precondition := range gate.Preconditions {
		preconditions = append(preconditions, precondition.String())
	}

	if gate.Conclusion == GateMet {
		switch {
		case len(full) > 0:
			return on(CauseReleasedInFull, full...), nil
		case len(partial) > 0 || len(conditional) > 0:
			var bases []AdmissionBasis
			if len(partial) > 0 {
				bases = append(bases, on(CauseReleasePartialOnly, partial...)...)
			}
			if len(conditional) > 0 {
				bases = append(bases, on(CauseReleaseConditionalOnly, conditional...)...)
			}
			return bases, nil
		default:
			return on(CauseReleaseNotReceived, preconditions...), nil
		}
	}
	if len(full) > 0 {
		return on(CauseGateReleaseDiscrepancy, append(preconditions, full...)...), nil
	}
	switch gate.Conclusion {
	case GateUnmet:
		return on(CauseGateUnmet, preconditions...), nil
	case GatePartiallyMet:
		return on(CauseGatePartiallyMet, preconditions...), nil
	case GateConflicting:
		return on(CauseGateConflicting, preconditions...), nil
	default:
		return nil, ErrInvalidAdmissionInput
	}
}

// allBases 是一个动作的全部依据（未按答复筛选）。
func (input ActionAdmissionInput) allBases(action GuardedAction) ([]AdmissionBasis, error) {
	bases, err := input.restrictionBases(action)
	if err != nil {
		return nil, err
	}
	if !input.Scope.inBooks() {
		exempt := input.ExportCaseExempt
		switch {
		case action == CrossCustomsMovement && len(exempt.Jurisdictions) > 0:
			sources := []string{exempt.Country}
			for _, jurisdiction := range exempt.Jurisdictions {
				sources = append(sources, jurisdiction.String())
			}
			bases = append(bases, newBasis(CauseExportCaseNotRequired, DecisionScopeReference{}, CustomsProcedureReference{}, sources...))
		case action == CrossCustomsMovement:
			bases = append(bases, newBasis(CauseCustomsScopeUnresolved, DecisionScopeReference{}, CustomsProcedureReference{}))
		case len(input.Scope.Elsewhere) == 0:
			// 只在别国辖区里有案的，不受门禁的依据由下面逐张指名辖区，不说「不在关务范围内」。
			bases = append(bases, newBasis(CauseOutsideCustomsBooks, DecisionScopeReference{}, CustomsProcedureReference{}))
		}
	}
	if required := input.ImportCaseRequired; len(required.Jurisdictions) > 0 && !input.Scope.hasImportCase() {
		sources := []string{required.Country}
		for _, jurisdiction := range required.Jurisdictions {
			sources = append(sources, jurisdiction.String())
		}
		bases = append(bases, newBasis(CauseImportCaseNotEstablished, DecisionScopeReference{}, CustomsProcedureReference{}, sources...))
	}
	for _, pending := range input.Scope.CasesWithoutUnit {
		bases = append(bases, newBasis(CauseDeclarationUnitNotFormed, DecisionScopeReference{}, pending.Procedure))
	}
	for _, elsewhere := range input.Scope.Elsewhere {
		bases = append(bases, newBasis(CauseOutsideCaseJurisdiction, elsewhere.Scope, elsewhere.Procedure,
			elsewhere.Jurisdiction.String(), elsewhere.Node.String(), elsewhere.Zone.String()))
	}
	for _, unit := range input.Scope.Units {
		unitBases, err := input.unitBases(action, unit)
		if err != nil {
			return nil, err
		}
		bases = append(bases, unitBases...)
	}
	return bases, nil
}

func (input ActionAdmissionInput) judgeAction(action GuardedAction) (ActionAdmissionFinding, error) {
	bases, err := input.allBases(action)
	if err != nil {
		return ActionAdmissionFinding{}, err
	}
	return foldFinding(action, bases)
}

// foldFinding 取依据里最重的那一格作答复，只留同格依据——答复说阻断时，列着的就是挡住它的东西。
func foldFinding(action GuardedAction, bases []AdmissionBasis) (ActionAdmissionFinding, error) {
	answer := AdmissionAnswerInvalid
	for _, basis := range bases {
		if class := basis.Cause.Answer(); class > answer {
			answer = class
		}
	}
	if !answer.valid() {
		return ActionAdmissionFinding{}, ErrInvalidAdmissionInput
	}
	kept := make([]AdmissionBasis, 0, len(bases))
	for _, basis := range bases {
		if basis.Cause.Answer() == answer {
			kept = append(kept, basis)
		}
	}
	return ActionAdmissionFinding{Action: action, Answer: answer, Bases: kept}, nil
}

// crossBorderTenant 是「租户做跨境清关」：登过区域（另读的那一位，并上起讫读数里已登的那一端——同一时点读同一本册，
// 一端已登就不可能「一条都没登」），或登过一条答要建案的建案要求规则。
func (input ActionAdmissionInput) crossBorderTenant() bool {
	if input.TenantZonesInForce || input.TenantCaseRequired {
		return true
	}
	for _, reading := range input.Zones {
		if reading.Registered {
			return true
		}
	}
	return false
}

// crossZoneMatters 判跨区待定时这一道是否落在对象身上（判据见 JudgeActionAdmission 头注末段）。门禁目录
// 没登跨区那一道的单元不算——「有跨区目录行」是这一判据的前提，没登就说明这个范围本没有跨区的门。
//
// 不在册那一支只看租户是不是跨境租户，不看对象：不在册的对象没有单元可读，说不出它带不带跨区的门；跨区若判得
// 出，它在这一道上本就答未决（ADR-0206 决定四）。在案而未成单元的对象不走这一支——它的每一道都已答未决，
// 不会被放过。
func (input ActionAdmissionInput) crossZoneMatters() (bool, error) {
	if input.crossBorderTenant() && !input.Scope.inBooks() {
		return true, nil
	}
	restricted, err := input.restrictionBases(CrossCustomsMovement)
	if err != nil {
		return false, err
	}
	if len(restricted) > 0 {
		return true, nil
	}
	for _, unit := range input.Scope.Units {
		gate, err := input.gateFor(CrossCustomsMovement, unit)
		if err != nil {
			return false, err
		}
		if gate.State == GateReadingCatalogNotRegistered {
			continue
		}
		bases, err := input.unitBases(CrossCustomsMovement, unit)
		if err != nil {
			return false, err
		}
		for _, basis := range bases {
			if basis.Cause.Answer() != AdmissionNotGuarded {
				return true, nil
			}
		}
	}
	return false, nil
}
