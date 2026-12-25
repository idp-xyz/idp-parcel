package postgres_test

import (
	"net/url"
	"reflect"
	"testing"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// Covers: 一张对账单走到哪（ports.CustomerStatementProgress）——有没了结争议的排最前，作废的也算；作废、收够、没收够各是一格。分面数整册；
// 按相对方、账户、单号与包裹收窄，包裹与 q 取或，认得到费用行、调整行与赔付行所属的那一件。
func TestCustomerStatementProgressSaysWhatEachStatementIsWaitingFor(t *testing.T) {
	fixture := newCatalogueFixture(t)
	tenant := catalogueTenantID(t, catalogueTenant)
	seedMoneyAccount(t, fixture, "SYN-ACC-01", "SYN-CUST-01", "RECEIVABLE")
	seedMoneyAccount(t, fixture, "SYN-ACC-02", "SYN-CUST-02", "RECEIVABLE")
	seedMoneyStatement(t, fixture, "SYN-STMT-1", "SYN-ACC-01", 1500, false)
	seedMoneyStatement(t, fixture, "SYN-STMT-2", "SYN-ACC-01", 1500, false)
	seedMoneyStatement(t, fixture, "SYN-STMT-3", "SYN-ACC-01", 900, true)
	seedMoneyStatement(t, fixture, "SYN-STMT-4", "SYN-ACC-02", 900, true)
	seedMoneyStatement(t, fixture, "SYN-STMT-5", "SYN-ACC-02", 700, false)
	seedMoneyStatement(t, fixture, "SYN-STMT-6", "SYN-ACC-02", -50, false)
	seedExternalFundsFactVersion(t, fixture, "SYN-FACT-01", "RECEIPT_CONFIRMED", 100000, "V1", "", catalogueBaseAt)
	seedMoneyApplication(t, fixture, "SYN-APP-1", "SYN-FACT-01", 1500, `[`+statementAllocation+`1500}]`, false)
	fixture.seedDispute(t, catalogueTenant, "SYN-STMT-4", "SYN-DSP-4", "")
	fixture.seedDispute(t, catalogueTenant, "SYN-STMT-5", "SYN-DSP-5", "PENDING_REVIEW")
	fixture.seedDispute(t, catalogueTenant, "SYN-STMT-6", "SYN-DSP-6", "REJECTED")

	fixture.seedCustomerCharge(t, catalogueTenant, "SYN-CHG-1", "SYN-FEE-01", "CONFIRMED", "SYN-CUR-01", 1, "SYN-CUR-01", 1, "", "SYN-CBASIS-01")
	fixture.seed(t, `INSERT INTO settlement_accounting.sell_evaluation_request
		(tenant_id, request_id, parcel_id, account_id, settlement_currency, pricing_scope_id, billing_moment, source_fact_ref, pricing_basis_at, recorded_at, state, customer_charge_id, generation)
		VALUES ($1, 'SYN-REQ-1', 'SYN-PARCEL-1', 'SYN-ACC-01', 'SYN-CUR-01', 'SYN-SCOPE', 'NETWORK_INTAKE_ADOPTED', 'SYN-FACT', $2, $2, 'FORMED', 'SYN-CHG-1', 1)`,
		catalogueTenant, catalogueBaseAt)
	for number, set := range map[string]string{
		"SYN-STMT-2": `lines = '[{"charge":"SYN-CHG-1","amount_minor":1}]'`,
		"SYN-STMT-5": `adjustment_lines = '[{"adjustment":"SYN-ADJ","charge":"SYN-CHG-1","direction":"DEBIT","amount_minor":1}]'`,
		"SYN-STMT-6": `compensation_lines = '[{"compensation":"SYN-COMP","parcel":"SYN-PARCEL-1","entry_minor":50}]'`,
	} {
		fixture.seed(t, `UPDATE settlement_accounting.customer_statement SET `+set+` WHERE tenant_id = $1 AND statement_number = $2`, catalogueTenant, number)
	}

	list := func(query cataloguepage.Query) (cataloguepage.Result[ports.CustomerStatementCatalogueRow], error) {
		return fixture.statement.ListCustomerStatements(t.Context(), tenant, everyCustomer, 20, query)
	}
	page, err := list(firstPage(t, ports.CustomerStatementPages))
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]ports.CustomerStatementProgress{}
	for _, row := range page.Rows {
		got[row.StatementNumber] = row.Progress
	}
	if want := map[string]ports.CustomerStatementProgress{
		"SYN-STMT-1": ports.StatementSettled, "SYN-STMT-2": ports.StatementOutstanding, "SYN-STMT-3": ports.StatementProgressVoided,
		"SYN-STMT-4": ports.StatementAwaitingDispute, "SYN-STMT-5": ports.StatementAwaitingDispute, "SYN-STMT-6": ports.StatementOutstanding,
	}; !reflect.DeepEqual(got, want) {
		t.Fatalf("走到哪：得 %v，要 %v", got, want)
	}

	narrowed, err := list(pageQuery(t, ports.CustomerStatementPages, url.Values{"progress": {"DISPUTED"}}))
	if err != nil {
		t.Fatal(err)
	}
	counts := map[string]int64{}
	for _, each := range narrowed.Facets["progress"] {
		counts[each.Value] = each.Count
	}
	if want := map[string]int64{"DISPUTED": 2, "OUTSTANDING": 2, "SETTLED": 1, "VOIDED": 1}; !reflect.DeepEqual(counts, want) || narrowed.Total != 2 {
		t.Fatalf("各有几张：得 %v / total %d，要 %v / 2", counts, narrowed.Total, want)
	}
	id := func(row ports.CustomerStatementCatalogueRow) string { return row.StatementNumber }
	catalogueWalkCases(t, ports.CustomerStatementPages, map[string]catalogueWalkCase{
		"相对方":      {values: url.Values{"customer": {"SYN-CUST-01"}}, want: [][]string{{"SYN-STMT-1", "SYN-STMT-2", "SYN-STMT-3"}}, total: 3},
		"账户与进展":    {values: url.Values{"account": {"SYN-ACC-02"}, "progress": {"OUTSTANDING"}}, want: [][]string{{"SYN-STMT-6"}}, total: 1},
		"指名几张":     {values: url.Values{"statement": {"SYN-STMT-1", "SYN-STMT-4"}}, want: [][]string{{"SYN-STMT-1", "SYN-STMT-4"}}, total: 2},
		"包裹":       {values: url.Values{"parcel": {"SYN-PARCEL-1"}}, want: [][]string{{"SYN-STMT-2", "SYN-STMT-5", "SYN-STMT-6"}}, total: 3},
		"包裹与 q 取或": {values: url.Values{"parcel": {"SYN-PARCEL-1"}, "q": {"syn-stmt-1"}}, want: [][]string{{"SYN-STMT-1", "SYN-STMT-2", "SYN-STMT-5", "SYN-STMT-6"}}, total: 4},
		"没见过的包裹":   {values: url.Values{"parcel": {"SYN-PARCEL"}}, want: [][]string{{}}, total: 0},
	}, list, id)

	disputed, err := fixture.statement.ListDisputedCustomerStatements(t.Context(), tenant, everyCustomer, 20,
		pageQuery(t, ports.DisputedCustomerStatementPages, url.Values{"parcel": {"SYN-PARCEL-1"}}))
	if err != nil || !reflect.DeepEqual(refsOf(disputed.Statements, id), []string{"SYN-STMT-5"}) || disputed.Count != 2 {
		t.Fatalf("有争议的单按包裹：%+v err=%v", disputed, err)
	}
}

