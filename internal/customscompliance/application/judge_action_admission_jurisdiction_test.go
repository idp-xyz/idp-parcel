package application_test

import (
	"context"
	"errors"
	"slices"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/customscompliance/application"
	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/customscompliance/ports"
)

// 一张清关单只管它辖区里的动作（ObjectCustomsScope.LocalizeTo）：进口单在出口国网点上不读门禁，到了进口国才读；
// 判不准的时候照旧读。隔离合成 S。

type coverageViewDouble struct {
	countries map[string][]string
	err       error
	asked     int
}

func (double *coverageViewDouble) JurisdictionCoveragesInForce(
	_ context.Context, _ domain.TenantID, at time.Time,
) (map[string]domain.JurisdictionCoverage, error) {
	double.asked++
	if double.err != nil {
		return nil, double.err
	}
	coverages := make(map[string]domain.JurisdictionCoverage, len(double.countries))
	for jurisdiction, countries := range double.countries {
		reference, err := domain.NewRegulatoryJurisdictionReference(jurisdiction)
		if err != nil {
			return nil, err
		}
		coverage, err := domain.NewJurisdictionCoverage(reference, at.Add(-24*time.Hour), countries, "SYN-BASIS-JUR-COVERAGE-01")
		if err != nil {
			return nil, err
		}
		coverages[jurisdiction] = coverage
	}
	return coverages, nil
}

type parcelCountryDouble struct {
	countries domain.ParcelCountries
	found     bool
	err       error
	asked     int
}

func (double *parcelCountryDouble) LoadParcelCountries(
	_ context.Context, _ domain.TenantID, _ domain.DeclaredParcelReference,
) (domain.ParcelCountries, bool, error) {
	double.asked++
	return double.countries, double.found, double.err
}

// 美国进口单：中国寄美国的包裹已在案、单元已成，辖区登了只覆盖美国。
func importFixture(t *testing.T) *admissionFixture {
	t.Helper()
	fixture := newAdmissionFixture()
	fixture.zones.zones = map[string]string{
		"SYN-NODE-SHA-HUB": "CN", "SYN-NODE-SZX-GATE": "CN", "SYN-NODE-LAX-HUB": "US", "SYN-NODE-US-LM": "US",
	}
	fixture.scopes.scope.Units = []domain.UnitScope{{
		Scope:        mustValue(t, domain.NewDecisionScopeReference, "SYN-UNIT-US-IMPORT-01"),
		Procedure:    mustValue(t, domain.NewCustomsProcedureReference, "SYN-PROC-US-ENTRY-11"),
		Jurisdiction: mustValue(t, domain.NewRegulatoryJurisdictionReference, "SYN-JUR-US"),
		Direction:    domain.ImportManifest,
	}}
	fixture.coverages.countries = map[string][]string{"SYN-JUR-US": {"US"}}
	fixture.parcels.countries, fixture.parcels.found = domain.ParcelCountries{Sender: "CN", Delivery: "US"}, true
	return fixture
}

func onlyCause(t *testing.T, judgement domain.ActionAdmissionJudgement, action domain.GuardedAction) domain.AdmissionBasis {
	t.Helper()
	for _, finding := range judgement.Findings() {
		if finding.Action == action {
			if len(finding.Bases) != 1 {
				t.Fatalf("%s 该只有一条依据：%+v", action, finding.Bases)
			}
			return finding.Bases[0]
		}
	}
	t.Fatalf("没有 %s 这一道：%+v", action, judgement.Findings())
	return domain.AdmissionBasis{}
}

