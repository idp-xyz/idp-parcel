package postgres_test

import (
	"net/url"
	"reflect"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// seedCost 播一版算出来的成本，结算币种 CNY；supplier 空串即没记下供应商，prior 非空即它纠正那一版。
func (fixture *catalogueFixture) seedCost(t *testing.T, version, occurrence, supplier, prior string, minor int64, withdrawn bool, occurredAt time.Time) {
	t.Helper()
	var priorRef, correction, party any
	if prior != "" {
		priorRef, correction = prior, "PRICING_CORRECTION"
	}
	if supplier != "" {
		party = supplier
	}
	fixture.seed(t, `INSERT INTO settlement_accounting.supplier_expected_cost
		(tenant_id, version, occurrence_id, occurrence_reason, occurrence_version, occurred_at, fee_item, purchase_rule_version, agreement_ref,
		 supplier_party_ref, evaluation_ref, original_currency, original_minor, settlement_currency, settlement_minor, prior_version, correction_reason, withdrawn, recorded_at)
		VALUES ($1, $2, $3, 'ACTUAL_FULFILLMENT', 'V1', $4, 'SYN-FEE-01', 'SYN-RULE-01', 'SYN-AGR-01', $5, 'SYN-BUY-01', 'CNY', $6, 'CNY', $6, $7, $8, $9, $4)`,
		catalogueTenant, version, occurrence, occurredAt, party, minor, priorRef, correction, withdrawn)
}

func (fixture *catalogueFixture) seedOccurrence(t *testing.T, occurrence string, members ...string) {
	t.Helper()
	fixture.seed(t, `INSERT INTO transport_fulfillment.transport_charge_occurrence
		(tenant_id, occurrence_ref, validity_version, journey_ref, legal_entity_ref, provider_ref, agreement_ref,
		 reason, fact_basis, scope_ref, quantity, unit_ref, occurred_at, recorded_at, condition_basis, registered_by)
		VALUES ($1, $2, 'V1', 'SYN-JOURNEY-01', 'SYN-LE-01', 'SYN-SUP-01', 'SYN-AGR-01', 'ACTUAL_FULFILLMENT',
		        'SYN-BASIS', 'SYN-SEG-' || $2, 1, 'piece', $3, $3, 'AGREEMENT_DECLARED', 'SYN-REGISTRAR')`, catalogueTenant, occurrence, catalogueBaseAt)
	for _, member := range members {
		fixture.seed(t, `INSERT INTO transport_fulfillment.transport_charge_occurrence_member (tenant_id, occurrence_ref, validity_version, object_ref)
			VALUES ($1, $2, 'V1', $3)`, catalogueTenant, occurrence, member)
	}
}

func (fixture *catalogueFixture) seedManualCost(t *testing.T, version, supplier string, minor int64, withdrawn bool, parcels ...string) {
	t.Helper()
	if parcels == nil {
		parcels = []string{}
	}
	fixture.seed(t, `INSERT INTO settlement_accounting.supplier_cost_adjustment
		(tenant_id, version, supplier_ref, parcel_ids, incurred_at, fee_item, kind, basis, currency, amount_minor, original, entered_by, registered_at)
		VALUES ($1, $2, $3, $4, $5, 'SYN-FEE-02', 'SERVICE_FEE', 'SYN 5 x 1.00', 'CNY', $6, 'SYN-NOTE', 'OPERATOR/syn#clerk', $5)`,
		catalogueTenant, version, supplier, parcels, catalogueBaseAt.Add(-time.Hour), minor)
	if withdrawn {
		fixture.seed(t, `UPDATE settlement_accounting.supplier_cost_adjustment
			SET withdrawal_reason = 'SYN-DUPLICATE', withdrawn_by = 'OPERATOR/syn#clerk', withdrawn_at = $3 WHERE tenant_id = $1 AND version = $2`,
			catalogueTenant, version, catalogueBaseAt)
	}
}

// billLine 是播账单时的一行：对着哪一版成本，空串即没对上。
type billLine struct {
	expected string
	minor    int64
}

// seedBill 播一版账单，行号从 1 起；金额与成本相同与否不影响这里要数的。
func (fixture *catalogueFixture) seedBill(t *testing.T, claim, version, supplier string, recordedAt time.Time, lines ...billLine) {
	t.Helper()
	expected, minors := make([]string, len(lines)), make([]int64, len(lines))
	for index, line := range lines {
		expected[index], minors[index] = line.expected, line.minor
	}
	fixture.seed(t, `INSERT INTO settlement_accounting.supplier_bill_reception
		(tenant_id, claim_id, claim_version, supplier_ref, legal_entity, period_ref, currency, content_digest, claim, matches, audit_authority_configured, recorded_at)
		SELECT $1, $2, $3, $4, 'SYN-LE-01', '2026-08', 'CNY', 'SYN-DIGEST',
		       jsonb_build_object('received_at', '2026-08-30T09:00:00Z', 'lines',
		           jsonb_agg(jsonb_build_object('line', place::text, 'fee_item', 'SYN-FEE-01', 'claimed_minor', minor) ORDER BY place)),
		       jsonb_agg(jsonb_strip_nulls(jsonb_build_object('line', place::text, 'classification', CASE WHEN expected = '' THEN 'NO_MATCHING_OCCURRENCE' ELSE 'MATCHED' END,
		           'expected', NULLIF(expected, ''), 'claimed_minor', minor, 'expected_minor', CASE WHEN expected = '' THEN 0 ELSE minor END,
		           'basis', CASE WHEN expected = '' THEN 'SYN-SEARCHED' END, 'matched_at', '2026-08-30T09:00:00Z')) ORDER BY place),
		       true, $5
		  FROM unnest($6::text[], $7::bigint[]) WITH ORDINALITY AS l(expected, minor, place)`,
		catalogueTenant, claim, version, supplier, recordedAt, expected, minors)
}

func (fixture *catalogueFixture) seedPassed(t *testing.T, decision, claim, line, expected string, minor int64) {
	t.Helper()
	at := catalogueBaseAt.Add(time.Hour)
	seedAuditedPayable(t, fixture, catalogueTenant, decision, claim, line, minor, nil, nil, at)
	fixture.seed(t, `UPDATE settlement_accounting.audited_payable SET expected_version = $3 WHERE tenant_id = $1 AND payable_id = $2`, catalogueTenant, decision, expected)
	seedAuditDecision(t, fixture, catalogueTenant, decision, claim, line, "PASSED", 0, minor, nil, nil, at)
}

func (fixture *catalogueFixture) seedAuditor(t *testing.T, supplier, auditor string) {
	t.Helper()
	fixture.seed(t, `INSERT INTO settlement_accounting.supplier_audit_authority (tenant_id, supplier_id, legal_entity_id, revision, auditor_id, registered_at)
		VALUES ($1, $2, 'SYN-LE-01', 1, $3, $4)`, catalogueTenant, supplier, auditor, catalogueBaseAt)
}

// Covers: 该付给供应商的成本——算出来的只列链头那一版，与人工登记的合成一份；账单对着被纠正掉的那一版也算这条链上过账单；整行都拒绝了
// 的不算；换了一版的账单只看最新那一版；撤下的、失效的、没记下供应商的各归各的一步。等账单的供应商只合起还在等的那几笔。
func TestSupplierCostsSayWhichStillWaitForABill(t *testing.T) {
	fixture := newCatalogueFixture(t)
	tenant := catalogueTenantID(t, catalogueTenant)
	at := func(hours int) time.Time { return catalogueBaseAt.Add(time.Duration(hours) * time.Hour) }
	fixture.seedOccurrence(t, "SYN-OCC-WAIT", "SYN-PARCEL-02", "SYN-PARCEL-01")
	fixture.seedCost(t, "SYN-WAIT", "SYN-OCC-WAIT", "SYN-SUP-01", "", 1000, false, at(1))
	fixture.seedCost(t, "SYN-OLD", "SYN-OCC-CHAIN", "SYN-SUP-01", "", 2000, false, at(2))
	fixture.seedCost(t, "SYN-NEW", "SYN-OCC-CHAIN", "SYN-SUP-01", "SYN-OLD", 1800, false, at(3))
	fixture.seedCost(t, "SYN-PAID", "SYN-OCC-PAID", "SYN-SUP-01", "", 700, false, at(4))
	fixture.seedCost(t, "SYN-REFUSED", "SYN-OCC-REFUSED", "SYN-SUP-02", "", 300, false, at(5))
	fixture.seedCost(t, "SYN-DROPPED", "SYN-OCC-DROPPED", "SYN-SUP-02", "", 400, false, at(6))
	fixture.seedCost(t, "SYN-NOBODY", "SYN-OCC-NOBODY", "", "", 500, false, at(7))
	fixture.seedCost(t, "SYN-GONE", "SYN-OCC-GONE", "SYN-SUP-01", "", 600, false, at(8))
	fixture.seedCost(t, "SYN-GONE-2", "SYN-OCC-GONE", "SYN-SUP-01", "SYN-GONE", 600, true, at(9))
	fixture.seedManualCost(t, "ADJ/SYN-WAIT", "SYN-SUP-01", 50, false)
	fixture.seedManualCost(t, "ADJ/SYN-OFF", "SYN-SUP-01", 60, true, "SYN-PARCEL-09")

	// 账单一对着被纠正掉的那一版，与已付的；账单二的一行整行拒绝；账单三第一版对着 SYN-DROPPED，换版以后不再要它。
	fixture.seedBill(t, "SYN-CLM-1", "1", "SYN-SUP-01", at(20), billLine{"SYN-OLD", 2000}, billLine{"SYN-PAID", 700}, billLine{"", 90})
	fixture.seedPassed(t, "SYN-PASS-1", "SYN-CLM-1", "2", "SYN-PAID", 700)
	fixture.seedBill(t, "SYN-CLM-2", "1", "SYN-SUP-02", at(21), billLine{"SYN-REFUSED", 300})
	seedAuditDecision(t, fixture, catalogueTenant, "SYN-REJECT-1", "SYN-CLM-2", "1", "REJECTED", 0, 300, "SYN-NOT-OURS", nil, at(22))
	fixture.seedBill(t, "SYN-CLM-3", "1", "SYN-SUP-02", at(23), billLine{"SYN-DROPPED", 400})
	fixture.seedBill(t, "SYN-CLM-3", "2", "SYN-SUP-02", at(24), billLine{"", 10})

	// 头一版多收、整笔拒绝，第二版改对了，另开一张又收：早先拒掉的那么多只抵它自己那一行。
	fixture.seedCost(t, "SYN-RESENT", "SYN-OCC-RESENT", "SYN-SUP-03", "", 400, false, at(10))
	fixture.seedBill(t, "SYN-CLM-4", "1", "SYN-SUP-03", at(25), billLine{"SYN-RESENT", 1400})
	seedAuditDecision(t, fixture, catalogueTenant, "SYN-REJECT-2", "SYN-CLM-4", "1", "REJECTED", 0, 1400, "SYN-OVERCHARGED", nil, at(26))
	fixture.seedBill(t, "SYN-CLM-4", "2", "SYN-SUP-03", at(27), billLine{"SYN-RESENT", 400})
	fixture.seedBill(t, "SYN-CLM-5", "1", "SYN-SUP-03", at(28), billLine{"SYN-RESENT", 400})

	list := func(query cataloguepage.Query) (cataloguepage.Result[ports.SupplierCostRow], error) {
		return fixture.charges.ListSupplierCosts(t.Context(), tenant, 20, query)
	}
	all, err := list(firstPage(t, ports.SupplierCostPages))
	if err != nil {
		t.Fatal(err)
	}
	progress := map[string]string{}
	rows := map[string]ports.SupplierCostRow{}
	for _, row := range all.Rows {
		progress[row.Version], rows[row.Version] = string(row.Progress), row
	}
	if want := map[string]string{
		"SYN-WAIT": "AWAITING_BILL", "SYN-NEW": "ON_BILL", "SYN-PAID": "PAYABLE", "SYN-REFUSED": "AWAITING_BILL", "SYN-DROPPED": "AWAITING_BILL",
		"SYN-NOBODY": "SUPPLIER_UNRECORDED", "SYN-GONE-2": "WITHDRAWN", "ADJ/SYN-WAIT": "AWAITING_BILL", "ADJ/SYN-OFF": "WITHDRAWN",
		"SYN-RESENT": "ON_BILL",
	}; !reflect.DeepEqual(progress, want) {
		t.Fatalf("各走到哪：得 %v，应为 %v", progress, want)
	}
	if wait := rows["SYN-WAIT"]; !reflect.DeepEqual(wait.Parcels, []string{"SYN-PARCEL-01", "SYN-PARCEL-02"}) || wait.LegalEntity != "SYN-LE-01" ||
		wait.Scope != "SYN-SEG-SYN-OCC-WAIT" || wait.Agreement != "SYN-AGR-01" || wait.Manual || len(wait.Bills) != 0 {
		t.Fatalf("算出来的那一笔走样：%+v", wait)
	}
	if chain := rows["SYN-NEW"]; chain.BilledMinor != 2000 || chain.PayableMinor != 0 ||
		!reflect.DeepEqual(chain.Bills, []ports.SupplierCostBillLine{{Claim: "SYN-CLM-1", ClaimVersion: "1", Line: "1", ClaimedMinor: 2000}}) {
		t.Fatalf("对着被纠正掉那一版的账单没算到链头上：%+v", chain)
	}
	if resent := rows["SYN-RESENT"]; resent.BilledMinor != 400 || !reflect.DeepEqual(resent.Bills, []ports.SupplierCostBillLine{
		{Claim: "SYN-CLM-4", ClaimVersion: "2", Line: "1", ClaimedMinor: 400, RejectedMinor: 400}, {Claim: "SYN-CLM-5", ClaimVersion: "1", Line: "1", ClaimedMinor: 400},
	}) {
		t.Fatalf("早先拒掉的抵到别的行上去了：%+v", resent)
	}
	if paid := rows["SYN-PAID"]; paid.PayableMinor != 700 || len(paid.Bills) != 1 {
		t.Fatalf("已形成应付的那一笔走样：%+v", paid)
	}
	if manual := rows["ADJ/SYN-OFF"]; !manual.Manual || manual.WithdrawalReason != "SYN-DUPLICATE" || manual.WithdrawnAt == nil ||
		manual.Basis != "SYN 5 x 1.00" || manual.Original != "SYN-NOTE" || manual.Reason != "SERVICE_FEE" {
		t.Fatalf("人工登记的那一笔走样：%+v", manual)
	}
	counts := map[string]int64{}
	for _, each := range all.Facets["progress"] {
		counts[each.Value] = each.Count
	}
	if want := map[string]int64{"AWAITING_BILL": 4, "ON_BILL": 2, "PAYABLE": 1, "SUPPLIER_UNRECORDED": 1, "WITHDRAWN": 2}; !reflect.DeepEqual(counts, want) {
		t.Fatalf("各步各几笔：得 %v，应为 %v", counts, want)
	}
	catalogueWalkCases(t, ports.SupplierCostPages, map[string]catalogueWalkCase{
		"等账单的，久的在前": {values: url.Values{"progress": {"AWAITING_BILL"}}, want: [][]string{{"ADJ/SYN-WAIT", "SYN-WAIT", "SYN-REFUSED", "SYN-DROPPED"}}, total: 4},
		"某一家的":      {values: url.Values{"progress": {"AWAITING_BILL"}, "supplier": {"SYN-SUP-02"}}, want: [][]string{{"SYN-REFUSED", "SYN-DROPPED"}}, total: 2},
		"人工登记的":     {values: url.Values{"manual": {"true"}, "sort": {"-recordedAt"}}, want: [][]string{{"ADJ/SYN-WAIT", "ADJ/SYN-OFF"}}, total: 2},
		"算出来的那几件":   {values: url.Values{"parcel": {"SYN-PARCEL-02"}}, want: [][]string{{"SYN-WAIT"}}, total: 1},
		"人工登记的那一件":  {values: url.Values{"parcel": {"SYN-PARCEL-09"}}, want: [][]string{{"ADJ/SYN-OFF"}}, total: 1},
		"包裹与 q 取或":  {values: url.Values{"parcel": {"SYN-PARCEL-09"}, "q": {"syn-paid"}}, want: [][]string{{"ADJ/SYN-OFF", "SYN-PAID"}}, total: 2},
	}, list, func(row ports.SupplierCostRow) string { return row.Version })

	waiting := func(query cataloguepage.Query) (cataloguepage.Result[ports.UnbilledSupplierRow], error) {
		return fixture.charges.ListUnbilledSuppliers(t.Context(), tenant, 1, query)
	}
	first, err := fixture.charges.ListUnbilledSuppliers(t.Context(), tenant, 10, firstPage(t, ports.UnbilledSupplierPages))
	if want := []ports.UnbilledSupplierRow{
		{Supplier: "SYN-SUP-01", Currency: "CNY", CostCount: 2, CostMinor: 1050, ManualCount: 1, EarliestAt: at(-1), LatestAt: at(1)},
		{Supplier: "SYN-SUP-02", Currency: "CNY", CostCount: 2, CostMinor: 700, EarliestAt: at(5), LatestAt: at(6)},
	}; err != nil || !reflect.DeepEqual(first.Rows, want) {
		t.Fatalf("等账单的供应商：%v\n得 %+v\n应为 %+v", err, first.Rows, want)
	}
	catalogueWalkCases(t, ports.UnbilledSupplierPages, map[string]catalogueWalkCase{
		"逐页":    {values: url.Values{}, want: [][]string{{"SYN-SUP-01"}, {"SYN-SUP-02"}}, total: 2},
		"按名字倒序": {values: url.Values{"sort": {"-supplier"}}, want: [][]string{{"SYN-SUP-02"}, {"SYN-SUP-01"}}, total: 2},
		"只看一家":  {values: url.Values{"supplier": {"SYN-SUP-02"}}, want: [][]string{{"SYN-SUP-02"}}, total: 1},
	}, waiting, func(row ports.UnbilledSupplierRow) string { return row.Supplier })

	for name, read := range map[string]func() error{
		"成本": func() error {
			_, err := fixture.charges.ListSupplierCosts(t.Context(), tenant, 0, firstPage(t, ports.SupplierCostPages))
			return err
		},
		"等账单": func() error {
			_, err := fixture.charges.ListUnbilledSuppliers(t.Context(), tenant, 0, firstPage(t, ports.UnbilledSupplierPages))
			return err
		},
	} {
		if read() == nil {
			t.Fatalf("%s：页大小为 0 要拒", name)
		}
	}
}

// Covers: 账单走到哪——没审的看登没登能审的操作者，登了角色名的不算；审完只剩争议的归争议；同一份主张换了版，旧的一版归已换版、说出换成
// 了哪一版。按审核人、按包裹收窄。各行带出所对成本此刻的样子：换成了哪一版、撤没撤下、凭它各张账单上一共通过了多少。
func TestSupplierBillsSayWhereTheyStandAndWhetherTheirCostsChanged(t *testing.T) {
	fixture := newCatalogueFixture(t)
	tenant := catalogueTenantID(t, catalogueTenant)
	at := func(hours int) time.Time { return catalogueBaseAt.Add(time.Duration(hours) * time.Hour) }
	const auditor = "https://syn.example#auditor"
	fixture.seedAuditor(t, "SYN-SUP-01", auditor)
	fixture.seedAuditor(t, "SYN-SUP-02", "SYN-AUDITOR-ROLE")
	fixture.seedOccurrence(t, "SYN-OCC-1", "SYN-PARCEL-01")
	fixture.seedCost(t, "SYN-OLD", "SYN-OCC-1", "SYN-SUP-01", "", 2000, false, at(0))
	fixture.seedCost(t, "SYN-NEW", "SYN-OCC-1", "SYN-SUP-01", "SYN-OLD", 1800, false, at(1))
	fixture.seedManualCost(t, "ADJ/SYN-1", "SYN-SUP-01", 50, true, "SYN-PARCEL-09")

	fixture.seedBill(t, "SYN-OPEN", "1", "SYN-SUP-01", at(2), billLine{"SYN-OLD", 2000}, billLine{"ADJ/SYN-1", 50}, billLine{"", 90})
	fixture.seedBill(t, "SYN-OPEN", "2", "SYN-SUP-01", at(3), billLine{"SYN-OLD", 2000}, billLine{"ADJ/SYN-1", 50}, billLine{"", 90})
	fixture.seedBill(t, "SYN-ROLE", "1", "SYN-SUP-02", at(4), billLine{"", 100})
	fixture.seedBill(t, "SYN-NONE", "1", "SYN-SUP-03", at(5), billLine{"", 100})
	fixture.seedBill(t, "SYN-ARGUED", "1", "SYN-SUP-01", at(6), billLine{"SYN-OLD", 100})
	seedAuditDecision(t, fixture, catalogueTenant, "SYN-DISPUTE", "SYN-ARGUED", "1", "DISPUTED", 0, 100, "SYN-WHY", nil, at(7))
	fixture.seedBill(t, "SYN-DONE", "1", "SYN-SUP-01", at(8), billLine{"SYN-OLD", 300})
	fixture.seedPassed(t, "SYN-PASS", "SYN-DONE", "1", "SYN-OLD", 300)

	list := func(query cataloguepage.Query) (cataloguepage.Result[ports.SupplierBillReceptionCatalogueRow], error) {
		return fixture.statement.ListSupplierBillReceptions(t.Context(), tenant, ports.SupplierBillReceptionFilter{}, 20, query)
	}
	all, err := list(firstPage(t, ports.SupplierBillReceptionPages))
	if err != nil {
		t.Fatal(err)
	}
	type standing struct{ progress, auditor, replacedBy string }
	got := map[string]standing{}
	for _, row := range all.Rows {
		got[row.Claim+"/"+row.ClaimVersion] = standing{string(row.Progress), row.Auditor, row.ReplacedBy}
	}
	if want := map[string]standing{
		"SYN-OPEN/1": {"REPLACED", auditor, "2"}, "SYN-OPEN/2": {"AWAITING_AUDIT", auditor, ""}, "SYN-ROLE/1": {"NO_AUDITOR", "SYN-AUDITOR-ROLE", ""},
		"SYN-NONE/1": {"NO_AUDITOR", "", ""}, "SYN-ARGUED/1": {"DISPUTED", auditor, ""}, "SYN-DONE/1": {"AUDITED", auditor, ""},
	}; !reflect.DeepEqual(got, want) {
		t.Fatalf("各走到哪：\n得 %v\n应为 %v", got, want)
	}
	counts := map[string]int64{}
	for _, each := range all.Facets["progress"] {
		counts[each.Value] = each.Count
	}
	if want := map[string]int64{"AWAITING_AUDIT": 1, "NO_AUDITOR": 2, "DISPUTED": 1, "AUDITED": 1, "REPLACED": 1}; !reflect.DeepEqual(counts, want) {
		t.Fatalf("各步各几张：得 %v，应为 %v", counts, want)
	}
	catalogueWalkCases(t, ports.SupplierBillReceptionPages, map[string]catalogueWalkCase{
		"等这一位审的":   {values: url.Values{"progress": {"AWAITING_AUDIT"}, "waitsFor": {auditor}}, want: [][]string{{"SYN-OPEN/2"}}, total: 1},
		"算出来的那一件":  {values: url.Values{"parcel": {"SYN-PARCEL-01"}, "progress": {"DISPUTED", "AUDITED"}}, want: [][]string{{"SYN-DONE/1", "SYN-ARGUED/1"}}, total: 2},
		"人工登记的那一件": {values: url.Values{"parcel": {"SYN-PARCEL-09"}, "progress": {"AWAITING_AUDIT"}}, want: [][]string{{"SYN-OPEN/2"}}, total: 1},
		"包裹与 q 取或": {values: url.Values{"parcel": {"SYN-PARCEL-09"}, "q": {"SYN-NONE"}, "progress": {"AWAITING_AUDIT", "NO_AUDITOR"}}, want: [][]string{{"SYN-OPEN/2", "SYN-NONE/1"}}, total: 2},
		"几家里任一家的":  {values: url.Values{"suppliers": {"SYN-SUP-01", "SYN-SUP-99"}, "progress": {"DISPUTED"}}, want: [][]string{{"SYN-ARGUED/1"}}, total: 1},
		"别家的没有":    {values: url.Values{"suppliers": {"SYN-SUP-99"}}, want: [][]string{{}}, total: 0},
	}, list, func(row ports.SupplierBillReceptionCatalogueRow) string { return row.Claim + "/" + row.ClaimVersion })

	found, has, err := fixture.statement.FindSupplierBillLines(t.Context(), tenant, "SYN-OPEN", "1")
	if err != nil || !has || found.Auditor != auditor || found.ReplacedBy != "2" || len(found.Lines) != 3 {
		t.Fatalf("账单面走样：%v %v %+v", has, err, found)
	}
	if cost, want := found.Lines[0].Cost, (ports.SupplierBillLineCost{
		Reason: "ACTUAL_FULFILLMENT", Scope: "SYN-SEG-SYN-OCC-1", OccurredAt: at(0), Parcels: []string{"SYN-PARCEL-01"},
		AmountMinor: 2000, ReplacedBy: "SYN-NEW", CurrentMinor: 1800, PassedMinor: 300,
	}); cost == nil || !reflect.DeepEqual(*cost, want) {
		t.Fatalf("被纠正过的那笔成本：得 %+v，应为 %+v", cost, want)
	}
	if cost := found.Lines[1].Cost; cost == nil || !cost.Manual || !cost.Withdrawn || cost.ReplacedBy != "" || cost.CurrentMinor != 50 ||
		!reflect.DeepEqual(cost.Parcels, []string{"SYN-PARCEL-09"}) {
		t.Fatalf("撤下了的那笔成本：%+v", cost)
	}
	if found.Lines[2].Cost != nil {
		t.Fatalf("没对上成本的行不该带成本：%+v", found.Lines[2].Cost)
	}
	if latest, _, err := fixture.statement.FindSupplierBillLines(t.Context(), tenant, "SYN-OPEN", "2"); err != nil || latest.ReplacedBy != "" {
		t.Fatalf("最新那一版不该说被换下：%v %q", err, latest.ReplacedBy)
	}
	// 改算以后又收的那一张，对着新的一版：改算前凭旧的一版付过的照样算付过。
	fixture.seedBill(t, "SYN-AFTER", "1", "SYN-SUP-01", at(9), billLine{"SYN-NEW", 1800}, billLine{"SYN-NEW", 200})
	after, _, err := fixture.statement.FindSupplierBillLines(t.Context(), tenant, "SYN-AFTER", "1")
	if err != nil || len(after.Lines) != 2 {
		t.Fatalf("改算以后那一张读不回：%v %+v", err, after)
	}
	for _, line := range after.Lines {
		if line.Cost == nil || line.Cost.PassedMinor != 300 || line.Cost.AmountMinor != 1800 || line.Cost.ReplacedBy != "" {
			t.Fatalf("改算前付过的没算进来：%+v", line.Cost)
		}
	}

	payables := func(query cataloguepage.Query) (cataloguepage.Result[ports.AuditedPayableCatalogueRow], error) {
		return fixture.statement.ListAuditedPayables(t.Context(), tenant, ports.AuditedPayableFilter{}, 20, query)
	}
	page, err := payables(firstPage(t, ports.AuditedPayablePages))
	if err != nil || len(page.Rows) != 1 || page.Rows[0].FeeItem != "SYN-FEE-01" || !reflect.DeepEqual(page.Rows[0].Parcels, []string{"SYN-PARCEL-01"}) {
		t.Fatalf("应付带出的费用项目与包裹走样：%v %+v", err, page.Rows)
	}
	if want := []cataloguepage.FacetCount{{Value: "true"}, {Value: "false", Count: 1}}; !reflect.DeepEqual(page.Facets["settled"], want) {
		t.Fatalf("付清没付清各几笔：%+v", page.Facets["settled"])
	}
	catalogueWalkCases(t, ports.AuditedPayablePages, map[string]catalogueWalkCase{
		"那一件的":   {values: url.Values{"parcel": {"SYN-PARCEL-01"}}, want: [][]string{{"SYN-PASS"}}, total: 1},
		"别的件没有":  {values: url.Values{"parcel": {"SYN-PARCEL-09"}}, want: [][]string{{}}, total: 0},
		"几家里任一家": {values: url.Values{"suppliers": {"SYN-SUP-99", "SYN-SUP-01"}}, want: [][]string{{"SYN-PASS"}}, total: 1},
		"别家的没有":  {values: url.Values{"suppliers": {"SYN-SUP-99"}}, want: [][]string{{}}, total: 0},
	}, payables, func(row ports.AuditedPayableCatalogueRow) string { return row.Payable })
}
