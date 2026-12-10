package pilotgovernance_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	aipilot "go.idp.xyz/idp-parcel/internal/accessidentity/adapters/pilotgovernance"
	pgapplication "go.idp.xyz/idp-parcel/internal/pilotgovernance/application"
	pgdomain "go.idp.xyz/idp-parcel/internal/pilotgovernance/domain"
)

// 本文件证准入现状（试点治理页「现状」读的那一份）：清单上每一对的现状与准入范围桥对同一对的判断一致——现状说放行的，桥就放行；
// 现状说缺区间、没登对照的，桥都不放行；同键两行同时生效记成对照冲突，桥对它答读不动。对照册与区间册各只读一次。

// ListAdmissionScopeMappings 让对照读口的替身也当整本读口用：按租户交回登过的全部行。
func (book mappingBook) ListAdmissionScopeMappings(_ context.Context, tenantID string) ([]accessidentity.RecordedAdmissionScopeMapping, error) {
	if book.err != nil {
		return nil, book.err
	}
	var listed []accessidentity.RecordedAdmissionScopeMapping
	for _, row := range book.rows {
		if row.Mapping().TenantID() == tenantID {
			listed = append(listed, row)
		}
	}
	return listed, nil
}

func mappingFor(t *testing.T, id string, requirement accessidentity.AdmissionRequirement, scope string) accessidentity.RecordedAdmissionScopeMapping {
	t.Helper()
	interval, err := accessidentity.NewEffectiveInterval(day, time.Time{})
	if err != nil {
		t.Fatal(err)
	}
	mapping, err := accessidentity.NewAdmissionScopeMapping(tenant, id, requirement, scope, interval, "SYN-BASIS-MAPPING")
	if err != nil {
		t.Fatal(err)
	}
	recorded, err := accessidentity.NewRecordedAdmissionScopeMapping(mapping, nil)
	if err != nil {
		t.Fatal(err)
	}
	return recorded
}

func intervalFor(requirement accessidentity.AdmissionRequirement, scope string) pgdomain.AuthorityInterval {
	return pgdomain.AuthorityInterval{
		ObjectScope: scope, Capability: requirement.Capability, FactKind: requirement.FactKind,
		Authority: selfAuthority, From: day,
	}
}

func coverageReport(t *testing.T, mappings mappingBook, intervals *intervalBook) *aipilot.AdmissionCoverageReport {
	t.Helper()
	coverage, err := pgapplication.NewAuthorityCoverage(intervals, selfAuthority)
	if err != nil {
		t.Fatal(err)
	}
	report, err := aipilot.NewAdmissionCoverageReport(mappings, coverage)
	if err != nil {
		t.Fatal(err)
	}
	return report
}