// 包裹还在出口国（上海→深圳、深圳交出去洛杉矶）时，美国进口单不读门禁：答不受门禁并指名辖区、网点与区域；限制照旧按单元问。
func TestAnImportCaseDoesNotGateActionsInTheExportCountry(t *testing.T) {
	fixture := importFixture(t)
	result, err := fixture.handler(t).Handle(t.Context(), admissionCommand(t, "SYN-NODE-SHA-HUB", "SYN-NODE-SZX-GATE"))
	if err != nil {
		t.Fatalf("判：%v", err)
	}
	judgement, _ := judged(t, result)
	basis := onlyCause(t, judgement, domain.LoadingDeparture)
	if judgement.Answer() != domain.AdmissionNotGuarded || basis.Cause != domain.CauseOutsideCaseJurisdiction ||
		!slices.Equal(basis.Sources, []string{"CN", "SYN-JUR-US", "SYN-NODE-SHA-HUB"}) || basis.Scope.String() != "SYN-UNIT-US-IMPORT-01" {
		t.Fatalf("出口国境内的出发 = %s %+v", judgement.Answer(), basis)
	}
	if !slices.Contains(fixture.restrictions.asked, "SYN-UNIT-US-IMPORT-01") {
		t.Fatalf("限制不按辖区挪，单元上的限制照旧要问：%v", fixture.restrictions.asked)
	}

	// 离境那一步跨区，进口单同样不管——进口国海关放行不是货离开中国的前提。但过关务边界要有这一侧的案可依：只有一张外国的单，
	// 跨区那一道与一张单都没有的包裹一样答未决，不因为有进口单就让没报出口的货出境。
	handover, err := domain.NewHandoverIntent(
		mustValue(t, domain.NewNetworkNodeReference, "SYN-NODE-SZX-GATE"), mustValue(t, domain.NewNetworkNodeReference, "SYN-NODE-LAX-HUB"))
	if err != nil {
		t.Fatalf("构造交出意图：%v", err)
	}
	command := admissionCommand(t, "SYN-NODE-SHA-HUB", "SYN-NODE-SZX-GATE")
	command.Intent = handover
	result, err = fixture.handler(t).Handle(t.Context(), command)
	if err != nil {
		t.Fatalf("判：%v", err)
	}
	judgement, _ = judged(t, result)
	if judgement.Answer() != domain.AdmissionUndecided ||
		onlyCause(t, judgement, domain.CrossCustomsMovement).Cause != domain.CauseCustomsScopeUnresolved ||
		onlyCause(t, judgement, domain.OutboundRelease).Cause != domain.CauseOutsideCaseJurisdiction {
		t.Fatalf("只有进口单时深圳交出去洛杉矶 = %s %+v", judgement.Answer(), judgement.Findings())
	}

	// 出口单也立了：离境照出口单读，出口没放行就阻断（一道里只留最重的依据，进口单那条「不管」被压下）。
	fixture.scopes.scope.Units = append(fixture.scopes.scope.Units, domain.UnitScope{
		Scope:        mustValue(t, domain.NewDecisionScopeReference, "SYN-UNIT-CN-EXPORT-01"),
		Procedure:    mustValue(t, domain.NewCustomsProcedureReference, "SYN-PROC-CN-EXPORT"),
		Jurisdiction: mustValue(t, domain.NewRegulatoryJurisdictionReference, "SYN-JUR-CN"),
		Direction:    domain.ExportManifest,
	})
	fixture.coverages.countries["SYN-JUR-CN"] = []string{"CN"}
	result, err = fixture.handler(t).Handle(t.Context(), command)
	if err != nil {
		t.Fatalf("判：%v", err)
	}
	judgement, _ = judged(t, result)
	for _, action := range []domain.GuardedAction{domain.CrossCustomsMovement, domain.OutboundRelease} {
		if basis := onlyCause(t, judgement, action); judgement.Answer() != domain.AdmissionBlocked ||
			basis.Cause != domain.CauseReleaseNotReceived || basis.Scope.String() != "SYN-UNIT-CN-EXPORT-01" {
			t.Fatalf("出口单在案时深圳交出去洛杉矶 %s = %s %+v", action, judgement.Answer(), basis)
		}
	}
}

// 只在别国辖区里有案，跨区判不出（下一站没登区域）时与不在册的一样：跨境租户上这一道答未配置并指名那一站，不放过。
func TestAForeignCaseAloneDoesNotExcuseAnUnregisteredOnwardNode(t *testing.T) {
	fixture := importFixture(t)
	result, err := fixture.handler(t).Handle(t.Context(), admissionCommand(t, "SYN-NODE-SHA-HUB", "SYN-NODE-NOWHERE"))
	if err != nil {
		t.Fatalf("判：%v", err)
	}
	judgement, _ := judged(t, result)
	basis := onlyCause(t, judgement, domain.CrossCustomsMovement)
	if judgement.Answer() != domain.AdmissionNotConfigured || basis.Cause != domain.CauseNodeZoneNotRegistered ||
		!slices.Equal(basis.Sources, []string{"SYN-NODE-NOWHERE"}) {
		t.Fatalf("下一站没登区域 = %s %+v", judgement.Answer(), judgement.Findings())
	}
}

