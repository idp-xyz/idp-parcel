package domain_test

import (
	"errors"
	"fmt"
	"strings"
	"testing"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

func voucherLayoutForTest() domain.VoucherLayout {
	return domain.VoucherLayout{
		Name: "SYN 版式", File: domain.LayoutWorkbook, DateFormat: "YYYY-MM-DD",
		Columns: []domain.LayoutColumn{
			{Header: "日期", Field: domain.FieldVoucherDate}, {Header: "凭证号", Field: domain.FieldVoucherNumber},
			{Header: "摘要", Field: domain.FieldSummary}, {Header: "科目", Field: domain.FieldAccountCode},
			{Header: "借方", Field: domain.FieldDebit}, {Header: "贷方", Field: domain.FieldCredit},
		},
	}
}

func ledgerBookSpecForTest(t *testing.T) domain.LedgerBookSpec {
	t.Helper()
	entity, err := domain.NewLegalEntityReference("SYN-LE-01")
	if err != nil {
		t.Fatal(err)
	}
	return domain.LedgerBookSpec{
		LegalEntity: entity, Currency: "CNY", Timezone: "Asia/Shanghai", Word: "记",
		Kinds: []domain.VoucherCoverage{
			{Kind: domain.VoucherFunds, From: "2026-12"}, {Kind: domain.VoucherReceivable, From: "2026-12"},
			{Kind: domain.VoucherPayable, From: "2026-12"}, {Kind: domain.VoucherCompensation, From: "2026-12"},
			{Kind: domain.VoucherRecovery, From: "2026-12"},
		},
		Postings: []domain.PostingAccount{
			{Role: domain.PostingReceivable, Account: "1122"}, {Role: domain.PostingPayable, Account: "2202"},
			{Role: domain.PostingAdvanceReceipt, Account: "2203"},
			{Role: domain.PostingBank, Account: "100201"}, {Role: domain.PostingBank, FundsSource: "SYN-BANK-02", Account: "100202"},
			{Role: domain.PostingCompensationExpense, Account: "640109"}, {Role: domain.PostingCompensationPayable, Account: "224102"},
			{Role: domain.PostingRecoveryReceivable, Account: "122103"}, {Role: domain.PostingRecoveryIncome, Account: "640109"},
		},
		FeeItemCosts: []domain.FeeItemCostAccount{{FeeItem: "SYN-FEE-FREIGHT", Account: "640101"}},
		Rates:        []domain.BookRate{{Currency: "USD", Series: "SYN-FX-USD-CNY"}},
		Layouts:      []domain.VoucherLayout{voucherLayoutForTest()},
	}
}

func ledgerBookForTest(t *testing.T, change func(*domain.LedgerBookSpec)) domain.LedgerBook {
	t.Helper()
	spec := ledgerBookSpecForTest(t)
	if change != nil {
		change(&spec)
	}
	book, err := domain.NewLedgerBook(spec)
	if err != nil {
		t.Fatalf("账套应当成形：%v", err)
	}
	return book
}

func voucherInputsForTest() domain.VoucherInputs {
	account := func(name string, category domain.LedgerAccountCategory) domain.VoucherAccount {
		return domain.VoucherAccount{Name: name, Category: category, Usable: true}
	}
	return domain.VoucherInputs{
		Accounts: map[string]domain.VoucherAccount{
			"1122": account("应收账款", domain.LedgerAccountAsset), "2202": account("应付账款", domain.LedgerAccountLiability),
			"2203": account("预收账款", domain.LedgerAccountLiability), "100201": account("招行", domain.LedgerAccountAsset),
			"100202": account("中行", domain.LedgerAccountAsset), "640109": account("赔付", domain.LedgerAccountProfitLoss),
			"224102": account("应付赔款", domain.LedgerAccountLiability), "122103": account("应收追偿", domain.LedgerAccountAsset),
			"640101": account("运费成本", domain.LedgerAccountProfitLoss), "600101": account("运费收入", domain.LedgerAccountProfitLoss),
			"600102": account("燃油收入", domain.LedgerAccountProfitLoss), "224105": account("代收关税", domain.LedgerAccountLiability),
		},
		CodeAccounts: map[domain.LedgerSide]map[string]string{
			domain.LedgerSideIncome: {"FREIGHT": "600101", "FUEL": "600102", "DUTY": "224105"},
			domain.LedgerSideCost:   {"FREIGHT": "640101"},
		},
		Compositions: map[string][]domain.ChargeAmount{
			"EV-1": {{Code: "FREIGHT", Amount: "90"}, {Code: "FUEL", Amount: "10"}},
			"EV-2": {{Code: "FREIGHT", Amount: "80"}, {Code: "FUEL", Amount: "15"}},
			"EV-3": {{Code: "FREIGHT", Amount: "1"}, {Code: "FUEL", Amount: "1"}, {Code: "DUTY", Amount: "1"}},
			"EV-4": {{Code: "FREIGHT", Amount: "50"}, {Code: "UNMAPPED", Amount: "5"}},
			"EV-5": {{Code: "FREIGHT", Amount: "100"}, {Code: "FUEL", Amount: "-20"}},
		},
		Rates:   map[string]domain.VoucherRate{"USD": {Value: "7.1234", Series: "SYN-FX-USD-CNY", SeriesVersion: "v3"}},
		Parties: map[string]domain.VoucherParty{"SYN-CUST": {Name: "SYN 客户", CustomerCode: "K001"}, "SYN-SUP": {Name: "SYN 供应商"}},
		Scale: func(currency string) (int, bool) {
			scale, known := map[string]int{"CNY": 2, "USD": 2, "JPY": 0}[currency]
			return scale, known
		},
	}
}

func composeForTest(t *testing.T, book domain.LedgerBook, sources ...domain.VoucherSource) domain.VoucherComposition {
	t.Helper()
	period, err := domain.NewAccountingPeriod("2026-12")
	if err != nil {
		t.Fatal(err)
	}
	composition, err := domain.ComposeVouchers(book, period, "2026-12-31", voucherInputsForTest(), sources, 1, 1000)
	if err != nil {
		t.Fatalf("合成不该出错：%v", err)
	}
	for _, voucher := range composition.Vouchers {
		var original, booked int64
		for _, entry := range voucher.Entries {
			sign := int64(-1)
			if entry.Debit {
				sign = 1
			}
			original, booked = original+sign*entry.OriginalMinor, booked+sign*entry.BookMinor
		}
		if original != 0 || booked != 0 {
			t.Fatalf("凭证 %d 借贷不平：原币差 %d，本位币差 %d：%+v", voucher.Number, original, booked, voucher.Entries)
		}
	}
	return composition
}

// written 把一张凭证写成「借 科目 往来 金额」的几行，好比对。
func written(voucher domain.Voucher) string {
	var lines []string
	for _, entry := range voucher.Entries {
		side := "贷"
		if entry.Debit {
			side = "借"
		}
		lines = append(lines, strings.TrimSpace(fmt.Sprintf("%s %s %d %s", side, entry.Account, entry.BookMinor, entry.Party)))
	}
	return strings.Join(lines, "; ")
}

func expectVouchers(t *testing.T, composition domain.VoucherComposition, want ...string) {
	t.Helper()
	if len(composition.Gaps) != 0 {
		t.Fatalf("不该有缺口：%+v", composition.Gaps)
	}
	var got []string
	for _, voucher := range composition.Vouchers {
		got = append(got, written(voucher))
	}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Fatalf("凭证是\n%s\n要的是\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
}

func TestChargesOfOneCustomerMakeOneVoucherSplitByChargeCode(t *testing.T) {
	composition := composeForTest(t, ledgerBookForTest(t, nil),
		domain.ChargeVoucherSource("C1", "2026-12-09", "SYN-CUST", "CNY", 10000, "EV-1"),
		domain.ChargeVoucherSource("C2", "2026-12-10", "SYN-CUST", "CNY", 100, "EV-3"))
	expectVouchers(t, composition, "借 1122 10100 SYN-CUST; 贷 224105 34 SYN-CUST; 贷 600101 9033; 贷 600102 1033")
	voucher := composition.Vouchers[0]
	if voucher.Date != "2026-12-31" || voucher.Sources != 2 || voucher.Summary != "2026年12月客户费用 SYN 客户" || voucher.Rate != "1" {
		t.Fatalf("凭证头不对：%+v", voucher)
	}
}

// 制单序时控制要号随日期递增：月初的收款排在月末汇总的应收前面。
func TestVoucherNumbersFollowTheirDates(t *testing.T) {
	movement := receiptForTest(t, domain.FundsReceiptConfirmed, domain.PartyCustomer, "SYN-BANK-01")
	composition := composeForTest(t, ledgerBookForTest(t, nil),
		domain.ChargeVoucherSource("C1", "2026-12-02", "SYN-CUST", "CNY", 10000, "EV-1"),
		domain.FundsVoucherSource(movement, "F1/v1", "2026-12-08", "SYN-CUST", domain.PartyCustomer, "CNY", 200000))
	vouchers := composition.Vouchers
	if len(vouchers) != 2 || vouchers[0].Date != "2026-12-08" || vouchers[0].Number != 1 || vouchers[1].Date != "2026-12-31" || vouchers[1].Number != 2 {
		t.Fatalf("号没有随日期排：%+v", vouchers)
	}
}

// 只出点名的几张：照原来的次序从头一张的号起连着编，各自的来源跟着走，没点的都留下；抵成零的来源只在全点了时一起走。
func TestPickedVouchersAreRenumberedAndLeaveTheRest(t *testing.T) {
	movement := receiptForTest(t, domain.FundsReceiptConfirmed, domain.PartyCustomer, "SYN-BANK-01")
	composition := composeForTest(t, ledgerBookForTest(t, nil),
		domain.ChargeVoucherSource("C1", "2026-12-02", "SYN-CUST", "CNY", 10000, "EV-1"),
		domain.ChargeVoucherSource("C2", "2026-12-03", "SYN-CUST", "CNY", 100, "EV-3"),
		domain.ChargeVoucherSource("C3", "2026-12-04", "SYN-CUST", "USD", 100, "EV-1"),
		domain.AdjustmentVoucherSource("A3", "2026-12-04", "SYN-CUST", "USD", -100, "EV-1", ""),
		domain.FundsVoucherSource(movement, "F1/v1", "2026-12-08", "SYN-CUST", domain.PartyCustomer, "CNY", 200000))
	if len(composition.Vouchers) != 2 || len(composition.Sources) != 5 {
		t.Fatalf("编出 %d 张、%d 条来源", len(composition.Vouchers), len(composition.Sources))
	}
	keys := func(composition domain.VoucherComposition) string {
		var said []string
		for _, source := range composition.Sources {
			said = append(said, fmt.Sprintf("%s@%d", source.Source.Key(), source.Voucher))
		}
		return strings.Join(said, " ")
	}
	picked, err := composition.Select([]int{2})
	if err != nil || len(picked.Vouchers) != 1 || picked.Vouchers[0].Number != 1 || picked.Vouchers[0].Kind != domain.VoucherReceivable || keys(picked) != "CHARGE/C1@1 CHARGE/C2@1" {
		t.Fatalf("只出应收 = %+v，来源 %s，err %v", picked.Vouchers, keys(picked), err)
	}
	if composition.Vouchers[1].Number != 2 {
		t.Fatalf("挑过之后原来的合成被改了：%+v", composition.Vouchers)
	}
	all, err := composition.Select([]int{2, 1})
	if err != nil || len(all.Vouchers) != 2 || all.Vouchers[0].Kind != domain.VoucherFunds || keys(all) != keys(composition) {
		t.Fatalf("全点了 = %+v，来源 %s，err %v", all.Vouchers, keys(all), err)
	}
	for _, numbers := range [][]int{nil, {3}, {1, 1}, {0}} {
		if _, err := composition.Select(numbers); !errors.Is(err, domain.ErrVoucherNotComposed) {
			t.Errorf("点 %v err = %v", numbers, err)
		}
	}
}

// 计价纠错按两份评价逐代码之差记：运费跌了 10、燃油涨了 5，不能摊成两边都跌。
func TestPricingCorrectionPostsTheDifferencePerChargeCode(t *testing.T) {
	composition := composeForTest(t, ledgerBookForTest(t, nil),
		domain.AdjustmentVoucherSource("A1", "2026-12-10", "SYN-CUST", "CNY", -500, "EV-2", "EV-1"))
	expectVouchers(t, composition, "借 1122 -500 SYN-CUST; 贷 600101 -1000; 贷 600102 500")
}

func TestConcessionFollowsTheOriginalComposition(t *testing.T) {
	composition := composeForTest(t, ledgerBookForTest(t, nil),
		domain.AdjustmentVoucherSource("A1", "2026-12-10", "SYN-CUST", "CNY", -1000, "EV-1", ""))
	expectVouchers(t, composition, "借 1122 -1000 SYN-CUST; 贷 600101 -900; 贷 600102 -100")
}

func TestDeductionLineLowersItsOwnAccount(t *testing.T) {
	composition := composeForTest(t, ledgerBookForTest(t, nil),
		domain.ChargeVoucherSource("C1", "2026-12-09", "SYN-CUST", "CNY", 8000, "EV-5"))
	expectVouchers(t, composition, "借 1122 8000 SYN-CUST; 贷 600101 10000; 贷 600102 -2000")
}

func TestSupersededCompensationIsReversed(t *testing.T) {
	composition := composeForTest(t, ledgerBookForTest(t, nil),
		domain.CompensationVoucherSource("K1", "2026-12-05", "SYN-CUST", "CNY", 3000, false, false),
		domain.CompensationVoucherSource("K1", "2026-12-06", "SYN-CUST", "CNY", 3000, false, true),
		domain.CompensationVoucherSource("K2", "2026-12-06", "SYN-CUST", "CNY", 2000, true, false))
	expectVouchers(t, composition, "借 640109 2000; 贷 224102 2000 SYN-CUST")
}

func receiptForTest(t *testing.T, kind domain.FundsFactKind, side domain.VoucherPartySide, source string) domain.FundsMovement {
	t.Helper()
	movement, ok := domain.NewFundsMovement("F1", source, kind, side)
	if !ok {
		t.Fatal("这种资金事实应当有方向")
	}
	return movement
}

func allocationsForTest(kind domain.SettlementTargetKind, direction domain.AllocationDirection, minor int64) domain.SettlementAllocation {
	return domain.SettlementAllocation{TargetKind: kind, Direction: direction, AmountMinor: minor}
}

// 客户预付 2000 元、只核销了 182 元：银行按全额记，没核销的留在预收。核错又撤销、再核一次的，三条相抵只剩一次。
func TestPrepaymentBooksTheWholeReceipt(t *testing.T) {
	movement := receiptForTest(t, domain.FundsReceiptConfirmed, domain.PartyCustomer, "SYN-BANK-01")
	applied := []domain.SettlementAllocation{allocationsForTest(domain.TargetStatement, domain.AllocationDebit, 18200)}
	composition := composeForTest(t, ledgerBookForTest(t, nil),
		domain.FundsVoucherSource(movement, "F1/v1", "2026-12-08", "SYN-CUST", domain.PartyCustomer, "CNY", 200000),
		domain.ApplicationVoucherSource(movement, "P1", "2026-12-09", "SYN-CUST", domain.PartyCustomer, "CNY", applied, false),
		domain.ApplicationVoucherSource(movement, "P1", "2026-12-09", "SYN-CUST", domain.PartyCustomer, "CNY", applied, true),
		domain.ApplicationVoucherSource(movement, "P2", "2026-12-09", "SYN-CUST", domain.PartyCustomer, "CNY", applied, false))
	expectVouchers(t, composition, "借 100201 200000; 贷 1122 18200 SYN-CUST; 贷 2203 181800 SYN-CUST")
	if voucher := composition.Vouchers[0]; voucher.Date != "2026-12-08" || voucher.Summary != "收款 SYN 客户 F1" || voucher.Sources != 4 {
		t.Fatalf("收款凭证头不对：%+v", voucher)
	}
}

// 到账上个月已经出过凭证，这个月只有核销：凭证两边都要有，不能是贷方一正一负、借方空着。
func TestLaterApplicationHasBothSides(t *testing.T) {
	movement := receiptForTest(t, domain.FundsReceiptConfirmed, domain.PartyCustomer, "SYN-BANK-01")
	composition := composeForTest(t, ledgerBookForTest(t, nil),
		domain.ApplicationVoucherSource(movement, "P1", "2026-12-09", "SYN-CUST", domain.PartyCustomer, "CNY",
			[]domain.SettlementAllocation{allocationsForTest(domain.TargetStatement, domain.AllocationDebit, 500)}, false))
	expectVouchers(t, composition, "借 2203 500 SYN-CUST; 贷 1122 500 SYN-CUST")
}

func TestPaymentWithholdsAnAcknowledgedRecovery(t *testing.T) {
	movement := receiptForTest(t, domain.FundsPaymentConfirmed, domain.PartySupplier, "SYN-BANK-02")
	composition := composeForTest(t, ledgerBookForTest(t, nil),
		domain.FundsVoucherSource(movement, "F1/v1", "2026-12-08", "SYN-SUP", domain.PartySupplier, "CNY", 850),
		domain.ApplicationVoucherSource(movement, "P1", "2026-12-08", "SYN-SUP", domain.PartySupplier, "CNY", []domain.SettlementAllocation{
			allocationsForTest(domain.TargetPayable, domain.AllocationDebit, 1000),
			allocationsForTest(domain.TargetCreditNote, domain.AllocationCredit, 50),
			allocationsForTest(domain.TargetRecoveryAcknowledgement, domain.AllocationCredit, 100),
		}, false))
	expectVouchers(t, composition, "借 2202 950 SYN-SUP; 贷 100202 850; 贷 122103 100 SYN-SUP")
}

// 没单设预付的账套，没核销的付款落在应付上，核销前后是同一个科目，凭证照样只有一正一贷。
func TestAdvanceFallsBackToThePayableAccount(t *testing.T) {
	movement := receiptForTest(t, domain.FundsPaymentConfirmed, domain.PartySupplier, "SYN-BANK-01")
	composition := composeForTest(t, ledgerBookForTest(t, nil),
		domain.FundsVoucherSource(movement, "F1/v1", "2026-12-08", "SYN-SUP", domain.PartySupplier, "CNY", 1000),
		domain.ApplicationVoucherSource(movement, "P1", "2026-12-08", "SYN-SUP", domain.PartySupplier, "CNY",
			[]domain.SettlementAllocation{allocationsForTest(domain.TargetPayable, domain.AllocationDebit, 400)}, false))
	expectVouchers(t, composition, "借 2202 1000 SYN-SUP; 贷 100201 1000")
}

func TestRefundToCustomerIsANegativeReceipt(t *testing.T) {
	movement := receiptForTest(t, domain.FundsReturned, domain.PartyCustomer, "SYN-BANK-01")
	composition := composeForTest(t, ledgerBookForTest(t, nil),
		domain.FundsVoucherSource(movement, "F1/v1", "2026-12-08", "SYN-CUST", domain.PartyCustomer, "CNY", 700))
	expectVouchers(t, composition, "借 100201 -700; 贷 2203 -700 SYN-CUST")
	if summary := composition.Vouchers[0].Summary; !strings.HasPrefix(summary, "付款") {
		t.Fatalf("退给客户的钱是付出去的，摘要写成了 %q", summary)
	}
	if _, moved := domain.NewFundsMovement("F1", "S", domain.FundsPaymentFailed, domain.PartyCustomer); moved {
		t.Fatal("付款失败没有钱动过，不该有凭证")
	}
}

func TestForeignCurrencyBalancesInBookCurrency(t *testing.T) {
	inputs := []domain.VoucherSource{
		domain.PayableVoucherSource("P1", "INV-1", "2026-12-09", "SYN-SUP", "USD", 773, "", "SYN-FEE-FREIGHT"),
		domain.PayableVoucherSource("P2", "", "2026-12-09", "SYN-SUP", "USD", 720, "EV-6", ""),
	}
	composition := composeForTest(t, ledgerBookForTest(t, nil), inputs[0])
	expectVouchers(t, composition, "借 640101 5506; 贷 2202 5506 SYN-SUP")
	if voucher := composition.Vouchers[0]; voucher.Rate != "7.1234" || voucher.SeriesVersion != "v3" || voucher.Entries[0].OriginalMinor != 773 {
		t.Fatalf("外币凭证要带汇率与原币：%+v", voucher)
	}
	charge := domain.ChargeVoucherSource("C1", "2026-12-09", "SYN-CUST", "USD", 100, "EV-3")
	expectVouchers(t, composeForTest(t, ledgerBookForTest(t, nil), charge),
		"借 1122 712 SYN-CUST; 贷 224105 242 SYN-CUST; 贷 600101 235; 贷 600102 235")
}

func TestGapsAreListedTogetherAndBlockOnlyTheirSources(t *testing.T) {
	book := ledgerBookForTest(t, func(spec *domain.LedgerBookSpec) {
		spec.Postings = spec.Postings[:1]
		spec.ExternalSystem = "SYN-ERP"
	})
	composition := composeForTest(t, book,
		domain.ChargeVoucherSource("C1", "2026-12-09", "SYN-CUST", "CNY", 5500, "EV-4"),
		domain.ChargeVoucherSource("C2", "", "SYN-CUST", "CNY", 10000, "EV-1"),
		domain.ChargeVoucherSource("C3", "2026-12-09", "SYN-CUST", "SGD", 10000, "EV-MISSING"),
		domain.ChargeVoucherSource("C4", "2026-12-09", "SYN-CUST", "CNY", 10000, "EV-1"),
		domain.PayableVoucherSource("P1", "", "2026-12-09", "SYN-SUP", "CNY", 100, "", "SYN-FEE-OTHER"),
		domain.VoucherSource{Kind: domain.SourceFunds, Reference: "F9/v1", Blocked: domain.GapFundsUnmapped})
	if len(composition.Vouchers) != 1 || len(composition.Sources) != 1 || composition.Blocked != 5 {
		t.Fatalf("只有 C4 该出凭证：%+v", composition)
	}
	causes := map[string]int{}
	for _, gap := range composition.Gaps {
		causes[string(gap.Cause)+":"+gap.Subject] = gap.Sources
	}
	for _, want := range []string{
		"CHARGE_CODE_WITHOUT_ACCOUNT:INCOME/UNMAPPED", "NO_ATTRIBUTION_DATE:", "RATE_SERIES_MISSING:SGD", "COMPOSITION_UNAVAILABLE:",
		"POSTING_WITHOUT_ACCOUNT:PAYABLE", "FEE_ITEM_WITHOUT_ACCOUNT:SYN-FEE-OTHER", "PARTY_CODE_MISSING:SYN-SUP", "FUNDS_UNMAPPED:",
	} {
		if causes[want] != 1 {
			t.Fatalf("缺口里该有一条 %s：%v", want, causes)
		}
	}
	if composition.Vouchers[0].PartyCode != "K001" {
		t.Fatalf("点名了外部系统就用那边的编码：%+v", composition.Vouchers[0])
	}
}

func TestBatchLimitDefersTheRest(t *testing.T) {
	period, _ := domain.NewAccountingPeriod("2026-12")
	sources := []domain.VoucherSource{
		domain.ChargeVoucherSource("C1", "2026-12-09", "SYN-CUST", "CNY", 100, "EV-1"),
		domain.ChargeVoucherSource("C2", "2026-12-09", "SYN-CUST", "CNY", 100, "EV-1"),
		domain.ChargeVoucherSource("C3", "2026-12-09", "SYN-CUST", "CNY", 100, "EV-1"),
	}
	first, err := domain.ComposeVouchers(ledgerBookForTest(t, nil), period, "2026-12-31", voucherInputsForTest(), sources, 7, 2)
	if err != nil || first.Deferred != 1 || len(first.Sources) != 2 || first.Vouchers[0].Number != 7 {
		t.Fatalf("第一批该收两条、留一条，号从 7 起：%+v %v", first, err)
	}
	second, err := domain.ComposeVouchers(ledgerBookForTest(t, nil), period, "2026-12-31", voucherInputsForTest(), sources[:2], 7, 2)
	if err != nil {
		t.Fatal(err)
	}
	left, _ := first.Digest()
	right, _ := second.Digest()
	if left == "" || left != right {
		t.Fatal("同样的内容摘要该相同")
	}
	third, _ := domain.ComposeVouchers(ledgerBookForTest(t, nil), period, "2026-12-31", voucherInputsForTest(), sources[1:], 7, 2)
	if other, _ := third.Digest(); other == left {
		t.Fatal("换了来源摘要该不同")
	}
}

func TestLedgerBookRefusesWhatCannotBePosted(t *testing.T) {
	for name, change := range map[string]func(*domain.LedgerBookSpec){
		"没选凭证种类":   func(spec *domain.LedgerBookSpec) { spec.Kinds = nil },
		"种类重复":     func(spec *domain.LedgerBookSpec) { spec.Kinds = append(spec.Kinds, spec.Kinds[0]) },
		"种类认不出":    func(spec *domain.LedgerBookSpec) { spec.Kinds[0].Kind = "X" },
		"没写从哪个月起":  func(spec *domain.LedgerBookSpec) { spec.Kinds[0].From = "" },
		"月份不成形":    func(spec *domain.LedgerBookSpec) { spec.Kinds[0].From = "2026-13" },
		"时区认不出":    func(spec *domain.LedgerBookSpec) { spec.Timezone = "Mars/Base" },
		"凭证字空着":    func(spec *domain.LedgerBookSpec) { spec.Word = " " },
		"同一用途两行":   func(spec *domain.LedgerBookSpec) { spec.Postings = append(spec.Postings, spec.Postings[0]) },
		"应收按资金来源分": func(spec *domain.LedgerBookSpec) { spec.Postings[0].FundsSource = "SYN-BANK-01" },
		"本位币写了汇率":  func(spec *domain.LedgerBookSpec) { spec.Rates[0].Currency = "CNY" },
		"版式缺凭证号": func(spec *domain.LedgerBookSpec) {
			spec.Layouts[0].Columns = append(spec.Layouts[0].Columns[:1:1], spec.Layouts[0].Columns[2:]...)
		},
		"文本版式没选编码":   func(spec *domain.LedgerBookSpec) { spec.Layouts[0].File = domain.LayoutCSV },
		"版式没写表头":     func(spec *domain.LedgerBookSpec) { spec.Layouts[0].Columns[0].Header = "" },
		"版式的日期写法认不出": func(spec *domain.LedgerBookSpec) { spec.Layouts[0].DateFormat = "DD.MM.YYYY" },
		"一套版式都没有":    func(spec *domain.LedgerBookSpec) { spec.Layouts = nil },
		"两套版式同名":     func(spec *domain.LedgerBookSpec) { spec.Layouts = append(spec.Layouts, voucherLayoutForTest()) },
	} {
		spec := ledgerBookSpecForTest(t)
		change(&spec)
		if _, err := domain.NewLedgerBook(spec); !errors.Is(err, domain.ErrInvalidLedgerBook) {
			t.Errorf("%s 该被拒，得到 %v", name, err)
		}
	}
	if account, _ := ledgerBookForTest(t, nil).PostingAccount(domain.PostingBank, "CNY", "SYN-BANK-02"); account != "100202" {
		t.Fatalf("点名资金来源的那一行先用，得到 %s", account)
	}
	if ok, _ := domain.PostingReceivable.AcceptsLedgerAccount(domain.LedgerAccountProfitLoss); ok {
		t.Fatal("应收不能选损益科目")
	}
}

// 一个账套可以登几套版式：下载时点名取哪一套，不点名取头一套；点了没有的不拿别的顶。
func TestLedgerBookKeepsSeveralLayouts(t *testing.T) {
	book := ledgerBookForTest(t, func(spec *domain.LedgerBookSpec) {
		second := voucherLayoutForTest()
		second.Name = "SYN 第二套"
		spec.Layouts = append(spec.Layouts, second)
	})
	for asked, want := range map[string]string{"": "SYN 版式", "SYN 版式": "SYN 版式", "SYN 第二套": "SYN 第二套"} {
		if layout, known := book.Layout(asked); !known || layout.Name != want {
			t.Errorf("取「%s」得到 %q %v", asked, layout.Name, known)
		}
	}
	if _, known := book.Layout("SYN 没登过"); known {
		t.Error("没登过的版式也取到了")
	}
}

// Covers: 一份评价分成两笔费用，各自只记自己费用代码的收入科目；计价纠错同样只看自己的代码；新评价里不再收这个项目的，按上一份的
// 构成冲回；点的代码两份评价里都没有时退回看全部。
func TestChargesSplitFromOneEvaluationPostOnlyTheirOwnCodes(t *testing.T) {
	split := composeForTest(t, ledgerBookForTest(t, nil),
		domain.ChargeVoucherSource("C1", "2026-12-09", "SYN-CUST", "CNY", 9000, "EV-1", "FREIGHT"),
		domain.ChargeVoucherSource("C1-2", "2026-12-09", "SYN-CUST", "CNY", 1000, "EV-1", "FUEL", "DUTY"))
	expectVouchers(t, split, "借 1122 10000 SYN-CUST; 贷 600101 9000; 贷 600102 1000")
	corrected := composeForTest(t, ledgerBookForTest(t, nil),
		domain.AdjustmentVoucherSource("A1", "2026-12-10", "SYN-CUST", "CNY", 500, "EV-2", "EV-1", "FUEL"))
	expectVouchers(t, corrected, "借 1122 500 SYN-CUST; 贷 600102 500")
	dropped := composeForTest(t, ledgerBookForTest(t, nil),
		domain.AdjustmentVoucherSource("A2", "2026-12-10", "SYN-CUST", "CNY", -70, "EV-1", "EV-3", "DUTY"))
	expectVouchers(t, dropped, "借 1122 -70 SYN-CUST; 贷 224105 -70 SYN-CUST")
	zeroed := voucherInputsForTest()
	zeroed.Compositions["EV-ZERO"] = []domain.ChargeAmount{{Code: "FREIGHT", Amount: "95"}, {Code: "FUEL", Amount: "0"}}
	period, err := domain.NewAccountingPeriod("2026-12")
	if err != nil {
		t.Fatal(err)
	}
	// 差额与两份评价之差对不上（换过币种），新评价里这个代码又是零：按上一份的构成冲。
	waived, err := domain.ComposeVouchers(ledgerBookForTest(t, nil), period, "2026-12-31", zeroed, []domain.VoucherSource{
		domain.AdjustmentVoucherSource("A3", "2026-12-10", "SYN-CUST", "CNY", -720, "EV-ZERO", "EV-1", "FUEL")}, 1, 1000)
	if err != nil {
		t.Fatal(err)
	}
	expectVouchers(t, waived, "借 1122 -720 SYN-CUST; 贷 600102 -720")
	unrelated := composeForTest(t, ledgerBookForTest(t, nil),
		domain.ChargeVoucherSource("C2", "2026-12-09", "SYN-CUST", "CNY", 10000, "EV-1", "STORAGE"))
	expectVouchers(t, unrelated, "借 1122 10000 SYN-CUST; 贷 600101 9000; 贷 600102 1000")
}