// Covers: 现状逐对与准入范围桥一致；放行、缺区间、没登对照、对照冲突四格各至少出现一次；对象范围只在对照生效时交回。
func TestAdmissionCoverageAgreesWithTheBridgeOnEveryCataloguedRequirement(t *testing.T) {
	goods := accessidentity.AdmissionRequirement{
		Capability: accessidentity.DecisionGoodsRecordOnBehalf.String(),
		FactKind:   accessidentity.DecisionGoodsRecordOnBehalf.String(),
	}
	pick := *accessidentity.WorkFactAdmission(accessidentity.WorkFactPick)
	submission := accessidentity.ShipmentRequestSubmissionAdmission()
	const warehouseScope = "SYN-PILOT-SCOPE/warehouse@v1"
	mappings := mappingBook{rows: []accessidentity.RecordedAdmissionScopeMapping{
		mappingFor(t, "SYN-MAP-LOAD", loadScope, decisionScope),
		mappingFor(t, "SYN-MAP-GOODS", goods, warehouseScope),
		mappingFor(t, "SYN-MAP-PICK", pick, warehouseScope),
		mappingFor(t, "SYN-MAP-SUBMIT-1", submission, decisionScope),
		mappingFor(t, "SYN-MAP-SUBMIT-2", submission, warehouseScope),
	}}
	intervals := &intervalBook{intervals: []pgdomain.AuthorityInterval{
		intervalFor(loadScope, decisionScope),
		intervalFor(goods, warehouseScope),
		intervalFor(submission, decisionScope),
	}}

	answer, err := coverageReport(t, mappings, intervals).AdmissionCoverage(context.Background(), tenant, now)
	if err != nil {
		t.Fatal(err)
	}
	asked := 0
	for _, entry := range accessidentity.AdmissionRequirementCatalogue() {
		if entry.Asked {
			asked++
		}
	}
	if !answer.Configured || len(answer.Standings) != asked {
		t.Fatalf("configured=%v，%d 对，want 清单上有写口问的 %d 对各一格", answer.Configured, len(answer.Standings), asked)
	}
	if intervals.reads != 1 {
		t.Fatalf("区间册读了 %d 次，want 1", intervals.reads)
	}

	scope := bridge(t, mappings, &intervalBook{intervals: intervals.intervals})
	seen := map[accessidentity.AdmissionStandingKind]int{}
	for _, standing := range answer.Standings {
		seen[standing.Kind]++
		if standing.Requirement == (accessidentity.AdmissionRequirement{Capability: accessidentity.CapabilityOperationDecision.String(), FactKind: goods.FactKind}) {
			t.Fatalf("运营决定词下的仓配那一对没有哪一口问，不该列进现状")
		}
		admitted, err := scope.Admits(context.Background(), tenant, standing.Requirement, now)
		switch standing.Kind {
		case accessidentity.AdmissionMappingConflict:
			if err == nil {
				t.Fatalf("%+v：现状记对照冲突，桥却答了 %v", standing.Requirement, admitted)
			}
		default:
			if err != nil {
				t.Fatalf("%+v：%v", standing.Requirement, err)
			}
			if admitted != (standing.Kind == accessidentity.AdmissionAdmitted) {
				t.Fatalf("%+v：现状 %s，桥答 %v", standing.Requirement, standing.Kind, admitted)
			}
		}
		mapped := standing.Kind == accessidentity.AdmissionAdmitted || standing.Kind == accessidentity.AdmissionNotCovered
		if mapped != (standing.ObjectScope != "") {
			t.Fatalf("%+v：现状 %s，对象范围 %q", standing.Requirement, standing.Kind, standing.ObjectScope)
		}
	}
	want := map[accessidentity.AdmissionStandingKind]int{
		accessidentity.AdmissionAdmitted:        2,
		accessidentity.AdmissionNotCovered:      1,
		accessidentity.AdmissionMappingConflict: 1,
	}
	for kind, count := range want {
		if seen[kind] != count {
			t.Fatalf("%s 出现 %d 次，want %d（全部：%v）", kind, seen[kind], count, seen)
		}
	}
	if seen[accessidentity.AdmissionNotMapped] != len(answer.Standings)-4 {
		t.Fatalf("没登对照 %d 对，want 其余 %d 对", seen[accessidentity.AdmissionNotMapped], len(answer.Standings)-4)
	}
}

// Covers: 对照册或区间册读不动交回错误，不折成「都没放行」——折了会让人去登其实早已登好的对照与区间。
func TestAdmissionCoverageFailsWhenEitherBookCannotBeRead(t *testing.T) {
	broken := errors.New("synthetic outage")
	if _, err := coverageReport(t, mappingBook{err: broken}, &intervalBook{}).AdmissionCoverage(context.Background(), tenant, now); !errors.Is(err, broken) {
		t.Fatalf("对照册读不动：err=%v", err)
	}
	mapped := mappingBook{rows: []accessidentity.RecordedAdmissionScopeMapping{mappingFor(t, "SYN-MAP-LOAD", loadScope, decisionScope)}}
	_, err := coverageReport(t, mapped, &intervalBook{err: broken}).AdmissionCoverage(context.Background(), tenant, now)
	if !errors.Is(err, pgapplication.ErrAuthorityCoverageUnavailable) {
		t.Fatalf("区间册读不动：err=%v", err)
	}
}