// 覆盖名单之外、却是这件包裹进口国的地方（海外属地）照旧在这张单的辖区里：寄往波多黎各的件立了美国进口单，波多黎各网点上
// 照读门禁；同一件在中国照旧不管。
func TestTheParcelsOwnCountryStaysInTheCaseJurisdiction(t *testing.T) {
	fixture := importFixture(t)
	fixture.zones.zones["SYN-NODE-SJU-HUB"], fixture.zones.zones["SYN-NODE-PR-LM"] = "PR", "PR"
	fixture.parcels.countries.Delivery = "PR"
	result, err := fixture.handler(t).Handle(t.Context(), admissionCommand(t, "SYN-NODE-SJU-HUB", "SYN-NODE-PR-LM"))
	if err != nil {
		t.Fatalf("判：%v", err)
	}
	if judgement, _ := judged(t, result); judgement.Answer() != domain.AdmissionBlocked ||
		onlyCause(t, judgement, domain.LoadingDeparture).Cause != domain.CauseReleaseNotReceived {
		t.Fatalf("波多黎各境内出发、没放行 = %s %+v", judgement.Answer(), judgement.Findings())
	}
	result, err = fixture.handler(t).Handle(t.Context(), admissionCommand(t, "SYN-NODE-SHA-HUB", "SYN-NODE-SZX-GATE"))
	if err != nil {
		t.Fatalf("判：%v", err)
	}
	if judgement, _ := judged(t, result); judgement.Answer() != domain.AdmissionNotGuarded {
		t.Fatalf("同一件在中国 = %s %+v", judgement.Answer(), judgement.Findings())
	}
}

// 到了进口国，进口单照常读门禁：没有放行就阻断。交付意图不问跨区，这一步所在网点的区域另读一次。
func TestAnImportCaseGatesActionsOnceTheParcelIsInTheImportCountry(t *testing.T) {
	fixture := importFixture(t)
	result, err := fixture.handler(t).Handle(t.Context(), admissionCommand(t, "SYN-NODE-LAX-HUB", "SYN-NODE-US-LM"))
	if err != nil {
		t.Fatalf("判：%v", err)
	}
	judgement, _ := judged(t, result)
	if judgement.Answer() != domain.AdmissionBlocked || onlyCause(t, judgement, domain.LoadingDeparture).Cause != domain.CauseReleaseNotReceived {
		t.Fatalf("洛杉矶出发、美国海关没放行 = %s %+v", judgement.Answer(), judgement.Findings())
	}

	delivery, err := domain.NewDeliveryIntent(mustValue(t, domain.NewNetworkNodeReference, "SYN-NODE-US-LM"))
	if err != nil {
		t.Fatalf("构造交付意图：%v", err)
	}
	command := admissionCommand(t, "SYN-NODE-LAX-HUB", "SYN-NODE-US-LM")
	command.Intent = delivery
	result, err = fixture.handler(t).Handle(t.Context(), command)
	if err != nil {
		t.Fatalf("判：%v", err)
	}
	judgement, _ = judged(t, result)
	if judgement.Answer() != domain.AdmissionBlocked || onlyCause(t, judgement, domain.FinalDelivery).Cause != domain.CauseReleaseNotReceived {
		t.Fatalf("美国境内交付、没放行 = %s %+v", judgement.Answer(), judgement.Findings())
	}
}

