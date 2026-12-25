package postgres_test

import (
	"net/url"
	"reflect"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// seedAccountCharge 播一笔已确认、记进 account 的费用；date 空串即还没有归属日。
func (fixture *catalogueFixture) seedAccountCharge(t *testing.T, account, charge, currency string, minor int64, date string) {
	t.Helper()
	fixture.seedCustomerCharge(t, catalogueTenant, charge, "SYN-FEE-01", "CONFIRMED", currency, minor, currency, minor, "", "SYN-CBASIS-01")
	fixture.seed(t, `UPDATE settlement_accounting.customer_charge SET settlement_account_id = $3, attribution_date = NULLIF($4, '')::date
		WHERE tenant_id = $1 AND charge_id = $2`, catalogueTenant, charge, account, date)
}

func (fixture *catalogueFixture) seedAdjustment(t *testing.T, adjustment, charge, direction string, minor int64) {
	t.Helper()
	fixture.seed(t, `INSERT INTO settlement_accounting.charge_adjustment
		(tenant_id, adjustment_id, charge_id, kind, direction, authorization_ref, original_currency, original_minor, settlement_currency, settlement_minor, formed_at, recorded_at)
		VALUES ($1, $2, $3, 'COMMERCIAL_CONCESSION', $4, 'SYN-AUTH', 'CNY', $5, 'CNY', $5, $6, $6)`,
		catalogueTenant, adjustment, charge, direction, minor, catalogueBaseAt)
}

func (fixture *catalogueFixture) seedOffset(t *testing.T, compensation, account string, entryMinor int64) {
	t.Helper()
	fixture.seed(t, `INSERT INTO settlement_accounting.claim_compensation
		(tenant_id, compensation_id, claim_batch, claim_item, claim_reference, customer_id, sequence, parcel_id, conclusion_version,
		 legal_entity_id, account_id, currency, goods_minor, freight_minor, entry_minor, method, computation, decided_by, decided_at, recorded_at)
		VALUES ($1, $2, 'SYN-BATCH', $2, 'SYN-CLM-' || $2, 'SYN-ACCOUNT-A', 1, 'SYN-PARCEL-9', 1, 'SYN-LE-01', $3, 'CNY', 500, 0, $4, 'OFFSET',
		        '{}'::jsonb, 'SYN-OPERATOR', $5, $5)`, catalogueTenant, compensation, account, entryMinor, catalogueBaseAt)
}

// seedStatementLines 播一张已发布的单，三种行照给的 JSON。
func (fixture *catalogueFixture) seedStatementLines(t *testing.T, number, account, lines, adjustments, compensations string, voided bool) {
	t.Helper()
	fixture.seedStatement(t, catalogueTenant, number, voided)
	fixture.seed(t, `UPDATE settlement_accounting.customer_statement
		SET account_id = $3, currency = 'CNY', lines = $4::jsonb, adjustment_lines = $5::jsonb, compensation_lines = $6::jsonb
		WHERE tenant_id = $1 AND statement_number = $2`, catalogueTenant, number, account, lines, adjustments, compensations)
}

// Covers: 还没出账的应收账户——费用、调整、赔付各按截单的判据数：在没作废的单上的不算，单作废之后又算；登过后续纳入的调整不算；别的
// 币种不算；没有归属日的另数。一笔都没有的账户不在册上。下一次出单照周期、对账安排与截到哪一天推；缺哪一样照说。
func TestUnbilledAccountsAddUpWhatTheNextStatementWouldTake(t *testing.T) {
	fixture := newCatalogueFixture(t)
	tenant := catalogueTenantID(t, catalogueTenant)
	for _, key := range []string{"A", "B", "C", "D"} {
		fixture.seedCustomerBooks(t, key, "SYN-ACCOUNT-"+key)
	}
	fixture.seedAccountCharge(t, "SYN-SA-A", "SYN-U-1", "CNY", 1000, "2026-08-20")
	fixture.seedAccountCharge(t, "SYN-SA-A", "SYN-U-2", "CNY", 250, "2026-08-28")
	fixture.seedAccountCharge(t, "SYN-SA-A", "SYN-U-3", "CNY", 70, "")
	fixture.seedAccountCharge(t, "SYN-SA-A", "SYN-U-4", "CNY", 9000, "2026-08-01")
	fixture.seedAccountCharge(t, "SYN-SA-A", "SYN-U-5", "USD", 5, "2026-08-21")
	fixture.seedStatementLines(t, "SYN-U-STMT-1", "SYN-SA-A", `[{"charge":"SYN-U-4","amount_minor":9000}]`,
		`[{"adjustment":"SYN-U-ADJ-3","charge":"SYN-U-4","direction":"DEBIT","amount_minor":1}]`, `[]`, false)
	fixture.seedStatementLines(t, "SYN-U-STMT-2", "SYN-SA-A", `[{"charge":"SYN-U-1","amount_minor":1000}]`, `[]`,
		`[{"compensation":"SYN-U-COMP-1","parcel":"SYN-PARCEL-9","entry_minor":300}]`, true)
	fixture.seedAdjustment(t, "SYN-U-ADJ-1", "SYN-U-4", "CREDIT", 500)
	fixture.seedAdjustment(t, "SYN-U-ADJ-2", "SYN-U-1", "DEBIT", 120)
	fixture.seedAdjustment(t, "SYN-U-ADJ-3", "SYN-U-4", "DEBIT", 1)
	fixture.seedAdjustment(t, "SYN-U-ADJ-4", "SYN-U-4", "CREDIT", 40)
	fixture.seed(t, `INSERT INTO settlement_accounting.subsequent_inclusion
		(tenant_id, inclusion_id, statement_number, kind, original_period, subsequent_period, charge_id, adjustment_id, included_at, content_digest, recorded_at)
		VALUES ($1, 'SYN-U-INC', 'SYN-U-STMT-1', 'ADJUSTMENT', '2026-08', '2026-09', 'SYN-U-4', 'SYN-U-ADJ-4', $2, 'digest', $2)`, catalogueTenant, catalogueBaseAt)
	fixture.seedOffset(t, "SYN-U-COMP-1", "SYN-SA-A", 300)
	fixture.seedOffset(t, "SYN-U-COMP-2", "SYN-SA-B", -80)
	fixture.seedAccountCharge(t, "SYN-SA-C", "SYN-U-6", "CNY", 10, "2026-08-29")

	list := func(visible domain.CustomerVisibility, query cataloguepage.Query) cataloguepage.Result[ports.UnbilledAccountRow] {
		t.Helper()
		page, err := fixture.statement.ListUnbilledAccounts(t.Context(), tenant, visible, 10, query)
		if err != nil {
			t.Fatal(err)
		}
		return page
	}
	every := func() []ports.UnbilledAccountRow {
		t.Helper()
		return list(everyCustomer, firstPage(t, ports.UnbilledAccountPages)).Rows
	}
	base := func(key string) ports.UnbilledAccountRow {
		return ports.UnbilledAccountRow{Account: "SYN-SA-" + key, LegalEntity: "SYN-LE-01", Counterparty: "SYN-CP-" + key, Currency: "CNY", AutoCut: ports.StatementAutoCutNoMoment}
	}
	a, b, c := base("A"), base("B"), base("C")
	a.ChargeCount, a.ChargeMinor, a.EarliestAttribution, a.LatestAttribution, a.UnattributedCount = 3, 1320, "2026-08-20", "2026-08-28", 1
	a.AdjustmentCount, a.AdjustmentMinor, a.CompensationCount, a.CompensationMinor = 2, -380, 1, 300
	b.CompensationCount, b.CompensationMinor = 1, -80
	c.ChargeCount, c.ChargeMinor, c.EarliestAttribution, c.LatestAttribution = 1, 10, "2026-08-29", "2026-08-29"
	if got, want := every(), []ports.UnbilledAccountRow{a, b, c}; !reflect.DeepEqual(got, want) {
		t.Fatalf("还没出账的账户：\n得 %+v\n要 %+v", got, want)
	}

	fixture.seed(t, `INSERT INTO settlement_accounting.settlement_moment (tenant_id, moment, registered_at) VALUES ($1, 'CUT_OFF', $2)`, catalogueTenant, catalogueBaseAt)
	for _, key := range []string{"A", "B"} {
		fixture.seed(t, `INSERT INTO settlement_accounting.statement_cycle (tenant_id, account_id, cycle_kind, closing_month_day, since_date, registered_at)
			VALUES ($1, $2, 'MONTHLY', 0, '2026-08-01', $3)`, catalogueTenant, "SYN-SA-"+key, catalogueBaseAt)
	}
	for revision, minute := range map[int]int{1: 600, 2: 18 * 60} {
		fixture.seed(t, `INSERT INTO settlement_accounting.statement_arrangement (tenant_id, account_id, revision, timezone_name, cutoff_minute, registered_at)
			VALUES ($1, 'SYN-SA-A', $2, 'Asia/Shanghai', $3, $4)`, catalogueTenant, revision, minute, catalogueBaseAt)
	}
	schedule := func(row ports.UnbilledAccountRow) [2]string {
		at := ""
		if row.NextCutAt != nil {
			at = row.NextCutAt.Format(time.RFC3339)
		}
		return [2]string{string(row.AutoCut) + " " + row.NextClosing, at}
	}
	schedules := func() (got [][2]string) {
		for _, row := range every() {
			got = append(got, schedule(row))
		}
		return got
	}
	if got, want := schedules(), [][2]string{{"SCHEDULED 2026-08-31", "2026-08-31T10:00:00Z"}, {"NO_ARRANGEMENT ", ""}, {"NO_CYCLE ", ""}}; !reflect.DeepEqual(got, want) {
		t.Fatalf("下一次出单：得 %v，要 %v", got, want)
	}
	fixture.seed(t, `INSERT INTO settlement_accounting.statement_cycle_cut (tenant_id, account_id, closing_date, outcome, cut_at)
		VALUES ($1, 'SYN-SA-A', '2026-08-31', 'NO_CHARGE', $2)`, catalogueTenant, catalogueBaseAt)
	if got := schedules()[0]; got != [2]string{"SCHEDULED 2026-09-30", "2026-09-30T10:00:00Z"} {
		t.Fatalf("截过一期之后：%v", got)
	}

	for name, test := range map[string]struct {
		visible domain.CustomerVisibility
		values  url.Values
		want    []string
	}{
		"只看得见 A": {domain.NewCustomerVisibility(false, []string{"SYN-ACCOUNT-A"}), url.Values{}, []string{"SYN-SA-A"}},
		"什么都没授":  {domain.CustomerVisibility{}, url.Values{}, nil},
		"按账户":    {everyCustomer, url.Values{"account": {"SYN-SA-B"}}, []string{"SYN-SA-B"}},
		"按相对方":   {everyCustomer, url.Values{"customer": {"SYN-CP-C"}}, []string{"SYN-SA-C"}},
		"按字搜":    {everyCustomer, url.Values{"q": {"syn-cp-a"}}, []string{"SYN-SA-A"}},
	} {
		page := list(test.visible, pageQuery(t, ports.UnbilledAccountPages, test.values))
		if got := refsOf(page.Rows, func(row ports.UnbilledAccountRow) string { return row.Account }); !reflect.DeepEqual(got, test.want) || page.Total != int64(len(test.want)) {
			t.Fatalf("%s：得 %v / total %d，要 %v", name, got, page.Total, test.want)
		}
	}
	if _, err := fixture.statement.ListUnbilledAccounts(t.Context(), tenant, everyCustomer, 0, firstPage(t, ports.UnbilledAccountPages)); err == nil {
		t.Fatal("limit 为 0 必须拒")
	}
}

// Covers: 出单按账户取没出账的费用——account 一维照费用确认时记进的账户收窄，与 progress 为与。
func TestCustomerChargesNarrowByTheAccountTheyWereConfirmedInto(t *testing.T) {
	fixture := newCatalogueFixture(t)
	tenant := catalogueTenantID(t, catalogueTenant)
	fixture.seedAccountCharge(t, "SYN-SA-A", "SYN-U-1", "CNY", 1000, "2026-08-20")
	fixture.seedAccountCharge(t, "SYN-SA-A", "SYN-U-2", "CNY", 1000, "2026-08-20")
	fixture.seedAccountCharge(t, "SYN-SA-B", "SYN-U-3", "CNY", 1000, "2026-08-20")
	fixture.seedStatementLines(t, "SYN-U-STMT", "SYN-SA-A", `[{"charge":"SYN-U-1","amount_minor":1000}]`, `[]`, `[]`, false)
	catalogueWalkCases(t, ports.CustomerChargePages, map[string]catalogueWalkCase{
		"账户":    {values: url.Values{"account": {"SYN-SA-A"}}, want: [][]string{{"SYN-U-1", "SYN-U-2"}}, total: 2},
		"账户没出账": {values: url.Values{"account": {"SYN-SA-A"}, "progress": {"UNBILLED"}}, want: [][]string{{"SYN-U-2"}}, total: 1},
	}, func(query cataloguepage.Query) (cataloguepage.Result[ports.CustomerChargeCatalogueRow], error) {
		return fixture.charges.ListCustomerCharges(t.Context(), tenant, everyCustomer, 20, query)
	}, func(row ports.CustomerChargeCatalogueRow) string { return row.Charge })
}
