package postgres_test

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	adapter "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

func voucherBookForTest(t *testing.T, change func(*domain.LedgerBookSpec)) domain.LedgerBook {
	t.Helper()
	spec := domain.LedgerBookSpec{
		LegalEntity: catalogueRef(t, domain.NewLegalEntityReference, "SYN-LE-01"), Currency: "CNY", Timezone: "Asia/Shanghai", Word: "记",
		Postings: []domain.PostingAccount{{Role: domain.PostingReceivable, Account: "1122"}, {Role: domain.PostingBank, Account: "100201"}},
		Rates:    []domain.BookRate{{Currency: "USD", Series: "SYN-FX-USD-CNY"}},
		Layouts: []domain.VoucherLayout{{
			Name: "SYN 版式", File: domain.LayoutWorkbook, DateFormat: "YYYY-MM-DD",
			Columns: []domain.LayoutColumn{
				{Header: "日期", Field: domain.FieldVoucherDate}, {Header: "凭证号", Field: domain.FieldVoucherNumber},
				{Header: "摘要", Field: domain.FieldSummary}, {Header: "科目", Field: domain.FieldAccountCode},
				{Header: "借方", Field: domain.FieldDebit}, {Header: "贷方", Field: domain.FieldCredit},
			},
		}},
	}
	for _, kind := range domain.VoucherKinds() {
		spec.Kinds = append(spec.Kinds, domain.VoucherCoverage{Kind: kind, From: "2026-12"})
	}
	if change != nil {
		change(&spec)
	}
	book, err := domain.NewLedgerBook(spec)
	if err != nil {
		t.Fatal(err)
	}
	return book
}

func voucherStores(t *testing.T, db *bentopg.DB) (*adapter.LedgerBooks, *adapter.VoucherSources, *adapter.VoucherBatches) {
	t.Helper()
	books, booksErr := adapter.NewLedgerBooks(db)
	sources, sourcesErr := adapter.NewVoucherSources(db)
	batches, batchesErr := adapter.NewVoucherBatches(db)
	if err := errors.Join(booksErr, sourcesErr, batchesErr); err != nil {
		t.Fatal(err)
	}
	return books, sources, batches
}

func TestVoucherStoresRefuseToRunOutsideATransaction(t *testing.T) {
	db := catalogueDB(t)
	books, _, batches := voucherStores(t, db)
	tenant, book := registerTenant(t), voucherBookForTest(t, nil)
	event := ports.VoucherBatchEvent{Kind: ports.VoucherEventGenerated, At: time.Now(), Operator: "SYN-OPERATOR"}
	_, saveBook := books.SaveLedgerBook(t.Context(), tenant, book, time.Now())
	_, saveBatch := batches.SaveVoucherBatch(t.Context(), tenant, ports.VoucherBatch{}, domain.VoucherComposition{}, event)
	_, moveBatch := batches.MoveVoucherBatch(t.Context(), tenant, "SYN-B", ports.VoucherBatchGenerated, ports.VoucherBatchVoided, event)
	for name, err := range map[string]error{
		"SaveLedgerBook": saveBook, "SaveVoucherBatch": saveBatch, "MoveVoucherBatch": moveBatch,
		"LockLedgerBook": batches.LockLedgerBook(t.Context(), tenant, book.LegalEntity()),
	} {
		if !errors.Is(err, bentopg.ErrTransactionRequired) {
			t.Errorf("事务外 %s 应答 ErrTransactionRequired，实得：%v", name, err)
		}
	}
}

