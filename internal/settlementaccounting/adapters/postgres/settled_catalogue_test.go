package postgres_test

import (
	"context"
	"net/url"
	"slices"
	"strings"
	"testing"

	adapter "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// 本文件在真实 PostgreSQL 上证收付款核销页要的那几格（隔离合成 S）：单上已收、应付已付、一笔钱分到各处多少、对方是谁，与三册的
// 「结清了没有」筛选同一口径。

// seedMoneyApplication 直接落一次核销；reversed 为真就带上撤销两格。
func seedMoneyApplication(t *testing.T, fixture *catalogueFixture, id, fact string, applied int64, allocations string, reversed bool) {
	t.Helper()
	var basis *string
	var at any
	if reversed {
		word := "SYN-REVERSAL"
		basis, at = &word, catalogueBaseAt
	}
	fixture.seed(t,
		`INSERT INTO settlement_accounting.settlement_application
			(tenant_id, application_id, fact_id, currency, fact_minor, applied_minor, allocations, basis, applied_at,
			 reversal_basis, reversed_at, content_digest, recorded_at)
		 VALUES ($1, $2, $3, 'SYN-CUR-01', 100000, $4, $5::jsonb, 'SYN-ABASIS', $6, $7, $8, $2, $6)`,
		catalogueTenant, id, fact, applied, allocations, catalogueBaseAt, basis, at)
}

func seedMoneyMapping(t *testing.T, fixture *catalogueFixture, id, fact, kind, target string) {
	t.Helper()
	fixture.seed(t,
		`INSERT INTO settlement_accounting.funds_mapping
			(tenant_id, mapping_id, fact_id, target_kind, target_ref, basis, mapped_at, content_digest, recorded_at)
		 VALUES ($1, $2, $3, $4, $5, 'SYN-MBASIS', $6, $2, $6)`,
		catalogueTenant, id, fact, kind, target, catalogueBaseAt)
}

func seedMoneyAccount(t *testing.T, fixture *catalogueFixture, account, counterparty, direction string) {
	t.Helper()
	fixture.seed(t,
		`INSERT INTO settlement_accounting.settlement_account
			(tenant_id, account_id, legal_entity_id, counterparty_id, direction, currency, settlement_policy_id, responsibility_basis, registered_at)
		 VALUES ($1, $2, 'SYN-LE-01', $3, $4, 'SYN-CUR-01', 'SYN-POLICY', 'SYN-CONTRACT', $5)`,
		catalogueTenant, account, counterparty, direction, catalogueBaseAt)
}

func seedMoneyStatement(t *testing.T, fixture *catalogueFixture, number, account string, total int64, voided bool) {
	t.Helper()
	var basis *string
	var at any
	if voided {
		word := "SYN-VOID"
		basis, at = &word, catalogueBaseAt
	}
	fixture.seed(t,
		`INSERT INTO settlement_accounting.customer_statement
			(tenant_id, statement_number, account_id, period_ref, currency, total_minor, content_digest, lines, adjustment_lines,
			 published_at, void_basis, voided_at, recorded_at)
		 VALUES ($1, $2, $3, 'SYN-PER-01', 'SYN-CUR-01', $4, $2, '[{"charge":"SYN-CHG","amount_minor":1}]'::jsonb, '[]'::jsonb, $5, $6, $7, $5)`,
		catalogueTenant, number, account, total, catalogueBaseAt, basis, at)
}

func seedMoneyPayable(t *testing.T, fixture *catalogueFixture, payable, claim, supplier string, amount int64) {
	t.Helper()
	fixture.seed(t,
		`INSERT INTO settlement_accounting.audited_payable
			(tenant_id, payable_id, claim_id, line_ref, expected_version, legal_entity, account_id, currency, amount_minor,
			 auditor_ref, audited_at, content_digest, recorded_at, document_number)
		 VALUES ($1, $2, $3, 'L1', 'SYN-COST', 'SYN-LE-01', 'SYN-ACC-PAY', 'SYN-CUR-01', $4, 'SYN-AUDITOR', $5, $2, $5, 'AP-' || $2)`,
		catalogueTenant, payable, claim, amount, catalogueBaseAt)
	fixture.seed(t,
		`INSERT INTO settlement_accounting.supplier_bill_reception
			(tenant_id, claim_id, claim_version, supplier_ref, legal_entity, period_ref, currency, content_digest, claim, matches,
			 audit_authority_configured, recorded_at)
		 VALUES ($1, $2, 'V1', $3, 'SYN-LE-01', 'SYN-PER-01', 'SYN-CUR-01', $2,
		         '{"lines":[{"line":"L1","fee_item":"SYN-FEE-01","claimed_minor":1000}],"received_at":"2026-08-30T09:00:00Z"}'::jsonb,
		         '[]'::jsonb, true, $4)`,
		catalogueTenant, claim, supplier, catalogueBaseAt)
}

const statementAllocation = `{"mapping":"SYN-MAP-S1","targetKind":"STATEMENT","target":"SYN-STMT-1","direction":"DEBIT","amountMinor":`

// Covers: 对账单已收 — 没撤销的核销冲减减加回，撤掉的不算；总额为负的单靠加回抵完也算结清；作废的单不再要人收。对方与责任法人照
// 结算账户册，册上没有这个账户时空着、单照列。
func TestCustomerStatementCatalogueReadsHowMuchHasBeenReceived(t *testing.T) {
	fixture := newCatalogueFixture(t)
	seedMoneyAccount(t, fixture, "SYN-ACC-01", "SYN-CUST-01", "RECEIVABLE")
	seedMoneyStatement(t, fixture, "SYN-STMT-1", "SYN-ACC-01", 1500, false)
	seedMoneyStatement(t, fixture, "SYN-STMT-2", "SYN-ACC-01", -300, false)
	seedMoneyStatement(t, fixture, "SYN-STMT-3", "SYN-ACC-01", 900, true)
	seedMoneyStatement(t, fixture, "SYN-STMT-4", "SYN-ACC-UNKNOWN", 700, false)
	seedExternalFundsFactVersion(t, fixture, "SYN-FACT-01", "RECEIPT_CONFIRMED", 100000, "V1", "", catalogueBaseAt)
	seedMoneyApplication(t, fixture, "SYN-APP-1", "SYN-FACT-01", 500,
		`[`+statementAllocation+`800},{"mapping":"SYN-MAP-S2","targetKind":"STATEMENT","target":"SYN-STMT-2","direction":"CREDIT","amountMinor":300}]`, false)
	seedMoneyApplication(t, fixture, "SYN-APP-2", "SYN-FACT-01", 1000, `[`+statementAllocation+`1000}]`, true)

	list := func(values url.Values) []ports.CustomerStatementCatalogueRow {
		t.Helper()
		page, err := fixture.statement.ListCustomerStatements(t.Context(), catalogueTenantID(t, catalogueTenant), everyCustomer, 10,
			pageQuery(t, ports.CustomerStatementPages, values))
		if err != nil {
			t.Fatalf("上列对账单：%v", err)
		}
		if page.Total != int64(len(page.Rows)) {
			t.Fatalf("总数 %d 与列出的 %d 张不是同一个条件", page.Total, len(page.Rows))
		}
		return page.Rows
	}
	rows := list(url.Values{"registry": {"customer-statement"}})
	if len(rows) != 4 {
		t.Fatalf("要 4 张：%+v", rows)
	}
	for index, want := range []struct {
		received int64
		party    string
	}{{800, "SYN-CUST-01"}, {-300, "SYN-CUST-01"}, {0, "SYN-CUST-01"}, {0, ""}} {
		if rows[index].ReceivedMinor != want.received || rows[index].Counterparty != want.party ||
			(want.party != "") != (rows[index].LegalEntity == "SYN-LE-01") {
			t.Fatalf("第 %d 张的已收或对方走样：%+v", index+1, rows[index])
		}
	}
	for settled, want := range map[string][]string{"false": {"SYN-STMT-1", "SYN-STMT-4"}, "true": {"SYN-STMT-2", "SYN-STMT-3"}} {
		var got []string
		for _, row := range list(url.Values{"registry": {"customer-statement"}, "settled": {settled}}) {
			got = append(got, row.StatementNumber)
		}
		if !slices.Equal(got, want) {
			t.Fatalf("settled=%s 列出 %v，要 %v", settled, got, want)
		}
	}
}

// Covers: 审核应付已付 — 与核销判上限同一口径：供应商退回来的先减掉，撤掉的不算；付足了才算结清。
func TestAuditedPayableCatalogueReadsHowMuchHasBeenPaid(t *testing.T) {
	fixture := newCatalogueFixture(t)
	seedMoneyPayable(t, fixture, "SYN-PAY-1", "SYN-CLM-1", "SYN-SUP-01", 1000)
	seedMoneyPayable(t, fixture, "SYN-PAY-2", "SYN-CLM-2", "SYN-SUP-01", 400)
	seedExternalFundsFactVersion(t, fixture, "SYN-PAID", "PAYMENT_CONFIRMED", 100000, "V1", "", catalogueBaseAt)
	seedExternalFundsFactVersion(t, fixture, "SYN-BACK", "FUNDS_RETURNED", 100000, "V1", "", catalogueBaseAt)
	allocation := func(payable, amount string) string {
		return `{"mapping":"SYN-MAP","targetKind":"PAYABLE","target":"` + payable + `","direction":"DEBIT","amountMinor":` + amount + `}`
	}
	seedMoneyApplication(t, fixture, "SYN-APP-1", "SYN-PAID", 1400, `[`+allocation("SYN-PAY-1", "1000")+`,`+allocation("SYN-PAY-2", "400")+`]`, false)
	seedMoneyApplication(t, fixture, "SYN-APP-2", "SYN-BACK", 250, `[`+allocation("SYN-PAY-1", "250")+`]`, false)
	seedMoneyApplication(t, fixture, "SYN-APP-3", "SYN-PAID", 250, `[`+allocation("SYN-PAY-1", "250")+`]`, true)

	list := func(values url.Values) map[string]int64 {
		t.Helper()
		page, err := fixture.statement.ListAuditedPayables(t.Context(), catalogueTenantID(t, catalogueTenant), ports.AuditedPayableFilter{}, 10,
			pageQuery(t, ports.AuditedPayablePages, values))
		if err != nil {
			t.Fatalf("上列应付：%v", err)
		}
		if page.Total != int64(len(page.Rows)) {
			t.Fatalf("总数 %d 与列出的 %d 笔不是同一个条件", page.Total, len(page.Rows))
		}
		paid := map[string]int64{}
		for _, row := range page.Rows {
			paid[row.Payable] = row.PaidMinor
		}
		return paid
	}
	if paid := list(url.Values{}); len(paid) != 2 || paid["SYN-PAY-1"] != 750 || paid["SYN-PAY-2"] != 400 {
		t.Fatalf("已付走样（要 750 与 400）：%v", paid)
	}
	if open := list(url.Values{"settled": {"false"}}); len(open) != 1 || open["SYN-PAY-1"] != 750 {
		t.Fatalf("还没付足的该只剩头一笔：%v", open)
	}
	if done := list(url.Values{"settled": {"true"}}); len(done) != 1 || done["SYN-PAY-2"] != 400 {
		t.Fatalf("付足的该只有第二笔：%v", done)
	}
}

// Covers: 一笔钱分到了哪里 — 核销逐份带目标与方向；映射带对方与给人看的单号。没有要再分的（全核完、付款失败、代收本金、退给客户并已
// 记到它账上）与还要人分的（没认的、认了没核完的、核过头的）分得开。
func TestExternalFundsFactCatalogueTellsWhereTheMoneyWentAndWhatIsLeft(t *testing.T) {
	fixture := newCatalogueFixture(t)
	seedMoneyAccount(t, fixture, "SYN-ACC-01", "SYN-CUST-01", "RECEIVABLE")
	seedMoneyStatement(t, fixture, "SYN-STMT-1", "SYN-ACC-01", 1500, false)
	seedMoneyPayable(t, fixture, "SYN-PAY-1", "SYN-CLM-1", "SYN-SUP-01", 1000)
	for _, fact := range []struct {
		id, kind string
		amount   int64
	}{
		{"SYN-DONE", "PAYMENT_CONFIRMED", 1000}, {"SYN-FAILED", "PAYMENT_FAILED", 1000}, {"SYN-HELD", "RECEIPT_CONFIRMED", 1000},
		{"SYN-NEW", "RECEIPT_CONFIRMED", 1000}, {"SYN-OVER", "RECEIPT_CONFIRMED", 400}, {"SYN-PREPAID", "RECEIPT_CONFIRMED", 1000},
		{"SYN-REFUND", "FUNDS_RETURNED", 1000}, {"SYN-REFUND-NEW", "FUNDS_RETURNED", 1000},
	} {
		seedExternalFundsFactVersion(t, fixture, fact.id, fact.kind, fact.amount, "V1", "", catalogueBaseAt)
	}
	fixture.seed(t, `UPDATE settlement_accounting.external_funds_fact_version SET payer_ref = 'SYN-PAYER' WHERE fact_id = 'SYN-NEW'`)
	seedMoneyMapping(t, fixture, "SYN-MAP-P1", "SYN-DONE", "PAYABLE", "SYN-PAY-1")
	seedMoneyMapping(t, fixture, "SYN-MAP-H", "SYN-HELD", "COLLECTED_PRINCIPAL", "SYN-HELD")
	seedMoneyMapping(t, fixture, "SYN-MAP-S1", "SYN-OVER", "STATEMENT", "SYN-STMT-1")
	seedMoneyMapping(t, fixture, "SYN-MAP-A1", "SYN-PREPAID", "ACCOUNT", "SYN-ACC-01")
	seedMoneyMapping(t, fixture, "SYN-MAP-A2", "SYN-REFUND", "ACCOUNT", "SYN-ACC-01")
	seedMoneyApplication(t, fixture, "SYN-APP-1", "SYN-DONE", 1000,
		`[{"mapping":"SYN-MAP-P1","targetKind":"PAYABLE","target":"SYN-PAY-1","direction":"DEBIT","amountMinor":1000}]`, false)
	seedMoneyApplication(t, fixture, "SYN-APP-2", "SYN-OVER", 500, `[`+statementAllocation+`500}]`, false)

	list := func(values url.Values) map[string]ports.ExternalFundsFactCatalogueRow {
		t.Helper()
		page, err := fixture.funds.ListExternalFundsFacts(t.Context(), catalogueTenantID(t, catalogueTenant), everyCustomer, 10,
			pageQuery(t, ports.ExternalFundsFactPages, values))
		if err != nil {
			t.Fatalf("上列收付款：%v", err)
		}
		if page.Total != int64(len(page.Rows)) {
			t.Fatalf("总数 %d 与列出的 %d 笔不是同一个条件", page.Total, len(page.Rows))
		}
		rows := map[string]ports.ExternalFundsFactCatalogueRow{}
		for _, row := range page.Rows {
			rows[row.Fact] = row
		}
		return rows
	}
	names := func(rows map[string]ports.ExternalFundsFactCatalogueRow) []string {
		var facts []string
		for fact := range rows {
			facts = append(facts, fact)
		}
		slices.Sort(facts)
		return facts
	}
	all := list(url.Values{})
	open, settled := list(url.Values{"settled": {"false"}}), list(url.Values{"settled": {"true"}})
	if got := names(open); !slices.Equal(got, []string{"SYN-NEW", "SYN-OVER", "SYN-PREPAID", "SYN-REFUND-NEW"}) {
		t.Fatalf("还要人分的走样：%v", got)
	}
	if got := names(settled); !slices.Equal(got, []string{"SYN-DONE", "SYN-FAILED", "SYN-HELD", "SYN-REFUND"}) {
		t.Fatalf("没有要再分的走样：%v", got)
	}
	for fact, row := range all {
		if _, done := settled[fact]; done != row.Settled {
			t.Fatalf("%s 行上的结清与筛选答得不一样：%+v", fact, row)
		}
	}
	done := all["SYN-DONE"]
	if len(done.Mappings) != 1 || done.Mappings[0].Party != "SYN-SUP-01" || done.Mappings[0].Number != "AP-SYN-PAY-1" {
		t.Fatalf("应付映射的供应商与应付单号没带上：%+v", done.Mappings)
	}
	if len(done.Applications) != 1 || !slices.Equal(done.Applications[0].Allocations, []ports.SettlementAllocationEntry{
		{Mapping: "SYN-MAP-P1", TargetKind: "PAYABLE", Target: "SYN-PAY-1", Direction: "DEBIT", AmountMinor: 1000},
	}) {
		t.Fatalf("核销逐份走样：%+v", done.Applications)
	}
	if party := all["SYN-OVER"].Mappings[0].Party; party != "SYN-CUST-01" || all["SYN-PREPAID"].Mappings[0].Party != "SYN-CUST-01" {
		t.Fatalf("对账单与账户映射的客户没带上：%q", party)
	}
	if held := all["SYN-HELD"].Mappings[0]; held.Party != "" || held.Number != "" {
		t.Fatalf("代收本金说不出是哪家的，该空着：%+v", held)
	}
	if all["SYN-NEW"].Payer != "SYN-PAYER" || all["SYN-DONE"].Payer != "" {
		t.Fatalf("付款人该照来源转写、没写的空着")
	}
	if byPayer := names(list(url.Values{"q": {"syn-payer"}})); !slices.Equal(byPayer, []string{"SYN-NEW"}) {
		t.Fatalf("按付款人检索走样：%v", byPayer)
	}
}

// moneyRow 读收付款册上这一笔，连同它在不在「没有要再分的」那一边。
func (rig spreadRig) moneyRow(t *testing.T, fact string) ports.ExternalFundsFactCatalogueRow {
	t.Helper()
	catalogue, err := adapter.NewFundsApplicationCatalogue(rig.db)
	if err != nil {
		t.Fatalf("构造收付款册：%v", err)
	}
	var found *ports.ExternalFundsFactCatalogueRow
	for _, settled := range []string{"true", "false"} {
		rows, err := rowsOf(catalogue.ListExternalFundsFacts(t.Context(), rig.tenant, everyCustomer, 50,
			pageQuery(t, ports.ExternalFundsFactPages, url.Values{"settled": {settled}})))
		if err != nil {
			t.Fatalf("列收付款册：%v", err)
		}
		for _, row := range rows {
			if row.Fact != fact {
				continue
			}
			if found != nil || row.Settled != (settled == "true") {
				t.Fatalf("%s 行上的结清与筛选答得不一样：%+v", fact, row)
			}
			found = &row
		}
	}
	if found == nil {
		t.Fatalf("收付款册上没有 %s", fact)
	}
	return *found
}

// refused 核一次，要它`未受理`，交回给填单人看的原因。
func (rig spreadRig) refused(t *testing.T, id, fact, mapping, statement string, amount int64) string {
	t.Helper()
	result := rig.step(t, "核销 "+id, application.FundsNotAccepted, func(txCtx context.Context) (application.FundsResult, error) {
		return rig.handler.Apply(txCtx, application.ApplySettlementCommand{
			TenantID: rig.tenant, Application: id, Fact: fact, TargetCurrency: "CNY", MappingRefs: []string{mapping},
			Allocations: []application.AllocationDirective{{
				Mapping: mapping, TargetKind: domain.TargetStatement, Target: statement, Direction: domain.AllocationDebit, AmountMinor: amount,
			}},
			Basis: "instruction-1", AppliedAt: rig.clock.at,
		})
	})
	return result.Refusal()
}

func (rig spreadRig) confirmCharges(t *testing.T, amount int64) {
	t.Helper()
	if _, err := rig.pool.Exec(t.Context(),
		`INSERT INTO settlement_accounting.customer_confirmed_total (tenant_id, legal_entity, account_id, currency, total_minor)
		 VALUES ('tenant-receipt', 'le-1', 'acct-1', 'CNY', $1)`, amount); err != nil {
		t.Fatalf("已确认应收：%v", err)
	}
}

// Covers: 一张对账单不收两遍 — 账户上还有别的未结应收时，已确认未结不会为负，挡住第二遍的是这张单自己的总额；没收满的照收，撤掉
// 一笔就又收得下。
func TestAStatementIsNotCollectedTwice(t *testing.T) {
	rig := newSpreadRig(t)
	rig.confirmCharges(t, 50_000)
	for _, fact := range []string{"receipt-1", "receipt-2"} {
		rig.adopt(t, fact, domain.FundsReceiptConfirmed, 20_000)
		rig.mapTo(t, "map-"+fact, fact, domain.TargetStatement, "stmt-1")
	}
	rig.apply(t, "app-1", "receipt-1", "map-receipt-1", domain.TargetStatement, "stmt-1", 9_000)
	if said := rig.refused(t, "app-2", "receipt-2", "map-receipt-2", "stmt-1", 1_001); !strings.Contains(said, "stmt-1") {
		t.Fatalf("没有点名是哪张单：%q", said)
	}
	rig.apply(t, "app-3", "receipt-2", "map-receipt-2", domain.TargetStatement, "stmt-1", 1_000)
	rig.refused(t, "app-4", "receipt-2", "map-receipt-2", "stmt-1", 1)
	rig.reverse(t, "app-1")
	rig.apply(t, "app-5", "receipt-2", "map-receipt-2", domain.TargetStatement, "stmt-1", 9_000)
}

// Covers: 收过钱的对账单作废了，那笔钱就又要人办：点名挂在哪张作废的单上，撤掉以后不再点名；作废的单不再收钱。
func TestMoneyOnAVoidedStatementIsNotSettled(t *testing.T) {
	rig := newSpreadRig(t)
	rig.confirmCharges(t, 50_000)
	rig.adopt(t, "receipt-1", domain.FundsReceiptConfirmed, 10_000)
	rig.mapTo(t, "map-1", "receipt-1", domain.TargetStatement, "stmt-1")
	rig.apply(t, "app-1", "receipt-1", "map-1", domain.TargetStatement, "stmt-1", 10_000)
	if row := rig.moneyRow(t, "receipt-1"); !row.Settled || len(row.VoidedStatements) != 0 {
		t.Fatalf("核完了的：%+v", row)
	}
	if _, err := rig.pool.Exec(t.Context(),
		`UPDATE settlement_accounting.customer_statement SET void_basis = 'SYN-VOID', voided_at = now() WHERE statement_number = 'stmt-1'`); err != nil {
		t.Fatalf("作废：%v", err)
	}
	if row := rig.moneyRow(t, "receipt-1"); row.Settled || !slices.Equal(row.VoidedStatements, []string{"stmt-1"}) {
		t.Fatalf("单作废以后没有要人撤：%+v", row)
	}
	rig.reverse(t, "app-1")
	if row := rig.moneyRow(t, "receipt-1"); row.Settled || len(row.VoidedStatements) != 0 {
		t.Fatalf("撤掉以后还点名作废的单：%+v", row)
	}
	if said := rig.refused(t, "app-2", "receipt-1", "map-1", "stmt-1", 1); !strings.Contains(said, "作废") {
		t.Fatalf("作废的单还收钱：%q", said)
	}
}

// Covers: 退款认到一个同币种账户就办完了；认到两个账户、认到别的币种的账户、核完以后更正变小的，都还要人办。
func TestARefundIsSettledOnlyOnItsOneAccount(t *testing.T) {
	rig := newSpreadRig(t)
	if _, err := rig.pool.Exec(t.Context(),
		`INSERT INTO settlement_accounting.settlement_account
			(tenant_id, account_id, legal_entity_id, counterparty_id, direction, currency, settlement_policy_id, responsibility_basis, registered_at)
		 VALUES ('tenant-receipt', 'acct-usd', 'le-1', 'shipper-3', 'RECEIVABLE', 'USD', 'policy-1', 'contract-1', now())`); err != nil {
		t.Fatalf("USD 应收账户：%v", err)
	}
	for _, fact := range []string{"one", "two", "usd", "over"} {
		rig.adopt(t, fact, domain.FundsReturned, 2_000)
	}
	rig.mapTo(t, "map-one", "one", domain.TargetAccount, "acct-1")
	rig.mapTo(t, "map-two-1", "two", domain.TargetAccount, "acct-1")
	rig.mapTo(t, "map-two-2", "two", domain.TargetAccount, "acct-2")
	rig.mapTo(t, "map-usd", "usd", domain.TargetAccount, "acct-usd")
	rig.mapTo(t, "map-over", "over", domain.TargetAccount, "acct-2")
	rig.apply(t, "app-over", "over", "map-over", domain.TargetAccount, "acct-2", 2_000)
	rig.correctAmount(t, "over", 1_500)
	for fact, want := range map[string]bool{"one": true, "two": false, "usd": false, "over": false} {
		if row := rig.moneyRow(t, fact); row.Settled != want {
			t.Errorf("%s 没有要再分的 = %v，要 %v：%+v", fact, row.Settled, want, row)
		}
	}
	rig.apply(t, "app-two", "two", "map-two-2", domain.TargetAccount, "acct-2", 2_000)
	if row := rig.moneyRow(t, "two"); !row.Settled {
		t.Errorf("分清以后还说没办完：%+v", row)
	}
}
