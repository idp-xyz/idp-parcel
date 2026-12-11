package application_test

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/customscompliance/application"
	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/customscompliance/ports"
)

var pendingCaseAt = time.Date(2026, 12, 10, 8, 0, 0, 0, time.UTC)

type requiredRulesDouble struct {
	rules []ports.CaseRequirementRuleEntry
	err   error
}

func (double *requiredRulesDouble) ListRequiredCaseRules(context.Context, domain.TenantID) ([]ports.CaseRequirementRuleEntry, error) {
	return double.rules, double.err
}

// crossBorderDouble 按游标切片作答，记下问了几次。parcels 照提供方的答法排：最近建单的在前。
type crossBorderDouble struct {
	parcels []ports.CrossBorderParcel
	err     error
	asked   int
}

func (double *crossBorderDouble) ListCrossBorderAcceptedParcelsNewestFirst(
	_ context.Context, _ domain.TenantID, olderThan *ports.CrossBorderParcelCursor, limit int,
) ([]ports.CrossBorderParcel, error) {
	double.asked++
	if double.err != nil {
		return nil, double.err
	}
	start := 0
	if olderThan != nil {
		for index, parcel := range double.parcels {
			if parcel.Parcel == olderThan.Parcel {
				start = index + 1
			}
		}
	}
	end := min(start+limit, len(double.parcels))
	return double.parcels[start:end], nil
}

type caseDirectionsDouble struct {
	in  map[string][]domain.ManifestDirection
	err error
}

func (double *caseDirectionsDouble) CaseDirectionsOfParcels(
	context.Context, domain.TenantID, []string,
) (map[string][]domain.ManifestDirection, error) {
	return double.in, double.err
}

func requiredRule(t *testing.T, jurisdiction string, direction domain.ManifestDirection, procedure string) ports.CaseRequirementRuleEntry {
	t.Helper()
	return ports.CaseRequirementRuleEntry{
		Jurisdiction: mustValue(t, domain.NewRegulatoryJurisdictionReference, jurisdiction),
		Direction:    direction,
		Procedure:    mustValue(t, domain.NewCustomsProcedureReference, procedure),
		Judgment:     ports.CaseRequirementJudgment{Required: true, Basis: "SYN-BASIS-SERVICE-TERMS"},
	}
}

func crossBorderParcel(parcel, sender, delivery string) ports.CrossBorderParcel {
	return ports.CrossBorderParcel{
		ShipmentRequest: "SYN-SR-" + parcel, DocumentNumber: "SYN-P-" + parcel, Customer: "SYN-ACCOUNT-01",
		Parcel: parcel, SenderCountry: sender, DeliveryCountry: delivery, SubmittedAt: pendingCaseAt,
	}
}

func pendingHandler(t *testing.T, rules *requiredRulesDouble, parcels *crossBorderDouble, cases *caseDirectionsDouble) *application.ListPendingCaseParcelsHandler {
	t.Helper()
	handler, err := application.NewListPendingCaseParcelsHandler(application.ListPendingCaseParcelsDeps{Rules: rules, Parcels: parcels, Cases: cases})
	if err != nil {
		t.Fatalf("构造待建清关单编排：%v", err)
	}
	return handler
}

func listPending(t *testing.T, handler *application.ListPendingCaseParcelsHandler, limit int) application.PendingCaseParcels {
	t.Helper()
	listed, err := handler.ListPendingCaseParcels(t.Context(), mustValue(t, domain.NewTenantID, "SYN-TENANT-01"), limit)
	if err != nil {
		t.Fatalf("列待建清关单：%v", err)
	}
	return listed
}