// Covers: 账套按法人排版次——内容不变是重放，改了追加一版，照着旧版来的不追加，读回来与登进去的逐格相同；别的租户读不到。
func TestLedgerBooksAppendRevisions(t *testing.T) {
	db := catalogueDB(t)
	books, _, _ := voucherStores(t, db)
	tenant := registerTenant(t)
	save := func(book domain.LedgerBook, want ports.CatalogueRegistrationEffect) {
		t.Helper()
		if err := db.Transactor().WithinTransaction(t.Context(), func(ctx context.Context) error {
			effect, err := books.SaveLedgerBook(ctx, tenant, book, time.Date(2026, 12, 20, 9, 0, 0, 0, time.UTC))
			if err != nil || effect != want {
				return errOrEffect(err, effect, want)
			}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
	}
	first := voucherBookForTest(t, nil)
	second := voucherBookForTest(t, func(spec *domain.LedgerBookSpec) { spec.Word = "转" })
	save(first, ports.CatalogueRegistered)
	save(first, ports.CatalogueReplay)
	save(second, ports.CatalogueRegistered)
	// 照着的已不是最新一版的不追加；与最新一版逐格相同的照样是重放。
	late, err := domain.NewSeenRevision(1)
	if err != nil {
		t.Fatal(err)
	}
	save(first.Seeing(late), ports.CatalogueConflict)
	save(second.Seeing(late), ports.CatalogueReplay)
	found, registered, err := books.LedgerBook(t.Context(), tenant, first.LegalEntity())
	if err != nil || !registered || found.Revision != 2 || fmt.Sprint(found.Book.Spec()) != fmt.Sprint(second.Spec()) {
		t.Fatalf("最新一版 = %+v 在册 %v err %v", found, registered, err)
	}
	if listed, err := books.ListLedgerBooks(t.Context(), tenant); err != nil || len(listed) != 1 || listed[0].Revision != 2 {
		t.Fatalf("列出 = %+v err %v", listed, err)
	}
	if _, registered, _ := books.LedgerBook(t.Context(), catalogueRef(t, domain.NewTenantID, "tenant-b"), first.LegalEntity()); registered {
		t.Fatal("别的租户读不到这个账套")
	}
}

func voucherDBOver(t *testing.T, fixture *catalogueFixture) *bentopg.DB {
	t.Helper()
	db, err := bentopg.NewDB(fixture.pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatal(err)
	}
	return db
}

// seedVoucherFacts 种一套各种结算事实都有的册：启用月之前的、迟到的、下个月的、别家法人的都有一笔。
func seedVoucherFacts(t *testing.T, fixture *catalogueFixture) {
	t.Helper()
	seed := func(sql string, args ...any) { t.Helper(); fixture.seed(t, sql, args...) }
	for _, account := range [][]string{
		{"ACC-R", "SYN-LE-01", "SYN-CUST", "RECEIVABLE"}, {"ACC-R2", "SYN-LE-01", "SYN-CUST-2", "RECEIVABLE"},
		{"ACC-P", "SYN-LE-01", "SYN-SUP", "PAYABLE"}, {"ACC-O", "SYN-LE-02", "SYN-CUST", "RECEIVABLE"},
	} {
		seed(`INSERT INTO settlement_accounting.settlement_account
			(tenant_id, account_id, legal_entity_id, counterparty_id, direction, currency, settlement_policy_id, responsibility_basis, registered_at)
			VALUES ('tenant-a', $1, $2, $3, $4, 'CNY', 'SYN-POLICY', 'SYN-BASIS', now())`, account[0], account[1], account[2], account[3])
	}
	charge := func(id, entity string, minor int, confirmed string, attributed any) {
		seed(`INSERT INTO settlement_accounting.customer_charge
			(tenant_id, charge_id, fee_item, evaluation_ref, settlement_currency, settlement_minor, original_currency, original_minor, stage,
			 confirmation_basis, formed_at, confirmed_at, recorded_at, responsible_entity, counterparty_ref, charge_direction,
			 settlement_account_id, contract_basis, primary_charging_scope, source_fact_ref, attribution_date)
			VALUES ('tenant-a', $1, 'SYN-FEE', 'EV-' || $1, 'CNY', $3, 'CNY', $3, 'CONFIRMED', 'SYN-BASIS', '2026-11-01', $4::timestamptz, now(), $2,
			 'SYN-CUST', 'RECEIVABLE', 'ACC-R', 'SYN-CONTRACT', 'SYN-SCOPE', 'SYN-FACT', $5::date)`, id, entity, minor, confirmed, attributed)
	}
	charge("CH-1", "SYN-LE-01", 1000, "2026-12-06T02:00:00Z", "2026-12-05")
	charge("CH-OLD", "SYN-LE-01", 1100, "2026-11-11T02:00:00Z", "2026-11-10")
	charge("CH-LATE", "SYN-LE-01", 1200, "2026-12-02T02:00:00Z", "2026-11-28")
	charge("CH-NEXT", "SYN-LE-01", 1300, "2026-12-30T02:00:00Z", "2027-01-02")
	charge("CH-NODAY", "SYN-LE-01", 1400, "2026-12-07T02:00:00Z", nil)
	charge("CH-OTHER", "SYN-LE-02", 1500, "2026-12-06T02:00:00Z", "2026-12-05")
	for _, adjustment := range [][]any{
		{"ADJ-1", "PRICING_CORRECTION", "DEBIT", "EV-A", nil, 50, "2026-12-08T02:00:00Z"},
		{"ADJ-2", "PRICING_CORRECTION", "CREDIT", "EV-B", nil, 70, "2026-12-09T02:00:00Z"},
		{"ADJ-3", "COMMERCIAL_CONCESSION", "CREDIT", nil, "SYN-AUTH", 30, "2026-12-10T02:00:00Z"},
	} {
		seed(`INSERT INTO settlement_accounting.charge_adjustment
			(tenant_id, adjustment_id, charge_id, kind, direction, evaluation_ref, authorization_ref, original_currency, original_minor,
			 settlement_currency, settlement_minor, formed_at, recorded_at)
			VALUES ('tenant-a', $1, 'CH-1', $2, $3, $4, $5, 'CNY', $6, 'CNY', $6, $7::timestamptz, now())`, adjustment...)
	}
	compensation := func(id string, sequence, entry int, method, decided string, supersededBy, supersededAt any) {
		seed(`INSERT INTO settlement_accounting.claim_compensation
			(tenant_id, compensation_id, claim_batch, claim_item, claim_reference, customer_id, sequence, parcel_id, conclusion_version,
			 legal_entity_id, account_id, currency, goods_minor, freight_minor, entry_minor, method, computation, decided_by, decided_at,
			 superseded_by, superseded_at, recorded_at)
			VALUES ('tenant-a', $1, 'SYN-CB', '1', 'SYN-CR', 'SYN-LOGIN', $2, 'SYN-P', 1, 'SYN-LE-01', 'ACC-R', 'CNY', $3, 0, $3, $4, '{}', 'SYN-OP',
			 $5::timestamptz, $6, $7::timestamptz, now())`, id, sequence, entry, method, decided, supersededBy, supersededAt)
	}
	compensation("CP-2", 2, 800, "PAYOUT", "2026-12-12T02:00:00Z", nil, nil)
	compensation("CP-1", 1, 500, "OFFSET", "2026-12-11T02:00:00Z", "CP-2", "2026-12-12T02:00:00Z")
	seed(`INSERT INTO settlement_accounting.supplier_expected_cost
		(tenant_id, version, occurrence_id, occurrence_reason, occurrence_version, occurred_at, fee_item, purchase_rule_version, agreement_ref,
		 evaluation_ref, original_currency, original_minor, settlement_currency, settlement_minor, recorded_at)
		VALUES ('tenant-a', 'EC-1', 'SYN-OCC', 'SYN', 'v1', now(), 'SYN-FEE', 'v1', 'SYN-AG', 'EV-COST', 'CNY', 600, 'CNY', 600, now())`)
	seed(`INSERT INTO settlement_accounting.supplier_cost_adjustment
		(tenant_id, version, supplier_ref, fee_item, kind, basis, currency, amount_minor, original, entered_by, registered_at, parcel_ids)
		VALUES ('tenant-a', 'ADJ/1', 'SYN-SUP', 'SYN-FEE-SURCHARGE', 'SURCHARGE', 'SYN-DOC', 'CNY', 90, 'SYN', 'SYN-OP', now(), '{SYN-P}')`)
	for _, payable := range [][]any{{"PY-1", "EC-1", 600, "YF-001"}, {"PY-2", "ADJ/1", 90, nil}} {
		seed(`INSERT INTO settlement_accounting.audited_payable
			(tenant_id, payable_id, claim_id, line_ref, expected_version, legal_entity, account_id, currency, amount_minor, auditor_ref, audited_at,
			 content_digest, recorded_at, document_number)
			VALUES ('tenant-a', $1, 'SYN-CLAIM', $1, $2, 'SYN-LE-01', 'ACC-P', 'CNY', $3, 'SYN-OP', '2026-12-13T02:00:00Z', 'd', now(), $4)`, payable...)
	}
	for _, note := range [][]any{{"v1", 100, "2026-12-14T02:00:00Z"}, {"v2", 150, "2026-12-15T02:00:00Z"}} {
		seed(`INSERT INTO settlement_accounting.supplier_credit_note
			(tenant_id, note_id, note_version, payable_id, claim_id, account_id, currency, amount_minor, reason_ref, issued_at, content_digest, recorded_at)
			VALUES ('tenant-a', 'CN-1', $1, 'PY-1', 'SYN-CLAIM', 'ACC-P', 'CNY', $2, 'SYN', $3::timestamptz, 'd', $3::timestamptz)`, note...)
	}
	seed(`INSERT INTO settlement_accounting.recovery_amount
		(tenant_id, matter_id, sequence, parcel_id, counterparty_ref, basis, legal_entity_id, currency, goods_minor, freight_minor, computation, decided_by, decided_at, recorded_at)
		VALUES ('tenant-a', 'RM-1', 1, 'SYN-P', 'SYN-SUP', 'SYN', 'SYN-LE-01', 'USD', 3500, 0, '{}', 'SYN-OP', now(), now())`)
	seed(`INSERT INTO settlement_accounting.recovery_acknowledgement
		(tenant_id, acknowledgement_id, parcel_id, counterparty_ref, legal_entity_id, currency, acknowledged_minor, amount_sequence, response_sequence,
		 response_reference, responded_at, recorded_at)
		VALUES ('tenant-a', 'RM-1', 'SYN-P', 'SYN-SUP', 'SYN-LE-01', 'USD', 3000, 1, 1, 'SYN', '2026-12-16T02:00:00Z', now())`)
	fact := func(id, version, kind string, minor int, occurred string, corrects any) {
		seed(`INSERT INTO settlement_accounting.external_funds_fact (tenant_id, fact_id, recorded_at) VALUES ('tenant-a', $1, now()) ON CONFLICT DO NOTHING`, id)
		seed(`INSERT INTO settlement_accounting.external_funds_fact_version
			(tenant_id, fact_id, version, source_ref, kind, currency, amount_minor, occurred_at, corrects, corrected_at, content_digest, recorded_at)
			VALUES ('tenant-a', $1, $2, 'SYN-BANK-02', $3, 'CNY', $4, $5::timestamptz, $6, CASE WHEN $6::text IS NULL THEN NULL ELSE $5::timestamptz END, 'd', now())`,
			id, version, kind, minor, occurred, corrects)
	}
	fact("F-IN", "v1", "RECEIPT_CONFIRMED", 5000, "2026-12-17T02:00:00Z", nil)
	fact("F-IN", "v2", "RECEIPT_CONFIRMED", 5200, "2026-12-17T02:00:00Z", "v1")
	fact("F-NOBODY", "v1", "RECEIPT_CONFIRMED", 10, "2026-12-17T02:00:00Z", nil)
	fact("F-SPLIT", "v1", "RECEIPT_CONFIRMED", 20, "2026-12-17T02:00:00Z", nil)
	fact("F-COD", "v1", "RECEIPT_CONFIRMED", 30, "2026-12-17T02:00:00Z", nil)
	fact("F-OUT", "v1", "PAYMENT_CONFIRMED", 450, "2026-12-18T02:00:00Z", nil)
	fact("F-FAILED", "v1", "PAYMENT_FAILED", 450, "2026-12-18T02:00:00Z", nil)
	fact("F-OTHER", "v1", "RECEIPT_CONFIRMED", 40, "2026-12-18T02:00:00Z", nil)
	// 库里是 12 月 31 日，账套时区里已是 1 月 1 日。
	fact("F-NEWYEAR", "v1", "RECEIPT_CONFIRMED", 60, "2026-12-31T16:30:00Z", nil)
	for index, mapping := range [][]string{
		{"F-IN", "ACCOUNT", "ACC-R"}, {"F-SPLIT", "ACCOUNT", "ACC-R"}, {"F-SPLIT", "ACCOUNT", "ACC-R2"}, {"F-COD", "COLLECTED_PRINCIPAL", "F-COD"},
		{"F-OUT", "PAYABLE", "PY-1"}, {"F-OUT", "CREDIT_NOTE", "CN-1"}, {"F-OUT", "RECOVERY_ACKNOWLEDGEMENT", "RM-1"},
		{"F-OTHER", "ACCOUNT", "ACC-O"}, {"F-NEWYEAR", "ACCOUNT", "ACC-R"},
	} {
		seed(`INSERT INTO settlement_accounting.funds_mapping (tenant_id, mapping_id, fact_id, target_kind, target_ref, basis, mapped_at, content_digest, recorded_at)
			VALUES ('tenant-a', $1, $2, $3, $4, 'SYN', now(), 'd', now())`, fmt.Sprintf("M-%d", index), mapping[0], mapping[1], mapping[2])
	}
	seed(`INSERT INTO settlement_accounting.settlement_application
		(tenant_id, application_id, fact_id, currency, fact_minor, applied_minor, allocations, basis, applied_at, reversal_basis, reversed_at, content_digest, recorded_at)
		VALUES ('tenant-a', 'AP-1', 'F-OUT', 'CNY', 450, 450,
		 '[{"target":"PY-1","mapping":"M-4","direction":"DEBIT","targetKind":"PAYABLE","amountMinor":600},
		   {"target":"CN-1","mapping":"M-5","direction":"CREDIT","targetKind":"CREDIT_NOTE","amountMinor":150}]',
		 'SYN', '2026-12-19T02:00:00Z', 'SYN', '2027-01-03T02:00:00Z', 'd', now())`)
}

func voucherQueryForTest(t *testing.T, book domain.LedgerBook, until string) ports.VoucherSourceQuery {
	t.Helper()
	location, err := book.Location()
	if err != nil {
		t.Fatal(err)
	}
	query := ports.VoucherSourceQuery{LegalEntity: book.LegalEntity(), Timezone: "Asia/Shanghai", Until: until, Limit: 100}
	for _, kind := range domain.VoucherKinds() {
		from, _ := book.CoveredFrom(kind)
		query.Windows = append(query.Windows, ports.VoucherKindWindow{Kind: kind, FromDay: from.FirstDay(), FromAt: from.StartsAt(location)})
	}
	return query
}

func writtenSources(sources []domain.VoucherSource) []string {
	var lines []string
	for _, source := range sources {
		lines = append(lines, strings.TrimSpace(fmt.Sprintf("%s %s %s %d%s %s %s", source.Key(), source.Date, source.Party, source.Minor, source.Currency,
			strings.Join(source.Evaluations(), "+"), source.Blocked)))
	}
	slices.Sort(lines)
	return lines
}

// Covers: 每一种结算事实各取成一条来源——启用月之前就形成的不取，之后才形成的迟到件取；期末按账套时区算；没有归属日的费用也取出来；
// 计价纠错带上它更正的那份评价；被取代的赔付另有一条冲回；贷项换版与资金更正只取差额；资金按指到谁归户，指不清的说为什么。
func TestVoucherSourcesCoverEverySettlementFact(t *testing.T) {
	fixture := newCatalogueFixture(t)
	seedVoucherFacts(t, fixture)
	db := voucherDBOver(t, fixture)
	_, reading, _ := voucherStores(t, db)
	book := voucherBookForTest(t, nil)
	found, err := reading.UnvouchedSources(t.Context(), registerTenant(t), voucherQueryForTest(t, book, "2026-12-31"))
	if err != nil {
		t.Fatal(err)
	}
	want := []string{
		"ADJUSTMENT/ADJ-1 2026-12-08 SYN-CUST 50CNY EV-A+EV-CH-1",
		"ADJUSTMENT/ADJ-2 2026-12-09 SYN-CUST -70CNY EV-B+EV-A",
		"ADJUSTMENT/ADJ-3 2026-12-10 SYN-CUST -30CNY EV-CH-1",
		"APPLICATION/AP-1 2026-12-19 SYN-SUP 450CNY",
		"CHARGE/CH-1 2026-12-05 SYN-CUST 1000CNY EV-CH-1",
		"CHARGE/CH-LATE 2026-11-28 SYN-CUST 1200CNY EV-CH-LATE",
		"CHARGE/CH-NODAY  SYN-CUST 1400CNY EV-CH-NODAY",
		"COMPENSATION/CP-1 2026-12-11 SYN-CUST 500CNY",
		"COMPENSATION/CP-2 2026-12-12 SYN-CUST 800CNY",
		"COMPENSATION_SUPERSEDED/CP-1 2026-12-12 SYN-CUST -500CNY",
		"CREDIT_NOTE/CN-1@v1 2026-12-14 SYN-SUP -100CNY EV-COST",
		"CREDIT_NOTE/CN-1@v2 2026-12-15 SYN-SUP -50CNY EV-COST",
		"FUNDS/F-COD/v1 2026-12-17  30CNY  FUNDS_COLLECTED_PRINCIPAL",
		"FUNDS/F-IN/v1 2026-12-17 SYN-CUST 5000CNY",
		"FUNDS/F-IN/v2 2026-12-17 SYN-CUST 200CNY",
		"FUNDS/F-NOBODY/v1 2026-12-17  10CNY  FUNDS_UNMAPPED",
		"FUNDS/F-OUT/v1 2026-12-18 SYN-SUP 450CNY",
		"FUNDS/F-SPLIT/v1 2026-12-17 SYN-CUST 20CNY  FUNDS_SPLIT_ACROSS_PARTIES",
		"PAYABLE/PY-1 2026-12-13 SYN-SUP 600CNY EV-COST",
		"PAYABLE/PY-2 2026-12-13 SYN-SUP 90CNY",
		"RECOVERY/RM-1#1#USD#0 2026-12-16 SYN-SUP 3000USD",
	}
	if got := writtenSources(found); !slices.Equal(got, want) {
		t.Fatalf("取到：\n%s\n要：\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
	next, err := reading.UnvouchedSources(t.Context(), registerTenant(t), voucherQueryForTest(t, book, "2027-01-31"))
	if err != nil {
		t.Fatal(err)
	}
	got := writtenSources(next)
	for _, later := range []string{
		"APPLICATION_REVERSAL/AP-1 2027-01-03 SYN-SUP -450CNY", "CHARGE/CH-NEXT 2027-01-02 SYN-CUST 1300CNY EV-CH-NEXT",
		"FUNDS/F-NEWYEAR/v1 2027-01-01 SYN-CUST 60CNY",
	} {
		if !slices.Contains(got, later) {
			t.Errorf("一月该取到 %q，实得：\n%s", later, strings.Join(got, "\n"))
		}
	}
	if len(got) != len(want)+3 {
		t.Errorf("一月该多 3 条，实得 %d 条", len(got))
	}
}

// Covers: 出过凭证的来源不再取，同一条来源不能同时占在两批里；作废放开，号接着用；认可金额改口只取差额，作废后同一次答复再取一回
// 全额也不撞键；入账与撤回各记一笔经过，此刻不在那个状态的移不动。
func TestAVoucherBatchTakesItsSourcesUntilVoided(t *testing.T) {
	fixture := newCatalogueFixture(t)
	seedVoucherFacts(t, fixture)
	db := voucherDBOver(t, fixture)
	books, sources, batches := voucherStores(t, db)
	tenant, book := registerTenant(t), voucherBookForTest(t, nil)
	period, err := domain.NewAccountingPeriod("2026-12")
	if err != nil {
		t.Fatal(err)
	}
	within := func(work func(ctx context.Context) error) error {
		return db.Transactor().WithinTransaction(t.Context(), work)
	}
	if err := within(func(ctx context.Context) error {
		_, err := books.SaveLedgerBook(ctx, tenant, book, time.Now())
		return err
	}); err != nil {
		t.Fatal(err)
	}
	unvouched := func(prefix string) []domain.VoucherSource {
		t.Helper()
		found, err := sources.UnvouchedSources(t.Context(), tenant, voucherQueryForTest(t, book, "2026-12-31"))
		if err != nil {
			t.Fatal(err)
		}
		return slices.DeleteFunc(found, func(source domain.VoucherSource) bool { return !strings.HasPrefix(source.Key(), prefix) })
	}
	generated := ports.VoucherBatchEvent{Kind: ports.VoucherEventGenerated, At: time.Date(2026, 12, 31, 9, 0, 0, 0, time.UTC), Operator: "SYN-OP-1"}
	save := func(taken []domain.VoucherSource) (ports.VoucherBatch, error) {
		t.Helper()
		var saved ports.VoucherBatch
		err := within(func(ctx context.Context) error {
			first, err := batches.NextVoucherNumber(ctx, tenant, book.LegalEntity(), period)
			if err != nil {
				return err
			}
			composition := domain.VoucherComposition{Vouchers: []domain.Voucher{{
				Number: first, Kind: domain.VoucherRecovery, Date: "2026-12-31", Summary: "SYN 摘要", Party: "SYN-SUP", Currency: "USD", Rate: "7.1", BookMinor: 700,
				Entries: []domain.VoucherEntry{{Debit: true, Account: "1122", OriginalMinor: 100, BookMinor: 700}, {Account: "100201", OriginalMinor: 100, BookMinor: 700}},
			}}}
			for _, source := range taken {
				composition.Sources = append(composition.Sources, domain.VouchedSource{Source: source, Voucher: first})
			}
			saved, err = batches.SaveVoucherBatch(ctx, tenant, ports.VoucherBatch{
				LegalEntity: "SYN-LE-01", Period: period.String(), BookRevision: 1, BookCurrency: "CNY", FirstNumber: first, LastNumber: first,
				Vouchers: 1, Sources: len(taken), BookMinor: 700, Digest: "SYN",
			}, composition, generated)
			return err
		})
		return saved, err
	}

	recovery := unvouched("RECOVERY/")
	if vouched, err := batches.HasVouchers(t.Context(), tenant, book.LegalEntity()); err != nil || vouched {
		t.Fatalf("还没出过凭证，HasVouchers = %v %v", vouched, err)
	}
	first, err := save(recovery)
	if err != nil {
		t.Fatal(err)
	}
	if first.ID != "SYN-LE-01/2026-12/1" || first.FirstNumber != 1 || len(unvouched("RECOVERY/")) != 0 {
		t.Fatalf("第一批 = %+v，还剩 %v", first, writtenSources(unvouched("RECOVERY/")))
	}
	if _, err := save(recovery); err == nil {
		t.Fatal("同一条来源不能同时占在两批里")
	}

	fixture.seed(t, `UPDATE settlement_accounting.recovery_acknowledgement SET acknowledged_minor = 3400, response_sequence = 2 WHERE acknowledgement_id = 'RM-1'`)
	if got := writtenSources(unvouched("RECOVERY/")); !slices.Equal(got, []string{"RECOVERY/RM-1#2#USD#3000 2026-12-16 SYN-SUP 400USD"}) {
		t.Fatalf("改口后只取差额，实得 %v", got)
	}
	second, err := save(unvouched("RECOVERY/"))
	if err != nil || second.FirstNumber != 2 || second.Sequence != 2 {
		t.Fatalf("第二批 = %+v err %v", second, err)
	}

	move := func(batch string, from, to ports.VoucherBatchState, event ports.VoucherBatchEvent, want bool) {
		t.Helper()
		if err := within(func(ctx context.Context) error {
			moved, err := batches.MoveVoucherBatch(ctx, tenant, batch, from, to, event)
			if err == nil && moved != want {
				return fmt.Errorf("moved = %v，want %v", moved, want)
			}
			return err
		}); err != nil {
			t.Fatalf("%s %s→%s：%v", batch, from, to, err)
		}
	}
	at := time.Date(2027, 1, 4, 9, 0, 0, 0, time.UTC)
	voided := ports.VoucherBatchEvent{Kind: ports.VoucherEventVoided, At: at, Operator: "SYN-OP-1", Reason: "科目选错"}
	posted := ports.VoucherBatchEvent{Kind: ports.VoucherEventPosted, At: at, Operator: "SYN-OP-2"}
	move(second.ID, ports.VoucherBatchGenerated, ports.VoucherBatchPosted, posted, true)
	move(second.ID, ports.VoucherBatchGenerated, ports.VoucherBatchVoided, voided, false)
	move(first.ID, ports.VoucherBatchGenerated, ports.VoucherBatchVoided, voided, true)
	if got := writtenSources(unvouched("RECOVERY/")); !slices.Equal(got, []string{"RECOVERY/RM-1#2#USD#400 2026-12-16 SYN-SUP 3000USD"}) {
		t.Fatalf("作废第一批后该补回它那 3000，实得 %v", got)
	}
	if third, err := save(unvouched("RECOVERY/")); err != nil || third.FirstNumber != 3 || third.Sequence != 3 {
		t.Fatalf("第三批 = %+v err %v", third, err)
	}

	page, err := batches.ListVoucherBatches(t.Context(), tenant, 20, voucherBatchQuery(t, "legalEntity=SYN-LE-01"))
	listed := page.Rows
	if err != nil || len(listed) != 3 || listed[0].Sequence != 3 || listed[1].State != ports.VoucherBatchPosted || listed[2].State != ports.VoucherBatchVoided ||
		len(listed[2].Events) != 2 || listed[2].Events[0] != generated || listed[2].Events[1] != voided {
		t.Fatalf("批次 = %+v err %v", listed, err)
	}
	// 翻页接得上，不重不漏；按状态与公司收窄，各状态几批与各家出到哪一期另答。
	head, err := batches.ListVoucherBatches(t.Context(), tenant, 2, voucherBatchQuery(t, ""))
	if err != nil || len(head.Rows) != 2 || head.Total != 3 || head.Next == "" {
		t.Fatalf("头一页 = %+v err %v", head, err)
	}
	tail, err := batches.ListVoucherBatches(t.Context(), tenant, 2, voucherBatchQuery(t, "after="+url.QueryEscape(head.Next)))
	if err != nil || len(tail.Rows) != 1 || tail.Rows[0].ID != first.ID || tail.Next != "" {
		t.Fatalf("第二页 = %+v err %v", tail, err)
	}
	waiting, err := batches.ListVoucherBatches(t.Context(), tenant, 20, voucherBatchQuery(t, "state=GENERATED&period=2026-12"))
	if err != nil || len(waiting.Rows) != 1 || waiting.Rows[0].Sequence != 3 || !slices.Equal(waiting.Facets["state"], []cataloguepage.FacetCount{
		{Value: "GENERATED", Count: 1}, {Value: "POSTED", Count: 1}, {Value: "VOIDED", Count: 1},
	}) {
		t.Fatalf("待入账 = %+v err %v", waiting, err)
	}
	if other, err := batches.ListVoucherBatches(t.Context(), tenant, 20, voucherBatchQuery(t, "legalEntity=SYN-LE-02")); err != nil || len(other.Rows) != 0 {
		t.Fatalf("别家 = %+v err %v", other, err)
	}
	standings, err := batches.VoucherStandings(t.Context(), tenant)
	if err != nil || !slices.Equal(standings, []ports.VoucherEntityStanding{{LegalEntity: "SYN-LE-01", LastPeriod: "2026-12", Waiting: 1}}) {
		t.Fatalf("各家 = %+v err %v", standings, err)
	}
	found, exists, err := batches.VoucherBatch(t.Context(), tenant, second.ID)
	if err != nil || !exists || len(found.Events) != 2 || found.Events[1] != posted || found.BookMinor != 700 {
		t.Fatalf("第二批 = %+v 在册 %v err %v", found, exists, err)
	}
	vouchers, err := batches.Vouchers(t.Context(), tenant, second.ID)
	if err != nil || len(vouchers) != 1 || vouchers[0].Number != 2 || len(vouchers[0].Entries) != 2 || vouchers[0].Entries[0].BookMinor != 700 {
		t.Fatalf("凭证 = %+v err %v", vouchers, err)
	}
	rows, err := batches.VoucherSources(t.Context(), tenant, second.ID, 2, 10)
	if err != nil || len(rows) != 1 || rows[0].AmountMinor != 400 || rows[0].Document != "RM-1" || rows[0].Date != "2026-12-16" || rows[0].Kind != domain.SourceRecovery {
		t.Fatalf("来源 = %+v err %v", rows, err)
	}
	if vouched, err := batches.HasVouchers(t.Context(), tenant, book.LegalEntity()); err != nil || !vouched {
		t.Fatalf("出过凭证，HasVouchers = %v %v", vouched, err)
	}
}

func voucherBatchQuery(t *testing.T, raw string) cataloguepage.Query {
	t.Helper()
	values, err := cataloguepage.ParseQuery(raw)
	if err != nil {
		t.Fatal(err)
	}
	query, err := ports.VoucherBatchPages.Decode(values)
	if err != nil {
		t.Fatal(err)
	}
	return query
}