// 判不准就照旧读门禁：区域写的不是国家码、辖区没登覆盖、案件没读回辖区或方向、包裹的那一国读不出，都不挪。
func TestUncertainJurisdictionKeepsTheGate(t *testing.T) {
	for name, adjust := range map[string]func(*admissionFixture){
		"区域不是国家码": func(fixture *admissionFixture) {
			fixture.zones.zones["SYN-NODE-SHA-HUB"], fixture.zones.zones["SYN-NODE-SZX-GATE"] = "SYN-ZONE-CN", "SYN-ZONE-CN"
		},
		"辖区没登覆盖": func(fixture *admissionFixture) { fixture.coverages.countries = nil },
		"案件没读回辖区": func(fixture *admissionFixture) {
			fixture.scopes.scope.Units[0].Jurisdiction = domain.RegulatoryJurisdictionReference{}
		},
		"案件没读回方向": func(fixture *admissionFixture) {
			fixture.scopes.scope.Units[0].Direction = domain.ManifestDirectionInvalid
		},
		"包裹国家读不出": func(fixture *admissionFixture) { fixture.parcels.found = false },
		"包裹没报收件国": func(fixture *admissionFixture) { fixture.parcels.countries.Delivery = "" },
	} {
		t.Run(name, func(t *testing.T) {
			fixture := importFixture(t)
			adjust(fixture)
			result, err := fixture.handler(t).Handle(t.Context(), admissionCommand(t, "SYN-NODE-SHA-HUB", "SYN-NODE-SZX-GATE"))
			if err != nil {
				t.Fatalf("判：%v", err)
			}
			judgement, _ := judged(t, result)
			if judgement.Answer() != domain.AdmissionBlocked {
				t.Fatalf("判不准时该照旧读门禁 = %s %+v", judgement.Answer(), judgement.Findings())
			}
		})
	}
}

// 在案未成单元的进口单：出口国网点上不答未决（否则立了单就把货扣在出口国），进口国网点上照旧答未决。
func TestAnImportCaseWithoutUnitDoesNotHoldTheParcelInTheExportCountry(t *testing.T) {
	fixture := importFixture(t)
	fixture.scopes.scope.Units = nil
	fixture.scopes.scope.CasesWithoutUnit = []domain.CaseScope{{
		Procedure:    mustValue(t, domain.NewCustomsProcedureReference, "SYN-PROC-US-ENTRY-11"),
		Jurisdiction: mustValue(t, domain.NewRegulatoryJurisdictionReference, "SYN-JUR-US"),
		Direction:    domain.ImportManifest,
	}}
	for from, want := range map[string]domain.AdmissionAnswer{
		"SYN-NODE-SHA-HUB": domain.AdmissionNotGuarded,
		"SYN-NODE-LAX-HUB": domain.AdmissionUndecided,
	} {
		to := map[string]string{"SYN-NODE-SHA-HUB": "SYN-NODE-SZX-GATE", "SYN-NODE-LAX-HUB": "SYN-NODE-US-LM"}[from]
		result, err := fixture.handler(t).Handle(t.Context(), admissionCommand(t, from, to))
		if err != nil {
			t.Fatalf("判：%v", err)
		}
		if judgement, _ := judged(t, result); judgement.Answer() != want {
			t.Fatalf("%s 出发 = %s，want %s：%+v", from, judgement.Answer(), want, judgement.Findings())
		}
	}
}