// Covers: 单上的行说得出是哪件货的什么费用；这张单带走的调整照单上那一行，由后面的单带走、还没带走与登过后续纳入的另列，各说去处。
func TestStatementLinesSayWhichParcelAndWhereLaterAdjustmentsWent(t *testing.T) {
	fixture := newCatalogueFixture(t)
	fixture.seedAccountCharge(t, "SYN-SA-A", "SYN-L-1", "CNY", 1000, "2026-08-20")
	fixture.seedAccountCharge(t, "SYN-SA-A", "SYN-L-0", "CNY", 400, "2026-08-02")
	fixture.seed(t, `INSERT INTO settlement_accounting.sell_evaluation_request
		(tenant_id, request_id, parcel_id, account_id, settlement_currency, pricing_scope_id, billing_moment, source_fact_ref, pricing_basis_at, recorded_at, state, customer_charge_id, generation)
		VALUES ($1, 'SYN-REQ-1', 'SYN-PARCEL-1', 'SYN-SA-A', 'CNY', 'SYN-SCOPE', 'NETWORK_INTAKE_ADOPTED', 'SYN-FACT', $2, $2, 'FORMED', 'SYN-L-1', 1)`,
		catalogueTenant, catalogueBaseAt)
	fixture.seedAdjustment(t, "SYN-ADJ-0", "SYN-L-0", "CREDIT", 30)
	for _, adjustment := range []string{"SYN-ADJ-1", "SYN-ADJ-2", "SYN-ADJ-3"} {
		fixture.seedAdjustment(t, adjustment, "SYN-L-1", "DEBIT", 60)
	}
	fixture.seedStatementLines(t, "SYN-L-STMT-0", "SYN-SA-A", `[{"charge":"SYN-L-0","amount_minor":400}]`, `[]`, `[]`, false)
	fixture.seedStatementLines(t, "SYN-L-STMT-1", "SYN-SA-A", `[{"charge":"SYN-L-1","amount_minor":1000},{"charge":"SYN-L-GONE","amount_minor":5}]`,
		`[{"adjustment":"SYN-ADJ-0","charge":"SYN-L-0","direction":"CREDIT","amount_minor":30,"original_statement":"SYN-L-STMT-0"}]`, `[]`, false)
	fixture.seedStatementLines(t, "SYN-L-STMT-2", "SYN-SA-A", `[]`, `[{"adjustment":"SYN-ADJ-1","charge":"SYN-L-1","direction":"DEBIT","amount_minor":60}]`, `[]`, false)
	fixture.seed(t, `INSERT INTO settlement_accounting.subsequent_inclusion
		(tenant_id, inclusion_id, statement_number, kind, original_period, subsequent_period, charge_id, adjustment_id, included_at, content_digest, recorded_at)
		VALUES ($1, 'SYN-INC', 'SYN-L-STMT-1', 'ADJUSTMENT', '2026-08', '2026-09', 'SYN-L-1', 'SYN-ADJ-3', $2, 'digest', $2)`, catalogueTenant, catalogueBaseAt)

	found, has, err := fixture.statement.FindStatementLines(t.Context(), catalogueTenantID(t, catalogueTenant), everyCustomer, "SYN-L-STMT-1")
	if err != nil || !has {
		t.Fatalf("读单上的行：%v %v", has, err)
	}
	if want := []ports.StatementLineEntry{
		{Charge: "SYN-L-1", AmountMinor: 1000, FeeItem: "SYN-FEE-01", AttributionDate: "2026-08-20", Parcels: []string{"SYN-PARCEL-1"}},
		{Charge: "SYN-L-GONE", AmountMinor: 5},
	}; !reflect.DeepEqual(found.Lines, want) {
		t.Fatalf("费用行：得 %+v，要 %+v", found.Lines, want)
	}
	entry := func(adjustment, charge, direction string, minor int64) ports.StatementAdjustmentEntry {
		each := ports.StatementAdjustmentEntry{Adjustment: adjustment, Charge: charge, Kind: "COMMERCIAL_CONCESSION", Direction: direction,
			AmountMinor: minor, FeeItem: "SYN-FEE-01", Parcels: []string{}, FormedAt: catalogueBaseAt}
		if charge == "SYN-L-1" {
			each.Parcels = []string{"SYN-PARCEL-1"}
		}
		return each
	}
	own := entry("SYN-ADJ-0", "SYN-L-0", "CREDIT", 30)
	own.OriginalStatement, own.CarriedOn = "SYN-L-STMT-0", "SYN-L-STMT-1"
	if want := []ports.StatementAdjustmentEntry{own}; !reflect.DeepEqual(found.Adjustments, want) {
		t.Fatalf("这张单带走的调整：得 %+v，要 %+v", found.Adjustments, want)
	}
	carried, waiting, included := entry("SYN-ADJ-1", "SYN-L-1", "DEBIT", 60), entry("SYN-ADJ-2", "SYN-L-1", "DEBIT", 60), entry("SYN-ADJ-3", "SYN-L-1", "DEBIT", 60)
	carried.CarriedOn, included.SubsequentPeriod = "SYN-L-STMT-2", "2026-09"
	if want := []ports.StatementAdjustmentEntry{carried, waiting, included}; !reflect.DeepEqual(found.LaterAdjustments, want) {
		t.Fatalf("这张单之外的调整：得 %+v，要 %+v", found.LaterAdjustments, want)
	}
}
