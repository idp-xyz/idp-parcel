package domain

import (
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

// 账套是一家责任法人在租户财务系统里的那一套账。产品不记账，只照它的设置把结算事实编成记账凭证交过去：用哪种币记账、哪几种业务由
// 本产品出凭证、往来与银行各记哪个科目、外币用哪条汇率、导出文件排成什么版式。各格都是租户取值，产品不替它选。

// ErrInvalidLedgerBook 说明登进账套的某一格不成形。
var ErrInvalidLedgerBook = errors.New("settlement accounting: invalid ledger book")

// LedgerBookFieldError 点名账套登记的哪一格不成形。Error() 就是给登记方看的那一句。
type LedgerBookFieldError struct {
	field string
	why   string
}

func (err *LedgerBookFieldError) Error() string { return err.why }
func (err *LedgerBookFieldError) Field() string { return err.field }
func (err *LedgerBookFieldError) Unwrap() error { return ErrInvalidLedgerBook }

// VoucherKind 是凭证按业务分的种类。租户可以只让本产品出其中几种，其余由财务在自己的系统里做（比如银行收付款照银行流水记）。
type VoucherKind string

const (
	// VoucherReceivable 是应收：客户费用与它的调整，借应收账款、贷收入。
	VoucherReceivable VoucherKind = "RECEIVABLE"
	// VoucherCompensation 是赔付：记进对账单的贷应收账款，另行付款的贷应付客户赔款。
	VoucherCompensation VoucherKind = "COMPENSATION"
	// VoucherPayable 是应付：审核应付与供应商贷项，借成本、贷应付账款。
	VoucherPayable VoucherKind = "PAYABLE"
	// VoucherRecovery 是追偿：责任方认可的金额，借应收追偿款、贷追偿冲减。
	VoucherRecovery VoucherKind = "RECOVERY"
	// VoucherFunds 是收付款：到账、付出按全额记银行，核销过的记应收应付，没核销的记预收预付。
	VoucherFunds VoucherKind = "FUNDS"
)

// VoucherKinds 按凭证在一批里排的先后列全部种类。
func VoucherKinds() []VoucherKind {
	return []VoucherKind{VoucherReceivable, VoucherCompensation, VoucherPayable, VoucherRecovery, VoucherFunds}
}

// PostingRole 是不随费用代码走的那几个科目各派什么用。收入与成本科目在费用代码上选，不在这里。
type PostingRole string

const (
	PostingReceivable PostingRole = "RECEIVABLE"
	PostingPayable    PostingRole = "PAYABLE"
	// PostingAdvanceReceipt 与 PostingAdvancePayment 是还没核销的收付款暂记的科目（预收、预付）。没选就用应收、应付那一格的科目：
	// 不单设预收预付的账套把它们记成应收的贷方余额、应付的借方余额。
	PostingAdvanceReceipt      PostingRole = "ADVANCE_RECEIPT"
	PostingAdvancePayment      PostingRole = "ADVANCE_PAYMENT"
	PostingBank                PostingRole = "BANK"
	PostingCompensationExpense PostingRole = "COMPENSATION_EXPENSE"
	PostingCompensationPayable PostingRole = "COMPENSATION_PAYABLE"
	PostingRecoveryReceivable  PostingRole = "RECOVERY_RECEIVABLE"
	PostingRecoveryIncome      PostingRole = "RECOVERY_INCOME"
)

func PostingRoles() []PostingRole {
	return []PostingRole{
		PostingReceivable, PostingPayable, PostingAdvanceReceipt, PostingAdvancePayment, PostingBank, PostingCompensationExpense, PostingCompensationPayable,
		PostingRecoveryReceivable, PostingRecoveryIncome,
	}
}

// AcceptsLedgerAccount 答这个用途能不能选某类科目，不能时给出给人看的那一句。只拦明显放错边的：往来放到损益里，凭证照样借贷相等，
// 财务系统也照收，错要到对账时才看得出来。
func (role PostingRole) AcceptsLedgerAccount(category LedgerAccountCategory) (bool, string) {
	switch role {
	case PostingReceivable, PostingRecoveryReceivable, PostingBank:
		if category != LedgerAccountAsset && category != LedgerAccountCommon {
			return false, "这一格要选资产类科目"
		}
	case PostingPayable, PostingCompensationPayable:
		if category != LedgerAccountLiability && category != LedgerAccountCommon {
			return false, "这一格要选负债类科目"
		}
	case PostingAdvanceReceipt, PostingAdvancePayment:
		if category != LedgerAccountAsset && category != LedgerAccountLiability && category != LedgerAccountCommon {
			return false, "这一格要选往来科目"
		}
	case PostingCompensationExpense, PostingRecoveryIncome:
		if category != LedgerAccountProfitLoss && category != LedgerAccountCost {
			return false, "这一格要选损益类或成本类科目"
		}
	}
	return true, ""
}

// PostingAccount 是一个用途选的科目。Currency 空即所有币种；FundsSource 只有银行存款能写，点名哪一个资金来源（哪个银行户）。
type PostingAccount struct {
	Role        PostingRole `json:"role"`
	Currency    string      `json:"currency,omitempty"`
	FundsSource string      `json:"fundsSource,omitempty"`
	Account     string      `json:"account"`
}

// VoucherCoverage 是由本产品出的一种凭证，从哪个月起。这个月之前的业务财务已经在自己的系统里记过，不再出。
type VoucherCoverage struct {
	Kind VoucherKind `json:"kind"`
	From string      `json:"from"`
}

// FeeItemCostAccount 是一个费用项目的成本科目，只给没有费用代码的成本用：凭供应商单据人工登记的预期成本只带费用项目。
type FeeItemCostAccount struct {
	FeeItem string `json:"feeItem"`
	Account string `json:"account"`
}

// BookRate 是一种外币折记账本位币用哪条汇率参考序列，取值约定是 1 单位外币折多少本位币。
type BookRate struct {
	Currency string `json:"currency"`
	Series   string `json:"series"`
}

// LedgerBookSpec 是登记一个账套的全部输入。
type LedgerBookSpec struct {
	LegalEntity LegalEntityReference
	// Currency 是记账本位币。账套开了就不换，登记用例在已经出过凭证之后拒改。
	Currency string
	// Timezone 定时刻落在哪一天：应付审核、收付款都只有时刻。
	Timezone string
	Kinds    []VoucherCoverage
	// Word 是凭证字，照财务系统里预定义的那一个写，如「记」「转」。
	Word string
	// ExternalSystem 点名往来单位的外部编码取哪一个系统的。空即导出文件里写产品自己的编码。
	ExternalSystem string
	Postings       []PostingAccount
	FeeItemCosts   []FeeItemCostAccount
	Rates          []BookRate
	// Layouts 是导出文件的几套版式，名称不重复，头一套是默认的。科目编码与往来单位编码是账套的，几套版式共用。
	Layouts []VoucherLayout
}

// LedgerBook 是登记成形的账套。seen 只在登记那一刻有：读回来的不带。
type LedgerBook struct {
	spec LedgerBookSpec
	seen SeenRevision
}

var voucherExternalSystem = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$`)

const (
	maxVoucherWordRunes = 4
	maxLedgerBookRows   = 200
)

// NewLedgerBook 核每一格自身成不成形。科目在不在册、在不在用由登记用例看册判。
func NewLedgerBook(spec LedgerBookSpec) (LedgerBook, error) {
	fail := func(field, why string) (LedgerBook, error) {
		return LedgerBook{}, &LedgerBookFieldError{field: field, why: why}
	}
	if !spec.LegalEntity.valid() {
		return LedgerBook{}, fmt.Errorf("%w: ledger book legal entity", ErrBlankValue)
	}
	spec.Currency = strings.TrimSpace(spec.Currency)
	if !currencyCodePattern.MatchString(spec.Currency) {
		return fail("bookCurrency", "本位币写三位币种代码")
	}
	spec.Timezone = strings.TrimSpace(spec.Timezone)
	if spec.Timezone == "" || spec.Timezone == "Local" {
		return fail("timezone", "写一个时区名，如 Asia/Shanghai")
	}
	if _, err := time.LoadLocation(spec.Timezone); err != nil {
		return fail("timezone", "认不出这个时区名")
	}
	if len(spec.Kinds) == 0 {
		return fail("kinds", "至少选一种由本产品出的凭证")
	}
	var kinds []VoucherCoverage
	for _, known := range VoucherKinds() {
		for _, coverage := range spec.Kinds {
			if coverage.Kind != known {
				continue
			}
			if _, err := NewAccountingPeriod(coverage.From); err != nil {
				return fail("kinds", "写从哪个月起，如 2026-12")
			}
			kinds = append(kinds, coverage)
		}
	}
	for index := 1; index < len(kinds); index++ {
		if kinds[index].Kind == kinds[index-1].Kind {
			return fail("kinds", "同一种凭证写了两行")
		}
	}
	if len(kinds) != len(spec.Kinds) {
		return fail("kinds", "有认不出的凭证种类")
	}
	spec.Kinds = kinds
	spec.Word = strings.TrimSpace(spec.Word)
	if spec.Word == "" || utf8.RuneCountInString(spec.Word) > maxVoucherWordRunes || strings.ContainsAny(spec.Word, ",\t\r\n\"") {
		return fail("voucherWord", "写财务系统里的凭证字，一到四个字")
	}
	spec.ExternalSystem = strings.TrimSpace(spec.ExternalSystem)
	if spec.ExternalSystem != "" && !voucherExternalSystem.MatchString(spec.ExternalSystem) {
		return fail("externalSystem", "照往来单位外部编码上的系统标识写")
	}
	if len(spec.Postings) > maxLedgerBookRows || len(spec.FeeItemCosts) > maxLedgerBookRows || len(spec.Rates) > maxLedgerBookRows {
		return fail("postings", "行数太多")
	}
	postings := make([]PostingAccount, 0, len(spec.Postings))
	seen := map[string]bool{}
	for _, posting := range spec.Postings {
		posting.Currency, posting.FundsSource, posting.Account = strings.TrimSpace(posting.Currency), strings.TrimSpace(posting.FundsSource), strings.TrimSpace(posting.Account)
		if !slices.Contains(PostingRoles(), posting.Role) {
			return fail("postings", fmt.Sprintf("认不出的科目用途 %q", posting.Role))
		}
		if posting.Account == "" {
			return fail("postings", "有一行没选科目")
		}
		if posting.Currency != "" && !currencyCodePattern.MatchString(posting.Currency) {
			return fail("postings", "币种写三位代码，所有币种共用就留空")
		}
		if posting.FundsSource != "" && posting.Role != PostingBank {
			return fail("postings", "只有银行存款能按资金来源分科目")
		}
		key := string(posting.Role) + "\x1f" + posting.Currency + "\x1f" + posting.FundsSource
		if seen[key] {
			return fail("postings", "同一用途、同一币种、同一资金来源写了两行")
		}
		seen[key] = true
		postings = append(postings, posting)
	}
	spec.Postings = postings
	costs := make([]FeeItemCostAccount, 0, len(spec.FeeItemCosts))
	seen = map[string]bool{}
	for _, cost := range spec.FeeItemCosts {
		cost.FeeItem, cost.Account = strings.TrimSpace(cost.FeeItem), strings.TrimSpace(cost.Account)
		if cost.FeeItem == "" || cost.Account == "" || seen[cost.FeeItem] {
			return fail("feeItemCosts", "每行一个费用项目、一个成本科目，费用项目不重复")
		}
		seen[cost.FeeItem] = true
		costs = append(costs, cost)
	}
	spec.FeeItemCosts = costs
	rates := make([]BookRate, 0, len(spec.Rates))
	seen = map[string]bool{}
	for _, rate := range spec.Rates {
		rate.Currency, rate.Series = strings.TrimSpace(rate.Currency), strings.TrimSpace(rate.Series)
		if !currencyCodePattern.MatchString(rate.Currency) || rate.Series == "" || seen[rate.Currency] {
			return fail("rates", "每行一种外币、一条汇率序列，外币不重复")
		}
		if rate.Currency == spec.Currency {
			return fail("rates", "本位币不用折算")
		}
		seen[rate.Currency] = true
		rates = append(rates, rate)
	}
	spec.Rates = rates
	if len(spec.Layouts) == 0 || len(spec.Layouts) > maxLedgerBookLayouts {
		return fail("layouts", "导出版式要有一到十套")
	}
	layouts := make([]VoucherLayout, 0, len(spec.Layouts))
	named := map[string]bool{}
	for _, candidate := range spec.Layouts {
		layout, err := newVoucherLayout(candidate)
		if err != nil {
			return LedgerBook{}, err
		}
		if named[layout.Name] {
			return fail("layouts", "两套导出版式都叫「"+layout.Name+"」，下载时分不出")
		}
		named[layout.Name] = true
		layouts = append(layouts, layout)
	}
	spec.Layouts = layouts
	return LedgerBook{spec: spec}, nil
}

func (book LedgerBook) Spec() LedgerBookSpec              { return book.spec }
func (book LedgerBook) LegalEntity() LegalEntityReference { return book.spec.LegalEntity }
func (book LedgerBook) Currency() string                  { return book.spec.Currency }

// Seeing 带上登记的人照着哪一版。
func (book LedgerBook) Seeing(seen SeenRevision) LedgerBook {
	book.seen = seen
	return book
}
func (book LedgerBook) Seen() SeenRevision { return book.seen }

// Layout 按名称取一套导出版式，不点名取默认的那一套。
func (book LedgerBook) Layout(name string) (VoucherLayout, bool) {
	if name == "" {
		return book.spec.Layouts[0], true
	}
	for _, layout := range book.spec.Layouts {
		if layout.Name == name {
			return layout, true
		}
	}
	return VoucherLayout{}, false
}

// Location 是账套的时区。登记时核过，读回来还认得。
func (book LedgerBook) Location() (*time.Location, error) {
	return time.LoadLocation(book.spec.Timezone)
}

// CoveredFrom 交回一种凭证从哪个月起由本产品出。没选这一种答假。
func (book LedgerBook) CoveredFrom(kind VoucherKind) (AccountingPeriod, bool) {
	for _, coverage := range book.spec.Kinds {
		if coverage.Kind == kind {
			period, err := NewAccountingPeriod(coverage.From)
			return period, err == nil
		}
	}
	return AccountingPeriod{}, false
}

// PostingAccount 取一个用途的科目，越具体的越先：点名了资金来源又点名了币种的、只点名资金来源的、只点名币种的、都没点名的。
// 预收预付没选时用应收应付的。
func (book LedgerBook) PostingAccount(role PostingRole, currency, fundsSource string) (string, bool) {
	account, found := book.postingAccount(role, currency, fundsSource)
	if found {
		return account, true
	}
	switch role {
	case PostingAdvanceReceipt:
		return book.postingAccount(PostingReceivable, currency, "")
	case PostingAdvancePayment:
		return book.postingAccount(PostingPayable, currency, "")
	}
	return "", false
}

func (book LedgerBook) postingAccount(role PostingRole, currency, fundsSource string) (string, bool) {
	best, account := -1, ""
	for _, posting := range book.spec.Postings {
		if posting.Role != role || posting.Currency != "" && posting.Currency != currency || posting.FundsSource != "" && posting.FundsSource != fundsSource {
			continue
		}
		rank := 0
		if posting.FundsSource != "" {
			rank += 2
		}
		if posting.Currency != "" {
			rank++
		}
		if rank > best {
			best, account = rank, posting.Account
		}
	}
	return account, best >= 0
}

// Accounts 是账套上选到的全部科目，每个一次。
func (book LedgerBook) Accounts() []string {
	var accounts []string
	for _, posting := range book.spec.Postings {
		accounts = append(accounts, posting.Account)
	}
	for _, cost := range book.spec.FeeItemCosts {
		accounts = append(accounts, cost.Account)
	}
	slices.Sort(accounts)
	return slices.Compact(accounts)
}

func (book LedgerBook) feeItemCostAccount(feeItem string) (string, bool) {
	for _, cost := range book.spec.FeeItemCosts {
		if cost.FeeItem == feeItem {
			return cost.Account, true
		}
	}
	return "", false
}

// RateSeries 交回一种外币用的汇率序列。
func (book LedgerBook) RateSeries(currency string) (string, bool) {
	for _, rate := range book.spec.Rates {
		if rate.Currency == currency {
			return rate.Series, true
		}
	}
	return "", false
}

// AccountingPeriod 是一个会计期间，公历月。
type AccountingPeriod struct {
	year  int
	month time.Month
}

var accountingPeriodPattern = regexp.MustCompile(`^[0-9]{4}-[0-9]{2}$`)

// NewAccountingPeriod 收「2026-12」这一种写法。
func NewAccountingPeriod(value string) (AccountingPeriod, error) {
	parsed, err := time.Parse("2006-01", value)
	if err != nil || !accountingPeriodPattern.MatchString(value) {
		return AccountingPeriod{}, fmt.Errorf("%w: accounting period %q", ErrInvalidLedgerBook, value)
	}
	return AccountingPeriod{year: parsed.Year(), month: parsed.Month()}, nil
}

func (period AccountingPeriod) String() string {
	return fmt.Sprintf("%04d-%02d", period.year, period.month)
}
func (period AccountingPeriod) Year() int  { return period.year }
func (period AccountingPeriod) Month() int { return int(period.month) }

// FirstDay 与 LastDay 是期间头尾两天，写成 2026-12-01。
func (period AccountingPeriod) FirstDay() string { return period.String() + "-01" }

func (period AccountingPeriod) LastDay() string {
	return time.Date(period.year, period.month+1, 0, 0, 0, 0, 0, time.UTC).Format(time.DateOnly)
}

// StartsAt 是期间在账套时区里开始的那一刻，圈来源从它算起。
func (period AccountingPeriod) StartsAt(location *time.Location) time.Time {
	return time.Date(period.year, period.month, 1, 0, 0, 0, 0, location)
}

// RateMoment 是取期初汇率的那一刻：当月一日 UTC 正午。汇率按日期登的，期次从 UTC 零点起；按当地零点或公布时刻登的，
// 起点散在那前后半天。取正午，哪一种登法都落在一日那一期里，不会错取上个月的。
func (period AccountingPeriod) RateMoment() time.Time {
	return time.Date(period.year, period.month, 1, 12, 0, 0, 0, time.UTC)
}