// 覆盖或包裹国家读不动就停在折叠前、指名那一口；不在案的对象、网点区域当不成国家码的一步，两口都不读——没用这套登法的
// 租户不该被它们挡住。
func TestCoverageIsReadOnlyForObjectsInBooksAndAnOutageStopsTheJudgement(t *testing.T) {
	fixture := newAdmissionFixture()
	if _, err := fixture.handler(t).Handle(t.Context(), admissionCommand(t, "SYN-NODE-SHA-HUB", "SYN-NODE-SZX-GATE")); err != nil {
		t.Fatalf("判：%v", err)
	}
	if fixture.coverages.asked != 0 || fixture.parcels.asked != 0 {
		t.Fatalf("不在案的对象不该读覆盖与包裹国家：%d %d", fixture.coverages.asked, fixture.parcels.asked)
	}

	fixture = importFixture(t)
	fixture.zones.zones["SYN-NODE-SHA-HUB"] = "SYN-ZONE-CN"
	fixture.coverages.err, fixture.parcels.err = errors.New("coverage down"), errors.New("parcels down")
	result, err := fixture.handler(t).Handle(t.Context(), admissionCommand(t, "SYN-NODE-SHA-HUB", "SYN-NODE-SZX-GATE"))
	if err != nil || result.Outcome() == application.ActionAdmissionUnreadable || fixture.coverages.asked != 0 || fixture.parcels.asked != 0 {
		t.Fatalf("区域不是国家码时两口都不该读 = %s / %s，%d %d，err = %v",
			result.Outcome(), result.UnreadableReason(), fixture.coverages.asked, fixture.parcels.asked, err)
	}

	fixture = importFixture(t)
	fixture.parcels.err = errors.New("parcels down")
	result, err = fixture.handler(t).Handle(t.Context(), admissionCommand(t, "SYN-NODE-SHA-HUB", "SYN-NODE-SZX-GATE"))
	if err != nil || result.Outcome() != application.ActionAdmissionUnreadable ||
		result.UnreadableReason() != application.ParcelCountryViewUnavailable {
		t.Fatalf("包裹国家读不动 = %s / %s，err = %v", result.Outcome(), result.UnreadableReason(), err)
	}

	fixture = importFixture(t)
	fixture.coverages.err = errors.New("coverage down")
	result, err = fixture.handler(t).Handle(t.Context(), admissionCommand(t, "SYN-NODE-SHA-HUB", "SYN-NODE-SZX-GATE"))
	if err != nil || result.Outcome() != application.ActionAdmissionUnreadable ||
		result.UnreadableReason() != application.JurisdictionCoverageViewUnavailable {
		t.Fatalf("覆盖读不动 = %s / %s，err = %v", result.Outcome(), result.UnreadableReason(), err)
	}
}

// 货进了收件国、那一国的进口答要建案，它却还不在任何进口清关单里：在那一国的每一步答未决并指名国家与辖区——没立单就没有可等
// 的放行，不能因为「不在册」或手上只有一张出口单就放过去。立了进口单之后照那张单的门禁读。
func TestAParcelInTheImportCountryWaitsForItsImportCase(t *testing.T) {
	usImport := ports.CaseRequirementRuleEntry{
		Jurisdiction: mustValue(t, domain.NewRegulatoryJurisdictionReference, "SYN-JUR-US"),
		Direction:    domain.ImportManifest,
		Procedure:    mustValue(t, domain.NewCustomsProcedureReference, "SYN-PROC-US-ENTRY-11"),
		Judgment:     ports.CaseRequirementJudgment{Required: true, Basis: "SYN-BASIS-SERVICE-TERMS"},
	}
	exportUnit := domain.UnitScope{
		Scope:        mustValue(t, domain.NewDecisionScopeReference, "SYN-UNIT-CN-EXPORT-01"),
		Procedure:    mustValue(t, domain.NewCustomsProcedureReference, "SYN-PROC-CN-EXPORT"),
		Jurisdiction: mustValue(t, domain.NewRegulatoryJurisdictionReference, "SYN-JUR-CN"),
		Direction:    domain.ExportManifest,
	}
	for name, units := range map[string][]domain.UnitScope{"一张单都没有": nil, "只有出口单": {exportUnit}} {
		t.Run(name, func(t *testing.T) {
			fixture := importFixture(t)
			fixture.scopes.scope.Units = units
			fixture.coverages.countries["SYN-JUR-CN"] = []string{"CN"}
			fixture.caseRequired.rules = []ports.CaseRequirementRuleEntry{usImport}
			result, err := fixture.handler(t).Handle(t.Context(), admissionCommand(t, "SYN-NODE-LAX-HUB", "SYN-NODE-US-LM"))
			if err != nil {
				t.Fatalf("判：%v", err)
			}
			judgement, _ := judged(t, result)
			basis := onlyCause(t, judgement, domain.LoadingDeparture)
			if judgement.Answer() != domain.AdmissionUndecided || basis.Cause != domain.CauseImportCaseNotEstablished ||
				!slices.Equal(basis.Sources, []string{"SYN-JUR-US", "US"}) {
				t.Fatalf("洛杉矶出发、没有进口单 = %s %+v", judgement.Answer(), judgement.Findings())
			}
		})
	}

	fixture := importFixture(t)
	fixture.caseRequired.rules = []ports.CaseRequirementRuleEntry{usImport}
	result, err := fixture.handler(t).Handle(t.Context(), admissionCommand(t, "SYN-NODE-LAX-HUB", "SYN-NODE-US-LM"))
	if err != nil {
		t.Fatalf("判：%v", err)
	}
	if judgement, _ := judged(t, result); judgement.Answer() != domain.AdmissionBlocked ||
		onlyCause(t, judgement, domain.LoadingDeparture).Cause != domain.CauseReleaseNotReceived {
		t.Fatalf("进口单立了就照它的门禁读 = %s %+v", judgement.Answer(), judgement.Findings())
	}
}

