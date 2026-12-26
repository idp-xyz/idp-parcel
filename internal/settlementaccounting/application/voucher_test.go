package application_test

import (
	"context"
	"errors"
	"slices"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// ledgerBookDouble 替账套册，至多一个账套。
type ledgerBookDouble struct {
	book   *ports.LedgerBookRevision
	saved  []domain.LedgerBook
	effect ports.CatalogueRegistrationEffect
}

func (register *ledgerBookDouble) LedgerBook(_ context.Context, _ domain.TenantID, entity domain.LegalEntityReference) (ports.LedgerBookRevision, bool, error) {
	if register.book == nil || register.book.Book.LegalEntity() != entity {
		return ports.LedgerBookRevision{}, false, nil
	}
	return *register.book, true, nil
}

func (register *ledgerBookDouble) ListLedgerBooks(context.Context, domain.TenantID) ([]ports.LedgerBookRevision, error) {
	if register.book == nil {
		return nil, nil
	}
	return []ports.LedgerBookRevision{*register.book}, nil
}

func (register *ledgerBookDouble) SaveLedgerBook(_ context.Context, _ domain.TenantID, book domain.LedgerBook, _ time.Time) (ports.CatalogueRegistrationEffect, error) {
	register.saved = append(register.saved, book)
	if register.effect != 0 {
		return register.effect, nil
	}
	return ports.CatalogueRegistered, nil
}

// voucherDeskDouble 替生成凭证要读写的其余各册。
type voucherDeskDouble struct {
	accounts map[string]domain.VoucherAccount
	sources  []domain.VoucherSource
	asked    ports.VoucherSourceQuery
	ratesAt  [][2]time.Time
	batches  map[string]ports.VoucherBatch
	vouched  bool
	locked   int
	next     int
}

func (desk *voucherDeskDouble) VoucherAccounts(context.Context, domain.TenantID) (map[string]domain.VoucherAccount, map[domain.LedgerSide]map[string]string, error) {
	return desk.accounts, map[domain.LedgerSide]map[string]string{domain.LedgerSideIncome: {"FREIGHT": "600101"}}, nil
}

func (desk *voucherDeskDouble) UnvouchedSources(_ context.Context, _ domain.TenantID, query ports.VoucherSourceQuery) ([]domain.VoucherSource, error) {
	desk.asked = query
	return desk.sources, nil
}

func (desk *voucherDeskDouble) ChargeCompositions(_ context.Context, _ domain.TenantID, evaluations []string) (map[string][]domain.ChargeAmount, error) {
	found := map[string][]domain.ChargeAmount{}
	for _, evaluation := range evaluations {
		found[evaluation] = []domain.ChargeAmount{{Code: "FREIGHT", Amount: "1"}}
	}
	return found, nil
}

func (desk *voucherDeskDouble) VoucherParties(_ context.Context, _ domain.TenantID, _ string, parties []string) (map[string]domain.VoucherParty, error) {
	found := map[string]domain.VoucherParty{}
	for _, party := range parties {
		found[party] = domain.VoucherParty{Name: "SYN " + party}
	}
	return found, nil
}

func (desk *voucherDeskDouble) RateOn(_ context.Context, _ domain.TenantID, series string, inForceAt, on time.Time) (ports.OperatingRate, bool, error) {
	desk.ratesAt = append(desk.ratesAt, [2]time.Time{inForceAt, on})
	return ports.OperatingRate{Rate: "7.1", Series: series, SeriesVersion: "v1"}, true, nil
}

func (desk *voucherDeskDouble) MinorScale(string) (int, bool) { return 2, true }

func (desk *voucherDeskDouble) LockLedgerBook(context.Context, domain.TenantID, domain.LegalEntityReference) error {
	desk.locked++
	return nil
}

func (desk *voucherDeskDouble) NextVoucherNumber(context.Context, domain.TenantID, domain.LegalEntityReference, domain.AccountingPeriod) (int, error) {
	return desk.next, nil
}

func (desk *voucherDeskDouble) SaveVoucherBatch(
	_ context.Context, _ domain.TenantID, batch ports.VoucherBatch, _ domain.VoucherComposition, event ports.VoucherBatchEvent,
) (ports.VoucherBatch, error) {
	batch.ID, batch.State, batch.Events = "SYN-BATCH", ports.VoucherBatchGenerated, []ports.VoucherBatchEvent{event}
	desk.batches[batch.ID] = batch
	return batch, nil
}

func (desk *voucherDeskDouble) MoveVoucherBatch(
	_ context.Context, _ domain.TenantID, id string, from, to ports.VoucherBatchState, event ports.VoucherBatchEvent,
) (bool, error) {
	batch := desk.batches[id]
	if batch.State != from {
		return false, nil
	}
	batch.State, batch.Events = to, append(batch.Events, event)
	desk.batches[id] = batch
	return true, nil
}

func (desk *voucherDeskDouble) VoucherBatch(_ context.Context, _ domain.TenantID, id string) (ports.VoucherBatch, bool, error) {
	batch, found := desk.batches[id]
	return batch, found, nil
}

func (desk *voucherDeskDouble) ListVoucherBatches(context.Context, domain.TenantID, int, cataloguepage.Query) (cataloguepage.Result[ports.VoucherBatch], error) {
	return cataloguepage.Result[ports.VoucherBatch]{}, nil
}

func (desk *voucherDeskDouble) VoucherStandings(context.Context, domain.TenantID) ([]ports.VoucherEntityStanding, error) {
	return nil, nil
}

func (desk *voucherDeskDouble) Vouchers(context.Context, domain.TenantID, string) ([]domain.Voucher, error) {
	return []domain.Voucher{{Number: 1}}, nil
}

func (desk *voucherDeskDouble) VoucherSources(context.Context, domain.TenantID, string, int, int) ([]ports.VouchedSourceRow, error) {
	return nil, nil
}

func (desk *voucherDeskDouble) HasVouchers(context.Context, domain.TenantID, domain.LegalEntityReference) (bool, error) {
	return desk.vouched, nil
}

func ledgerBookFor(t *testing.T, change func(*domain.LedgerBookSpec)) domain.LedgerBook {
	t.Helper()
	spec := domain.LedgerBookSpec{
		LegalEntity: mustAccountValue(t, domain.NewLegalEntityReference, "SYN-LE-01"), Currency: "CNY", Timezone: "Asia/Shanghai", Word: "记",
		Kinds:    []domain.VoucherCoverage{{Kind: domain.VoucherReceivable, From: "2026-11"}, {Kind: domain.VoucherPayable, From: "2027-01"}},
		Postings: []domain.PostingAccount{{Role: domain.PostingReceivable, Account: "1122"}},
		Rates:    []domain.BookRate{{Currency: "USD", Series: "SYN-FX"}},
		Layouts: []domain.VoucherLayout{{
			Name: "SYN 版式", File: domain.LayoutWorkbook, DateFormat: "YYYY-MM-DD",
			Columns: []domain.LayoutColumn{
				{Header: "日期", Field: domain.FieldVoucherDate}, {Header: "凭证号", Field: domain.FieldVoucherNumber},
				{Header: "摘要", Field: domain.FieldSummary}, {Header: "科目", Field: domain.FieldAccountCode},
				{Header: "借方", Field: domain.FieldDebit}, {Header: "贷方", Field: domain.FieldCredit},
			},
		}},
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

func voucherDesk() *voucherDeskDouble {
	return &voucherDeskDouble{
		accounts: map[string]domain.VoucherAccount{
			"1122": {Name: "应收账款", Category: domain.LedgerAccountAsset, Usable: true}, "600101": {Name: "运费收入", Category: domain.LedgerAccountProfitLoss, Usable: true},
			"1002": {Name: "银行存款", Category: domain.LedgerAccountAsset}, "4001": {Name: "实收资本", Category: domain.LedgerAccountEquity, Usable: true},
		},
		sources: []domain.VoucherSource{
			domain.ChargeVoucherSource("CH-1", "2026-12-05", "SYN-CUST", "CNY", 1000, "EV-1"),
			domain.ChargeVoucherSource("CH-2", "2026-12-06", "SYN-CUST", "USD", 100, "EV-2"),
			domain.ChargeVoucherSource("CH-3", "", "SYN-CUST", "CNY", 300, "EV-3"),
		},
		batches: map[string]ports.VoucherBatch{}, next: 4,
	}
}

// Covers: 预览——没设账套、期间没开始、期间早于启用月各停在自己那一格；能出时只问此期间已启用的那几种，期末没到就截到账套时区的今天，
// 汇率取期初那一刻；生成按同样口径再编一遍，摘要对不上不生成，没有可出的也不落空批。
func TestVouchersArePreviewedThenGeneratedFromTheSameFacts(t *testing.T) {
	desk := voucherDesk()
	books := &ledgerBookDouble{}
	// 库里是 12 月 19 日 17 点，账套时区里已是 20 日。
	handler, err := application.NewVoucherHandler(application.VoucherDeps{
		Books: books, Accounts: desk, Sources: desk, Compositions: desk, Parties: desk, Rates: desk, Batches: desk,
		Clock: fixedClock{at: time.Date(2026, 12, 19, 17, 0, 0, 0, time.UTC)},
	})
	if err != nil {
		t.Fatal(err)
	}
	period := func(value string) domain.AccountingPeriod {
		t.Helper()
		parsed, err := domain.NewAccountingPeriod(value)
		if err != nil {
			t.Fatal(err)
		}
		return parsed
	}
	plan := application.VoucherPlan{
		TenantID: mustAccountValue(t, domain.NewTenantID, "SYN-T1"), LegalEntity: mustAccountValue(t, domain.NewLegalEntityReference, "SYN-LE-01"),
		Period: period("2026-12"),
	}
	outcome := func(month string, want application.VoucherPreviewOutcome) {
		t.Helper()
		asked := plan
		asked.Period = period(month)
		preview, err := handler.Preview(t.Context(), asked)
		if err != nil || preview.Outcome != want {
			t.Fatalf("%s 预览 = %q err %v，want %q", month, preview.Outcome, err, want)
		}
	}
	outcome("2026-12", application.VoucherBookNotConfigured)
	books.book = &ports.LedgerBookRevision{Book: ledgerBookFor(t, nil), Revision: 3}
	outcome("2027-01", application.VoucherPeriodNotStarted)
	outcome("2026-10", application.VoucherPeriodNotCovered)

	preview, err := handler.Preview(t.Context(), plan)
	if err != nil || preview.Outcome != application.VoucherPreviewReady {
		t.Fatalf("预览 = %+v err %v", preview, err)
	}
	shanghai := time.FixedZone("UTC+8", 8*60*60)
	if len(desk.asked.Windows) != 1 || desk.asked.Windows[0].Kind != domain.VoucherReceivable || desk.asked.Windows[0].FromDay != "2026-11-01" ||
		!desk.asked.Windows[0].FromAt.Equal(time.Date(2026, 11, 1, 0, 0, 0, 0, shanghai)) || desk.asked.Until != "2026-12-20" {
		t.Fatalf("问来源的条件 = %+v", desk.asked)
	}
	if len(desk.ratesAt) != 1 || !desk.ratesAt[0][0].Equal(time.Date(2026, 12, 19, 17, 0, 0, 0, time.UTC)) ||
		!desk.ratesAt[0][1].Equal(time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)) {
		t.Fatalf("汇率取在 %v，该是此刻在用的那一版里当月一日的取值", desk.ratesAt)
	}
	vouchers := preview.Composition.Vouchers
	if preview.FirstNumber != 4 || len(vouchers) != 2 || vouchers[0].Number != 4 || vouchers[0].Date != "2026-12-20" || vouchers[1].BookMinor != 710 ||
		preview.Composition.Blocked != 1 || preview.Composition.Gaps[0].Cause != domain.GapNoAttributionDate || preview.Digest == "" {
		t.Fatalf("编出 %+v，缺口 %+v", vouchers, preview.Composition.Gaps)
	}

	plan.FirstNumber = preview.FirstNumber
	command := application.GenerateVouchersCommand{Plan: plan, Digest: preview.Digest, Operator: "OPERATOR/SYN"}
	desk.sources = append(desk.sources, domain.ChargeVoucherSource("CH-4", "2026-12-07", "SYN-CUST", "CNY", 5, "EV-4"))
	if result, err := handler.Generate(t.Context(), command); err != nil || result.Outcome != application.VoucherPreviewStale || len(desk.batches) != 0 {
		t.Fatalf("预览之后多了一笔 = %+v err %v", result, err)
	}
	desk.sources = desk.sources[:3]
	command.Vouchers = []int{6}
	if _, err := handler.Generate(t.Context(), command); !errors.Is(err, application.ErrInvalidVoucherCommand) || len(desk.batches) != 0 {
		t.Fatalf("点了预览里没有的号 err = %v", err)
	}
	command.Vouchers = []int{5}
	picked, err := handler.Generate(t.Context(), command)
	if err != nil || picked.Batch.FirstNumber != 4 || picked.Batch.LastNumber != 4 || picked.Batch.Vouchers != 1 || picked.Batch.Sources != 1 || picked.Batch.BookMinor != 710 {
		t.Fatalf("只出第二张 = %+v err %v", picked, err)
	}
	desk.batches, desk.locked, command.Vouchers = map[string]ports.VoucherBatch{}, 0, nil
	result, err := handler.Generate(t.Context(), command)
	if err != nil || result.Outcome != application.VoucherBatchCreated || desk.locked != 1 {
		t.Fatalf("生成 = %+v 锁 %d 次 err %v", result, desk.locked, err)
	}
	if batch := result.Batch; batch.FirstNumber != 4 || batch.LastNumber != 5 || batch.Vouchers != 2 || batch.Sources != 2 || batch.BookMinor != 1710 ||
		batch.BookRevision != 3 || batch.Period != "2026-12" || batch.Events[0].Operator != "OPERATOR/SYN" {
		t.Fatalf("批次 = %+v", batch)
	}

	desk.sources = desk.sources[2:]
	empty, err := handler.Preview(t.Context(), plan)
	if err != nil {
		t.Fatal(err)
	}
	command.Digest = empty.Digest
	if result, err := handler.Generate(t.Context(), command); err != nil || result.Outcome != application.VouchersNothingToPost {
		t.Fatalf("都被缺口挡住 = %+v err %v", result, err)
	}
	command.Plan.Period = period("2027-01")
	if result, err := handler.Generate(t.Context(), command); err != nil || result.Outcome != application.VoucherGenerationRefused ||
		result.Preview != application.VoucherPeriodNotStarted {
		t.Fatalf("没开始的期间 = %+v err %v", result, err)
	}
	command.Digest = ""
	if _, err := handler.Generate(t.Context(), command); !errors.Is(err, application.ErrInvalidVoucherCommand) {
		t.Fatalf("没带摘要 err = %v", err)
	}
}

// Covers: 一批凭证的去向——已入账的不能直接作废，先撤回；撤回与作废要说为什么；册上没有的说没有；导出用账套此刻的版式。
func TestAPostedVoucherBatchIsWithdrawnBeforeVoiding(t *testing.T) {
	desk := voucherDesk()
	desk.batches["SYN-BATCH"] = ports.VoucherBatch{ID: "SYN-BATCH", LegalEntity: "SYN-LE-01", State: ports.VoucherBatchGenerated}
	handler, err := application.NewVoucherHandler(application.VoucherDeps{
		Books: &ledgerBookDouble{book: &ports.LedgerBookRevision{Book: ledgerBookFor(t, nil), Revision: 1}}, Accounts: desk, Sources: desk,
		Compositions: desk, Parties: desk, Rates: desk, Batches: desk, Clock: fixedClock{at: ledgerAt},
	})
	if err != nil {
		t.Fatal(err)
	}
	command := application.VoucherBatchCommand{
		TenantID: mustAccountValue(t, domain.NewTenantID, "SYN-T1"), Batch: "SYN-BATCH", Reason: " 科目选错 ", Operator: "OPERATOR/SYN",
	}
	step := func(name string, decide func(context.Context, application.VoucherBatchCommand) (bool, error), want bool) {
		t.Helper()
		if moved, err := decide(t.Context(), command); err != nil || moved != want {
			t.Fatalf("%s = %v err %v，want %v", name, moved, err, want)
		}
	}
	step("没入账就撤回", handler.WithdrawPosting, false)
	step("登记已入账", handler.ConfirmPosting, true)
	step("已入账直接作废", handler.Void, false)
	step("撤回", handler.WithdrawPosting, true)
	step("作废", handler.Void, true)
	step("作废过的登入账", handler.ConfirmPosting, false)
	var kinds []ports.VoucherBatchEventKind
	for _, event := range desk.batches["SYN-BATCH"].Events {
		kinds = append(kinds, event.Kind)
		if (event.Kind == ports.VoucherEventPosted) != (event.Reason == "") || event.Reason != "" && event.Reason != "科目选错" {
			t.Errorf("%s 的理由 = %q", event.Kind, event.Reason)
		}
	}
	if !slices.Equal(kinds, []ports.VoucherBatchEventKind{ports.VoucherEventPosted, ports.VoucherEventPostingWithdrawn, ports.VoucherEventVoided}) {
		t.Fatalf("经过 = %v", kinds)
	}
	if export, err := handler.Export(t.Context(), command.TenantID, "SYN-BATCH"); err != nil || len(export.Vouchers) != 1 || export.Book.Spec().Layouts[0].Name != "SYN 版式" {
		t.Fatalf("导出 = %+v err %v", export, err)
	}
	command.Reason = " "
	for _, decide := range []func(context.Context, application.VoucherBatchCommand) (bool, error){handler.Void, handler.WithdrawPosting} {
		if _, err := decide(t.Context(), command); !errors.Is(err, application.ErrInvalidVoucherCommand) {
			t.Fatalf("没说理由 err = %v", err)
		}
	}
	command.Batch = "SYN-ABSENT"
	if _, err := handler.ConfirmPosting(t.Context(), command); !errors.Is(err, application.ErrVoucherBatchNotFound) {
		t.Fatalf("册上没有 err = %v", err)
	}
	if _, err := handler.Export(t.Context(), command.TenantID, "SYN-ABSENT"); !errors.Is(err, application.ErrVoucherBatchNotFound) {
		t.Fatalf("导出册上没有的 err = %v", err)
	}
}

// Covers: 账套设置登记——科目要在册、在用、是末级、类别合用途，成本科目的费用项目要在目录里；出过凭证之后不换本位币；都过了才碰册。
func TestRegisteringALedgerBookChecksItsAccounts(t *testing.T) {
	tenant := mustAccountValue(t, domain.NewTenantID, "SYN-T1")
	run := func(existing *domain.LedgerBook, vouched bool, change func(*domain.LedgerBookSpec)) (int, error) {
		t.Helper()
		desk, books := voucherDesk(), &ledgerBookDouble{}
		desk.vouched = vouched
		if existing != nil {
			books.book = &ports.LedgerBookRevision{Book: *existing, Revision: 1}
		}
		handler, err := application.NewRegisterLedgerBookHandler(books, desk, desk, cataloguedFeeItems{"SYN-FEE"}, fixedClock{at: ledgerAt})
		if err != nil {
			t.Fatal(err)
		}
		_, err = handler.RegisterLedgerBook(t.Context(), tenant, ledgerBookFor(t, change))
		return len(books.saved), err
	}
	refused := func(name, field string, change func(*domain.LedgerBookSpec)) {
		t.Helper()
		saved, err := run(nil, false, change)
		var refusal *application.LedgerAccountNotAcceptedError
		if !errors.As(err, &refusal) || refusal.Field() != field || saved != 0 {
			t.Errorf("%s：存 %d err %v，want %s 一格不收", name, saved, err, field)
		}
	}
	if saved, err := run(nil, false, func(spec *domain.LedgerBookSpec) {
		spec.FeeItemCosts = []domain.FeeItemCostAccount{{FeeItem: "SYN-FEE", Account: "600101"}}
	}); err != nil || saved != 1 {
		t.Fatalf("成形的账套 存 %d err %v", saved, err)
	}
	refused("停用或有下级的科目", "postings", func(spec *domain.LedgerBookSpec) {
		spec.Postings = []domain.PostingAccount{{Role: domain.PostingBank, Account: "1002"}}
	})
	refused("应收选了损益", "postings", func(spec *domain.LedgerBookSpec) { spec.Postings[0].Account = "600101" })
	refused("成本选了权益", "feeItemCosts", func(spec *domain.LedgerBookSpec) {
		spec.FeeItemCosts = []domain.FeeItemCostAccount{{FeeItem: "SYN-FEE", Account: "4001"}}
	})
	var missing *application.LedgerAccountNotRegisteredError
	if _, err := run(nil, false, func(spec *domain.LedgerBookSpec) { spec.Postings[0].Account = "9999" }); !errors.As(err, &missing) {
		t.Fatalf("科目没登 err = %v", err)
	}
	var uncatalogued *application.FeeItemNotCataloguedError
	if _, err := run(nil, false, func(spec *domain.LedgerBookSpec) {
		spec.FeeItemCosts = []domain.FeeItemCostAccount{{FeeItem: "SYN-ELSE", Account: "600101"}}
	}); !errors.As(err, &uncatalogued) {
		t.Fatalf("费用项目不在目录 err = %v", err)
	}
	existing := ledgerBookFor(t, nil)
	toDollar := func(spec *domain.LedgerBookSpec) { spec.Currency, spec.Rates = "USD", nil }
	var refusal *application.LedgerAccountNotAcceptedError
	if saved, err := run(&existing, true, toDollar); !errors.As(err, &refusal) || refusal.Field() != "bookCurrency" || saved != 0 {
		t.Fatalf("出过凭证换本位币 存 %d err %v", saved, err)
	}
	if saved, err := run(&existing, false, toDollar); err != nil || saved != 1 {
		t.Fatalf("没出过凭证可以换 存 %d err %v", saved, err)
	}
}

// Covers: 账套整份登，照着的已不是最新一版时不收，说清是刚有人设好了还是刚有人改过。
func TestALateLedgerBookIsRefusedInWords(t *testing.T) {
	desk := voucherDesk()
	handler, err := application.NewRegisterLedgerBookHandler(&ledgerBookDouble{effect: ports.CatalogueConflict}, desk, desk, cataloguedFeeItems{"SYN-FEE"}, fixedClock{at: ledgerAt})
	if err != nil {
		t.Fatal(err)
	}
	for revision, want := range []string{"这家公司的账套刚有人设好了；没有动它，关上再打开看看", "这家公司的账套刚有人改过；没有动它，关上再打开，照现在的改"} {
		seen, err := domain.NewSeenRevision(revision)
		if err != nil {
			t.Fatal(err)
		}
		var stale *application.StaleRegistrationError
		if _, err := handler.RegisterLedgerBook(t.Context(), mustAccountValue(t, domain.NewTenantID, "SYN-T1"), ledgerBookFor(t, nil).Seeing(seen)); !errors.As(err, &stale) || stale.Error() != want {
			t.Fatalf("照着第 %d 版 err = %v", revision, err)
		}
	}
}

// Covers: 账套还选着的科目不能停用。
func TestALedgerAccountInABookStaysActive(t *testing.T) {
	register := func(book *ports.LedgerBookRevision) error {
		books := syntheticLedgerBooks()
		handler, err := application.NewRegisterLedgerAccountHandler(books, books, &ledgerBookDouble{book: book}, fixedClock{at: ledgerAt})
		if err != nil {
			t.Fatal(err)
		}
		_, err = handler.RegisterLedgerAccount(t.Context(), mustAccountValue(t, domain.NewTenantID, "SYN-T1"),
			ledgerRegistration(t, "640101", "6401", domain.LedgerAccountProfitLoss, domain.BalanceDebit, false))
		return err
	}
	book := ledgerBookFor(t, func(spec *domain.LedgerBookSpec) {
		spec.Postings = append(spec.Postings, domain.PostingAccount{Role: domain.PostingCompensationExpense, Account: "640101"})
	})
	var refused *application.LedgerAccountNotAcceptedError
	if err := register(&ports.LedgerBookRevision{Book: book, Revision: 1}); !errors.As(err, &refused) || refused.Field() != "inactive" {
		t.Fatalf("账套还选着，err = %v", err)
	}
	if err := register(nil); err != nil {
		t.Fatalf("没有账套选它，err = %v", err)
	}
}