// 出口、进口各按自己方向的规则列：只登了出口要建案的租户只列出口一侧；那一侧已在清关单里的不再列，另一侧照列；同一方向登了
// 几条规则时都作候选交出，不按辖区名猜国家。
func TestPendingCaseParcelsListEachSideThatARequiredRuleCoversAndNoCaseHolds(t *testing.T) {
	rules := &requiredRulesDouble{rules: []ports.CaseRequirementRuleEntry{
		requiredRule(t, "SYN-JUR-CN", domain.ExportManifest, "SYN-PROC-CN-EXPORT"),
		requiredRule(t, "SYN-JUR-SG", domain.ImportManifest, "SYN-PROC-SG-IMPORT"),
		requiredRule(t, "SYN-JUR-MY", domain.ImportManifest, "SYN-PROC-MY-IMPORT"),
	}}
	parcels := &crossBorderDouble{parcels: []ports.CrossBorderParcel{
		crossBorderParcel("SYN-PCL-01", "CN", "SG"),
		crossBorderParcel("SYN-PCL-02", "CN", "SG"),
	}}
	cases := &caseDirectionsDouble{in: map[string][]domain.ManifestDirection{"SYN-PCL-02": {domain.ExportManifest}}}
	listed := listPending(t, pendingHandler(t, rules, parcels, cases), 50)

	if listed.RequiredRules != 3 || listed.Truncated || len(listed.Rows) != 3 {
		t.Fatalf("要三行（01 出口、01 进口、02 进口）：%+v", listed)
	}
	export, imported, second := listed.Rows[0], listed.Rows[1], listed.Rows[2]
	if export.Parcel != "SYN-PCL-01" || export.Direction != domain.ExportManifest || export.Country != "CN" ||
		len(export.Candidates) != 1 || export.Candidates[0].Jurisdiction != "SYN-JUR-CN" || export.Candidates[0].Procedure != "SYN-PROC-CN-EXPORT" ||
		export.DocumentNumber != "SYN-P-SYN-PCL-01" {
		t.Fatalf("出口一侧 = %+v", export)
	}
	if imported.Direction != domain.ImportManifest || imported.Country != "SG" || len(imported.Candidates) != 2 {
		t.Fatalf("进口一侧要带两条候选、国家取收件国：%+v", imported)
	}
	if second.Parcel != "SYN-PCL-02" || second.Direction != domain.ImportManifest {
		t.Fatalf("02 出口已在清关单里，只剩进口：%+v", second)
	}

	exportOnly := &requiredRulesDouble{rules: rules.rules[:1]}
	if listed := listPending(t, pendingHandler(t, exportOnly, parcels, cases), 50); len(listed.Rows) != 1 || listed.Rows[0].Parcel != "SYN-PCL-01" {
		t.Fatalf("只登了出口要建案：%+v", listed.Rows)
	}
}

// 没有答要建案的规则就不扫包裹，答零条规则——页面据此说「没登规则」，不说「都建了」。
func TestPendingCaseParcelsAreEmptyWithoutAnyRequiredRule(t *testing.T) {
	parcels := &crossBorderDouble{parcels: []ports.CrossBorderParcel{crossBorderParcel("SYN-PCL-01", "CN", "SG")}}
	listed := listPending(t, pendingHandler(t, &requiredRulesDouble{}, parcels, &caseDirectionsDouble{}), 50)
	if listed.RequiredRules != 0 || len(listed.Rows) != 0 || listed.Truncated || parcels.asked != 0 {
		t.Fatalf("= %+v，问了包裹 %d 次", listed, parcels.asked)
	}
}

// 行数到上限即答截断；跨境包裹按页翻到底，不只看第一页。
func TestPendingCaseParcelsTruncateAtTheLimitAndPageThroughTheSource(t *testing.T) {
	rules := &requiredRulesDouble{rules: []ports.CaseRequirementRuleEntry{requiredRule(t, "SYN-JUR-CN", domain.ExportManifest, "SYN-PROC-CN-EXPORT")}}
	many := make([]ports.CrossBorderParcel, 0, 450)
	for index := range 450 {
		many = append(many, crossBorderParcel(fmt.Sprintf("SYN-PCL-%04d", index), "CN", "SG"))
	}
	parcels := &crossBorderDouble{parcels: many}
	if listed := listPending(t, pendingHandler(t, rules, parcels, &caseDirectionsDouble{}), 3); len(listed.Rows) != 3 || !listed.Truncated {
		t.Fatalf("上限三行 = %d 行，截断 %v", len(listed.Rows), listed.Truncated)
	}

	parcels = &crossBorderDouble{parcels: many}
	listed := listPending(t, pendingHandler(t, rules, parcels, &caseDirectionsDouble{}), 1000)
	if len(listed.Rows) != 450 || listed.Truncated || listed.OlderUnscanned || parcels.asked != 3 || listed.Rows[449].Parcel != "SYN-PCL-0449" {
		t.Fatalf("要翻三页列全 450 行：%d 行，截断 %v，问了 %d 次", len(listed.Rows), listed.Truncated, parcels.asked)
	}
}

// newestFirstParcels 照提供方的答法排：fresh 件新受理的在前（按分钟往前），其后 history 件早年受理的（按小时往前）。
// casedFresh 为真时新受理的出口一侧也已建案；早年的出口一侧一律已建案。
func newestFirstParcels(fresh, history int, casedFresh bool) ([]ports.CrossBorderParcel, map[string][]domain.ManifestDirection) {
	parcels := make([]ports.CrossBorderParcel, 0, fresh+history)
	cased := map[string][]domain.ManifestDirection{}
	for index := range fresh {
		parcel := crossBorderParcel(fmt.Sprintf("SYN-PCL-NEW-%d", index), "CN", "SG")
		parcel.SubmittedAt = pendingCaseAt.Add(-time.Duration(index) * time.Minute)
		parcels = append(parcels, parcel)
		if casedFresh {
			cased[parcel.Parcel] = []domain.ManifestDirection{domain.ExportManifest}
		}
	}
	for index := range history {
		parcel := crossBorderParcel(fmt.Sprintf("SYN-PCL-OLD-%04d", index), "CN", "SG")
		parcel.SubmittedAt = pendingCaseAt.Add(-time.Duration(index+1) * time.Hour)
		parcels = append(parcels, parcel)
		cased[parcel.Parcel] = []domain.ManifestDirection{domain.ExportManifest}
	}
	return parcels, cased
}