// 要不要等进口单只在收件国问：出口国境内的段不等（离境那一道跨区自有这一侧的案可依），规则册一次都不读；覆盖到不了这一国的
// 进口规则不算；规则册读不动就停在折叠前、指名那一口。
func TestTheImportCaseIsAskedOnlyInTheDeliveryCountry(t *testing.T) {
	usImport := ports.CaseRequirementRuleEntry{
		Jurisdiction: mustValue(t, domain.NewRegulatoryJurisdictionReference, "SYN-JUR-US"),
		Direction:    domain.ImportManifest,
		Judgment:     ports.CaseRequirementJudgment{Required: true, Basis: "SYN-BASIS-SERVICE-TERMS"},
	}
	fixture := importFixture(t)
	fixture.scopes.scope.Units = nil
	fixture.caseRequired.rules = []ports.CaseRequirementRuleEntry{usImport}
	result, err := fixture.handler(t).Handle(t.Context(), admissionCommand(t, "SYN-NODE-SHA-HUB", "SYN-NODE-SZX-GATE"))
	if err != nil {
		t.Fatalf("判：%v", err)
	}
	if judgement, _ := judged(t, result); judgement.Answer() != domain.AdmissionNotGuarded || fixture.caseRequired.rulesAsked != 0 {
		t.Fatalf("出口国境内不等进口单、不读规则 = %s，读了 %d 次", judgement.Answer(), fixture.caseRequired.rulesAsked)
	}

	fixture.coverages.countries["SYN-JUR-US"] = []string{"CA"}
	result, err = fixture.handler(t).Handle(t.Context(), admissionCommand(t, "SYN-NODE-LAX-HUB", "SYN-NODE-US-LM"))
	if err != nil {
		t.Fatalf("判：%v", err)
	}
	if judgement, _ := judged(t, result); judgement.Answer() != domain.AdmissionNotGuarded {
		t.Fatalf("覆盖到不了美国的进口规则不算 = %s %+v", judgement.Answer(), judgement.Findings())
	}

	fixture.caseRequired.rulesErr = errors.New("rules down")
	result, err = fixture.handler(t).Handle(t.Context(), admissionCommand(t, "SYN-NODE-LAX-HUB", "SYN-NODE-US-LM"))
	if err != nil || result.Outcome() != application.ActionAdmissionUnreadable ||
		result.UnreadableReason() != application.CaseRequirementDeclarationUnavailable {
		t.Fatalf("规则册读不动 = %s / %s，err = %v", result.Outcome(), result.UnreadableReason(), err)
	}
}

// 寄件国的出口声明了不用立清关单：离境那一道不受门禁，指名国家与辖区；手上另有一张收件国的进口单也一样。声明说不准或另有要立的，
// 照旧等立案；限制照样挡得住；手上有这一侧的单就照那张单读。
func TestAnExportDeclaredCaseFreeLeavesTheCountry(t *testing.T) {
	rule := func(jurisdiction string, direction domain.ManifestDirection, required bool) ports.CaseRequirementRuleEntry {
		return ports.CaseRequirementRuleEntry{
			Jurisdiction: mustValue(t, domain.NewRegulatoryJurisdictionReference, jurisdiction),
			Direction:    direction,
			Judgment:     ports.CaseRequirementJudgment{Required: required, Basis: "SYN-BASIS-SERVICE-TERMS"},
		}
	}
	leaving := func(t *testing.T, adjust func(*admissionFixture)) domain.ActionAdmissionJudgement {
		t.Helper()
		fixture := importFixture(t)
		fixture.scopes.scope.Units = nil
		fixture.coverages.countries["SYN-JUR-CN"] = []string{"CN"}
		fixture.caseRequired.rules = []ports.CaseRequirementRuleEntry{rule("SYN-JUR-CN", domain.ExportManifest, false)}
		adjust(fixture)
		result, err := fixture.handler(t).Handle(t.Context(), admissionCommand(t, "SYN-NODE-SZX-GATE", "SYN-NODE-LAX-HUB"))
		if err != nil {
			t.Fatalf("判：%v", err)
		}
		judgement, _ := judged(t, result)
		return judgement
	}

	importUnit := importFixture(t).scopes.scope.Units
	for name, adjust := range map[string]func(*admissionFixture){
		"一张单都没有": func(*admissionFixture) {},
		"先立了进口单": func(fixture *admissionFixture) { fixture.scopes.scope.Units = importUnit },
		"别国的出口要立": func(fixture *admissionFixture) {
			fixture.coverages.countries["SYN-JUR-SG"] = []string{"SG"}
			fixture.caseRequired.rules = append(fixture.caseRequired.rules, rule("SYN-JUR-SG", domain.ExportManifest, true))
		},
	} {
		t.Run(name, func(t *testing.T) {
			judgement := leaving(t, adjust)
			if judgement.Answer() != domain.AdmissionNotGuarded {
				t.Fatalf("声明了不用立，离境 = %s %+v", judgement.Answer(), judgement.Findings())
			}
			if !slices.ContainsFunc(judgement.Findings(), func(finding domain.ActionAdmissionFinding) bool {
				return finding.Action == domain.CrossCustomsMovement && slices.ContainsFunc(finding.Bases, func(basis domain.AdmissionBasis) bool {
					return basis.Cause == domain.CauseExportCaseNotRequired && slices.Equal(basis.Sources, []string{"CN", "SYN-JUR-CN"})
				})
			}) {
				t.Fatalf("要指名国家与辖区：%+v", judgement.Findings())
			}
		})
	}

	for name, adjust := range map[string]func(*admissionFixture){
		"没登规则": func(fixture *admissionFixture) { fixture.caseRequired.rules = nil },
		"另有要立的": func(fixture *admissionFixture) {
			fixture.caseRequired.rules = append(fixture.caseRequired.rules, rule("SYN-JUR-CN", domain.ExportManifest, true))
		},
		"辖区没登覆盖": func(fixture *admissionFixture) { delete(fixture.coverages.countries, "SYN-JUR-CN") },
		"要立的那一条辖区没登覆盖": func(fixture *admissionFixture) {
			fixture.caseRequired.rules = append(fixture.caseRequired.rules, rule("SYN-JUR-ANY", domain.ExportManifest, true))
		},
		"只声明了进口": func(fixture *admissionFixture) {
			fixture.caseRequired.rules = []ports.CaseRequirementRuleEntry{rule("SYN-JUR-CN", domain.ImportManifest, false)}
		},
		"寄件国读不出": func(fixture *admissionFixture) { fixture.parcels.found = false },
		"从别国转出去": func(fixture *admissionFixture) { fixture.parcels.countries.Sender = "SG" },
	} {
		t.Run(name, func(t *testing.T) {
			judgement := leaving(t, adjust)
			basis := onlyCause(t, judgement, domain.CrossCustomsMovement)
			if judgement.Answer() != domain.AdmissionUndecided || basis.Cause != domain.CauseCustomsScopeUnresolved {
				t.Fatalf("说不准就照旧等立案 = %s %+v", judgement.Answer(), judgement.Findings())
			}
		})
	}

	cased := leaving(t, func(fixture *admissionFixture) {
		fixture.scopes.scope.Units = []domain.UnitScope{{
			Scope:        mustValue(t, domain.NewDecisionScopeReference, "SYN-UNIT-CN-EXPORT-01"),
			Procedure:    mustValue(t, domain.NewCustomsProcedureReference, "SYN-PROC-CN-EXPORT"),
			Jurisdiction: mustValue(t, domain.NewRegulatoryJurisdictionReference, "SYN-JUR-CN"),
			Direction:    domain.ExportManifest,
		}}
	})
	if cased.Answer() != domain.AdmissionBlocked {
		t.Fatalf("手上有出口单就照它的门禁读 = %s %+v", cased.Answer(), cased.Findings())
	}
}