// 早年受理的都建了清关单、多过扫描上限，新受理还没建的照样列出，按等得最久的在前；扫满上限而更早的还有，照实答更早的没查。
// 从最早扫起时，这里答的是零行。
func TestPendingCaseParcelsScanTheNewestWindowSoCasedHistoryCannotHideNewArrivals(t *testing.T) {
	rules := &requiredRulesDouble{rules: []ports.CaseRequirementRuleEntry{requiredRule(t, "SYN-JUR-CN", domain.ExportManifest, "SYN-PROC-CN-EXPORT")}}

	newest, cased := newestFirstParcels(3, 5100, false)
	parcels := &crossBorderDouble{parcels: newest}
	listed := listPending(t, pendingHandler(t, rules, parcels, &caseDirectionsDouble{in: cased}), 50)
	if len(listed.Rows) != 3 || !listed.OlderUnscanned || !listed.Truncated || parcels.asked != 25 {
		t.Fatalf("要列新受理的三行、答更早的没查：%d 行，更早没查 %v，截断 %v，问了 %d 次",
			len(listed.Rows), listed.OlderUnscanned, listed.Truncated, parcels.asked)
	}
	if got := []string{listed.Rows[0].Parcel, listed.Rows[1].Parcel, listed.Rows[2].Parcel}; got[0] != "SYN-PCL-NEW-2" || got[2] != "SYN-PCL-NEW-0" {
		t.Fatalf("等得最久的在前：%v", got)
	}

	// 都建了而更早的没查：空清单与「都建了」分得开。
	newest, cased = newestFirstParcels(3, 5100, true)
	listed = listPending(t, pendingHandler(t, rules, &crossBorderDouble{parcels: newest}, &caseDirectionsDouble{in: cased}), 50)
	if len(listed.Rows) != 0 || !listed.OlderUnscanned || !listed.Truncated {
		t.Fatalf("空清单要答更早的没查：%+v", listed)
	}

	// 恰好扫满上限那么多件就扫完了：不答更早的没查。
	newest, cased = newestFirstParcels(0, 5000, false)
	parcels = &crossBorderDouble{parcels: newest}
	listed = listPending(t, pendingHandler(t, rules, parcels, &caseDirectionsDouble{in: cased}), 50)
	if len(listed.Rows) != 0 || listed.OlderUnscanned || listed.Truncated || parcels.asked != 25 {
		t.Fatalf("恰好扫完：%d 行，更早没查 %v，截断 %v，问了 %d 次", len(listed.Rows), listed.OlderUnscanned, listed.Truncated, parcels.asked)
	}
}

// 任一口读不动整次报错，不交半份清单；构造门拒 nil。
func TestPendingCaseParcelsRefuseToAnswerFromAPartialRead(t *testing.T) {
	failure := errors.New("dependency down")
	rules := &requiredRulesDouble{rules: []ports.CaseRequirementRuleEntry{requiredRule(t, "SYN-JUR-CN", domain.ExportManifest, "SYN-PROC-CN-EXPORT")}}
	parcels := []ports.CrossBorderParcel{crossBorderParcel("SYN-PCL-01", "CN", "SG")}
	tenant := mustValue(t, domain.NewTenantID, "SYN-TENANT-01")
	for name, handler := range map[string]*application.ListPendingCaseParcelsHandler{
		"规则册":  pendingHandler(t, &requiredRulesDouble{err: failure}, &crossBorderDouble{parcels: parcels}, &caseDirectionsDouble{}),
		"跨境包裹": pendingHandler(t, rules, &crossBorderDouble{err: failure}, &caseDirectionsDouble{}),
		"案件册":  pendingHandler(t, rules, &crossBorderDouble{parcels: parcels}, &caseDirectionsDouble{err: failure}),
	} {
		if _, err := handler.ListPendingCaseParcels(t.Context(), tenant, 50); !errors.Is(err, failure) {
			t.Fatalf("%s读不动：err = %v", name, err)
		}
	}
	if _, err := application.NewListPendingCaseParcelsHandler(application.ListPendingCaseParcelsDeps{}); !errors.Is(err, application.ErrNilDependency) {
		t.Fatalf("缺依赖：err = %v", err)
	}
}
