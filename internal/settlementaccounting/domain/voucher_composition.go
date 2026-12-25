package domain

import (
	"cmp"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"slices"
	"strings"
)

// VoucherGapCause 是一条来源出不了凭证的原因。每一种都有各自的补法，页面按它指到该去的地方。
type VoucherGapCause string

const (
	GapChargeCodeAccount  VoucherGapCause = "CHARGE_CODE_WITHOUT_ACCOUNT"
	GapFeeItemAccount     VoucherGapCause = "FEE_ITEM_WITHOUT_ACCOUNT"
	GapPostingAccount     VoucherGapCause = "POSTING_WITHOUT_ACCOUNT"
	GapAccountUnusable    VoucherGapCause = "ACCOUNT_NOT_USABLE"
	GapCompositionMissing VoucherGapCause = "COMPOSITION_UNAVAILABLE"
	GapNoAttributionDate  VoucherGapCause = "NO_ATTRIBUTION_DATE"
	GapRateSeries         VoucherGapCause = "RATE_SERIES_MISSING"
	GapRateUnavailable    VoucherGapCause = "RATE_UNAVAILABLE"
	GapPartyUnknown       VoucherGapCause = "PARTY_UNKNOWN"
	GapPartyCode          VoucherGapCause = "PARTY_CODE_MISSING"
	// GapFundsUnmapped 是一笔已采用的资金还没指到对账单、账户或应付：不知道是谁的、哪家公司的。
	GapFundsUnmapped VoucherGapCause = "FUNDS_UNMAPPED"
	// GapFundsSplit 是一笔资金指到了不止一个往来单位：没核销的那部分该记谁的名下，系统说不出。
	GapFundsSplit VoucherGapCause = "FUNDS_SPLIT_ACROSS_PARTIES"
	// GapFundsPrincipal 是代收货款：受托资金，本产品还不出它的凭证。
	GapFundsPrincipal VoucherGapCause = "FUNDS_COLLECTED_PRINCIPAL"
)

// VoucherAccount 是合成时要知道的科目几格。Usable 为假是停用了、或已经不是末级。
type VoucherAccount struct {
	Name     string
	Category LedgerAccountCategory
	Usable   bool
}

// ChargeAmount 是一份评价里一个费用代码的金额，十进制文本，减收为负，币种与评价合计相同。
type ChargeAmount struct {
	Code   string
	Amount string
}

// VoucherRate 是一种外币在期初那一刻的记账汇率：1 单位外币折多少本位币。Value 空即那一刻没有在用取值。
type VoucherRate struct {
	Value         string
	Series        string
	SeriesVersion string
}

// VoucherParty 是往来单位的名称与它在财务系统里的编码。
type VoucherParty struct {
	Name         string
	CustomerCode string
	SupplierCode string
}

// VoucherInputs 是合成要用到的参照数据。
type VoucherInputs struct {
	Accounts     map[string]VoucherAccount
	CodeAccounts map[LedgerSide]map[string]string
	Compositions map[string][]ChargeAmount
	Rates        map[string]VoucherRate
	Parties      map[string]VoucherParty
	Scale        func(currency string) (int, bool)
}

// VoucherEntry 是凭证上的一行分录。金额可以为负，即红字。Party 只在往来科目上有。
type VoucherEntry struct {
	Debit         bool             `json:"debit"`
	Account       string           `json:"account"`
	AccountName   string           `json:"accountName"`
	Party         string           `json:"party,omitempty"`
	PartySide     VoucherPartySide `json:"partySide,omitempty"`
	OriginalMinor int64            `json:"originalMinor"`
	BookMinor     int64            `json:"bookMinor"`
}

// Voucher 是一张凭证。Rate 是记账汇率，本位币的写 1。
type Voucher struct {
	Number        int              `json:"number"`
	Kind          VoucherKind      `json:"kind"`
	Date          string           `json:"date"`
	Summary       string           `json:"summary"`
	Party         string           `json:"party"`
	PartyName     string           `json:"partyName"`
	PartyCode     string           `json:"partyCode"`
	PartySide     VoucherPartySide `json:"partySide"`
	Document      string           `json:"document,omitempty"`
	Currency      string           `json:"currency"`
	Rate          string           `json:"rate"`
	Series        string           `json:"series,omitempty"`
	SeriesVersion string           `json:"seriesVersion,omitempty"`
	Sources       int              `json:"sources"`
	BookMinor     int64            `json:"bookMinor"`
	Entries       []VoucherEntry   `json:"entries"`
}

// VouchedSource 是进了这一批的一条来源。Voucher 为零是与同批另一条互相抵掉、没有落成分录的，照样算出过。
type VouchedSource struct {
	Source  VoucherSource
	Voucher int
}

// VoucherGap 是一种出不了凭证的原因与它挡住的来源。Subject 点名缺的是哪一个。
type VoucherGap struct {
	Cause   VoucherGapCause `json:"cause"`
	Subject string          `json:"subject,omitempty"`
	Sources int             `json:"sources"`
	// Samples 是其中几条的键，给人点开看。
	Samples []string `json:"samples"`
}

// VoucherComposition 是一次合成的全部结果。
type VoucherComposition struct {
	Vouchers []Voucher
	Sources  []VouchedSource
	Gaps     []VoucherGap
	// Blocked 是被缺口挡住的来源数，一条来源缺几样也只算一次。
	Blocked int
	// Deferred 是超过一批上限、留给下一批的来源数。
	Deferred int
}

// Earlier 是业务日在期初之前的来源有几条、最早是哪一天。它们出在这一期，记账日期就落在这一期里：前一期还没出的，先出前一期才记得对。
func (composition VoucherComposition) Earlier(period AccountingPeriod) (count int, since string) {
	first := period.FirstDay()
	for _, vouched := range composition.Sources {
		if date := vouched.Source.Date; date < first {
			count++
			if since == "" || date < since {
				since = date
			}
		}
	}
	return count, since
}

const (
	maxGapSamples   = 5
	maxSummaryRunes = 50
)

type gapKey struct {
	cause   VoucherGapCause
	subject string
}

type entryKey struct {
	debit   bool
	account string
	party   string
	side    VoucherPartySide
}

type voucherKey struct {
	kind     VoucherKind
	party    string
	currency string
	group    string
}

type voucherDraft struct {
	key      voucherKey
	side     VoucherPartySide
	date     string
	document string
	order    []entryKey
	sums     map[entryKey]int64
	sources  []int
}

// ComposeVouchers 把来源编成凭证。
//
// 一张凭证是一种业务、一个往来单位、一种币一个月的合计；收付款一笔资金一张，对得上银行流水。金额先按原币合到科目，再照期初汇率折成
// 本位币：借贷两边各折合计、尾差归到余数最大的那几行，所以本位币也相等。冲减记红字；一张凭证只剩一边、合计为零时，把负数那几行翻到
// 对面，免得交出一张借方空着的凭证。
//
// 缺科目、缺汇率这类来源不出凭证、列成缺口，补上后下一批再出；不拿别的科目顶。
//
// closing 是汇总凭证的日期：期末那天，期间还没过完就是生成那天——财务系统不收日期在今天之后的凭证。
func ComposeVouchers(
	book LedgerBook, period AccountingPeriod, closing string, inputs VoucherInputs, sources []VoucherSource, firstNumber, limit int,
) (VoucherComposition, error) {
	composition := VoucherComposition{}
	gaps := map[gapKey]*VoucherGap{}
	drafts := map[voucherKey]*voucherDraft{}
	for _, source := range sources {
		entries, missing := resolveSource(book, inputs, source)
		if len(missing) > 0 {
			composition.Blocked++
			for _, key := range missing {
				gap := gaps[key]
				if gap == nil {
					gap = &VoucherGap{Cause: key.cause, Subject: key.subject}
					gaps[key] = gap
				}
				gap.Sources++
				if len(gap.Samples) < maxGapSamples {
					gap.Samples = append(gap.Samples, source.Key())
				}
			}
			continue
		}
		if len(composition.Sources) >= limit {
			composition.Deferred++
			continue
		}
		key := voucherKey{kind: source.Kind.VoucherKind(), party: source.Party, currency: source.Currency, group: source.group}
		draft := drafts[key]
		if draft == nil {
			draft = &voucherDraft{key: key, side: source.Side, sums: map[entryKey]int64{}, document: source.group}
			drafts[key] = draft
		}
		if source.group != "" && source.Date >= period.FirstDay() && source.Date <= closing && (draft.date == "" || source.Date < draft.date) {
			draft.date = source.Date
		}
		for _, entry := range entries {
			if _, seen := draft.sums[entry.key]; !seen {
				draft.order = append(draft.order, entry.key)
			}
			draft.sums[entry.key] += entry.minor
		}
		draft.sources = append(draft.sources, len(composition.Sources))
		composition.Sources = append(composition.Sources, VouchedSource{Source: source})
	}
	if err := composition.number(book, period, closing, inputs, drafts, firstNumber); err != nil {
		return VoucherComposition{}, err
	}
	for _, gap := range gaps {
		composition.Gaps = append(composition.Gaps, *gap)
	}
	slices.SortFunc(composition.Gaps, func(left, right VoucherGap) int {
		return cmp.Or(cmp.Compare(right.Sources, left.Sources), strings.Compare(string(left.Cause), string(right.Cause)), strings.Compare(left.Subject, right.Subject))
	})
	return composition, nil
}

// ErrVoucherNotComposed 是点名的凭证不在这次合成里，或同一张点了两遍。
var ErrVoucherNotComposed = errors.New("settlement accounting: voucher not in this composition")

// Select 只留点名的那几张，按原来的次序从头一张的号起重新连着编；没点的凭证连同它们的来源不在结果里，留给以后的批次。互相抵掉、没有
// 落成分录的来源不属于哪一张，全都点了才跟着走，否则留下，等同组再来新的一起编。
func (composition VoucherComposition) Select(numbers []int) (VoucherComposition, error) {
	wanted := make(map[int]bool, len(numbers))
	for _, number := range numbers {
		wanted[number] = true
	}
	selected := VoucherComposition{Gaps: composition.Gaps, Blocked: composition.Blocked, Deferred: composition.Deferred}
	renumbered := make(map[int]int, len(numbers))
	for _, voucher := range composition.Vouchers {
		if !wanted[voucher.Number] {
			continue
		}
		number := composition.Vouchers[0].Number + len(selected.Vouchers)
		renumbered[voucher.Number] = number
		voucher.Number = number
		selected.Vouchers = append(selected.Vouchers, voucher)
	}
	if len(numbers) == 0 || len(renumbered) != len(numbers) {
		return VoucherComposition{}, ErrVoucherNotComposed
	}
	all := len(renumbered) == len(composition.Vouchers)
	for _, source := range composition.Sources {
		number, picked := renumbered[source.Voucher]
		if picked || all && source.Voucher == 0 {
			source.Voucher = number
			selected.Sources = append(selected.Sources, source)
		}
	}
	return selected, nil
}

func (composition *VoucherComposition) number(
	book LedgerBook, period AccountingPeriod, closing string, inputs VoucherInputs, drafts map[voucherKey]*voucherDraft, firstNumber int,
) error {
	ordered := make([]*voucherDraft, 0, len(drafts))
	for _, draft := range drafts {
		if draft.date == "" {
			draft.date = closing
		}
		ordered = append(ordered, draft)
	}
	kinds := VoucherKinds()
	// 先按日期排：财务系统的制单序时控制要号随日期递增，倒着的整张导不进去。
	slices.SortFunc(ordered, func(left, right *voucherDraft) int {
		return cmp.Or(
			strings.Compare(left.date, right.date), cmp.Compare(slices.Index(kinds, left.key.kind), slices.Index(kinds, right.key.kind)),
			strings.Compare(left.key.party, right.key.party), strings.Compare(left.key.currency, right.key.currency),
			strings.Compare(left.key.group, right.key.group),
		)
	})
	next := firstNumber
	for _, draft := range ordered {
		entries := draft.entries(inputs)
		if len(entries) == 0 {
			continue
		}
		voucher := Voucher{
			Number: next, Kind: draft.key.kind, Date: draft.date, Party: draft.key.party, PartySide: draft.side,
			PartyName: inputs.Parties[draft.key.party].Name, PartyCode: book.partyCode(draft.key.party, draft.side, inputs),
			Document: draft.document, Currency: draft.key.currency, Rate: "1", Sources: len(draft.sources),
		}
		if draft.key.currency != book.Currency() {
			rate := inputs.Rates[draft.key.currency]
			voucher.Rate, voucher.Series, voucher.SeriesVersion = rate.Value, rate.Series, rate.SeriesVersion
		}
		if err := convertEntries(entries, voucher.Rate, draft.key.currency, book.Currency(), inputs.Scale); err != nil {
			return fmt.Errorf("compose voucher for %s %s: %w", draft.key.kind, draft.key.party, err)
		}
		for _, entry := range entries {
			if entry.Debit {
				voucher.BookMinor += entry.BookMinor
			}
		}
		voucher.Entries = entries
		voucher.Summary = voucherSummary(voucher, period)
		for _, index := range draft.sources {
			composition.Sources[index].Voucher = next
		}
		composition.Vouchers = append(composition.Vouchers, voucher)
		next++
	}
	return nil
}

func (draft *voucherDraft) entries(inputs VoucherInputs) []VoucherEntry {
	var entries []VoucherEntry
	debit, credit := false, false
	for _, key := range draft.order {
		if draft.sums[key] == 0 {
			continue
		}
		debit, credit = debit || key.debit, credit || !key.debit
		entries = append(entries, VoucherEntry{
			Debit: key.debit, Account: key.account, AccountName: inputs.Accounts[key.account].Name, Party: key.party, PartySide: key.side,
			OriginalMinor: draft.sums[key],
		})
	}
	if len(entries) > 0 && !(debit && credit) {
		for index := range entries {
			if entries[index].OriginalMinor < 0 {
				entries[index].Debit, entries[index].OriginalMinor = !entries[index].Debit, -entries[index].OriginalMinor
			}
		}
	}
	slices.SortStableFunc(entries, func(left, right VoucherEntry) int {
		if left.Debit != right.Debit {
			if left.Debit {
				return -1
			}
			return 1
		}
		return cmp.Or(strings.Compare(left.Account, right.Account), strings.Compare(left.Party, right.Party))
	})
	return entries
}

// partyCode 是导出用的往来单位编码：账套点名了外部系统就用那边的，没点名就用本产品的编码。
func (book LedgerBook) partyCode(party string, side VoucherPartySide, inputs VoucherInputs) string {
	if book.spec.ExternalSystem == "" {
		return party
	}
	if side == PartyCustomer {
		return inputs.Parties[party].CustomerCode
	}
	return inputs.Parties[party].SupplierCode
}

type resolvedEntry struct {
	key   entryKey
	minor int64
}

func resolveSource(book LedgerBook, inputs VoucherInputs, source VoucherSource) ([]resolvedEntry, []gapKey) {
	if source.Blocked != "" {
		return nil, []gapKey{{cause: source.Blocked}}
	}
	var missing []gapKey
	miss := func(cause VoucherGapCause, subject string) {
		if key := (gapKey{cause, subject}); !slices.Contains(missing, key) {
			missing = append(missing, key)
		}
	}
	if source.Date == "" {
		miss(GapNoAttributionDate, "")
	}
	if party, known := inputs.Parties[source.Party]; !known || party.Name == "" {
		miss(GapPartyUnknown, source.Party)
	} else if book.partyCode(source.Party, source.Side, inputs) == "" {
		miss(GapPartyCode, source.Party)
	}
	if source.Currency != book.Currency() {
		if _, registered := book.RateSeries(source.Currency); !registered {
			miss(GapRateSeries, source.Currency)
		} else if inputs.Rates[source.Currency].Value == "" {
			miss(GapRateUnavailable, source.Currency)
		}
	}
	var entries []resolvedEntry
	post := func(leg postingLeg, account string, minor int64) {
		detail, known := inputs.Accounts[account]
		if !known || !detail.Usable {
			miss(GapAccountUnusable, account)
			return
		}
		key := entryKey{debit: leg.debit, account: account}
		// 往来科目带往来单位；损益科目与银行存款不带。代收代付的费用代码选的是往来科目，同样要带。
		if leg.role != PostingBank && detail.Category != LedgerAccountProfitLoss && detail.Category != LedgerAccountCost {
			key.party, key.side = source.Party, source.Side
		}
		entries = append(entries, resolvedEntry{key: key, minor: minor})
	}
	for _, leg := range source.legs {
		switch {
		case leg.role != "":
			account, found := book.PostingAccount(leg.role, source.Currency, leg.fundsSource)
			if !found {
				miss(GapPostingAccount, string(leg.role))
				continue
			}
			post(leg, account, leg.minor)
		case leg.evaluation == "":
			account, found := book.feeItemCostAccount(leg.feeItem)
			if !found {
				miss(GapFeeItemAccount, leg.feeItem)
				continue
			}
			post(leg, account, leg.minor)
		default:
			shares, ok := splitByCharges(leg, source.Currency, inputs)
			if !ok {
				miss(GapCompositionMissing, "")
				continue
			}
			for _, share := range shares {
				account, found := inputs.CodeAccounts[leg.side][share.code]
				if !found {
					miss(GapChargeCodeAccount, string(leg.side)+"/"+share.code)
					continue
				}
				post(leg, account, share.minor)
			}
		}
	}
	if len(missing) > 0 {
		return nil, missing
	}
	return entries, nil
}

type codeShare struct {
	code  string
	minor int64
}

// splitByCharges 把一笔金额拆到费用代码。有上一份评价时先试逐代码之差：两份之差正好等于这笔调整，就照差额记，涨的与跌的各归各的
// 代码；对不上（取整、改过币种）就按新评价的构成摊。腿上点了费用代码的只看这几个；新评价里没有或合起来为零的（这个项目不再收），
// 按上一份的构成摊；两份里都没有的，说明这笔费用不是照归类拆出来的，退回看全部。
func splitByCharges(leg postingLeg, currency string, inputs VoucherInputs) ([]codeShare, bool) {
	weights, ok := codeWeights(inputs.Compositions[leg.evaluation])
	if !ok {
		return nil, false
	}
	before, known := codeWeights(inputs.Compositions[leg.prior])
	if own, ownBefore := onlyCodes(weights, leg.codes), onlyCodes(before, leg.codes); len(own) > 0 || len(ownBefore) > 0 {
		weights, before = own, ownBefore
	}
	if leg.prior != "" {
		if known {
			if shares, exact := exactDifference(weights, before, leg.minor, currency, inputs.Scale); exact {
				return shares, true
			}
		}
	}
	if len(leg.codes) > 0 && sumsToZero(weights) {
		weights = before
	}
	codes := make([]string, 0, len(weights))
	for code := range weights {
		codes = append(codes, code)
	}
	slices.Sort(codes)
	amounts := make([]*big.Rat, 0, len(codes))
	for _, code := range codes {
		amounts = append(amounts, weights[code])
	}
	minors, ok := apportion(leg.minor, amounts)
	if !ok {
		return nil, false
	}
	shares := make([]codeShare, 0, len(codes))
	for index, code := range codes {
		if minors[index] != 0 {
			shares = append(shares, codeShare{code: code, minor: minors[index]})
		}
	}
	return shares, true
}

func sumsToZero(weights map[string]*big.Rat) bool {
	sum := new(big.Rat)
	for _, weight := range weights {
		sum.Add(sum, weight)
	}
	return sum.Sign() == 0
}

func onlyCodes(weights map[string]*big.Rat, codes []string) map[string]*big.Rat {
	own := map[string]*big.Rat{}
	for _, code := range codes {
		if weights[code] != nil {
			own[code] = weights[code]
		}
	}
	return own
}

func codeWeights(amounts []ChargeAmount) (map[string]*big.Rat, bool) {
	weights := map[string]*big.Rat{}
	for _, amount := range amounts {
		value, ok := new(big.Rat).SetString(amount.Amount)
		if !ok {
			return nil, false
		}
		if weights[amount.Code] == nil {
			weights[amount.Code] = new(big.Rat)
		}
		weights[amount.Code].Add(weights[amount.Code], value)
	}
	return weights, len(weights) > 0
}

func exactDifference(after, before map[string]*big.Rat, minor int64, currency string, scaleOf func(string) (int, bool)) ([]codeShare, bool) {
	scale, known := scaleOf(currency)
	if !known {
		return nil, false
	}
	unit := new(big.Rat).SetInt(new(big.Int).Exp(big.NewInt(10), big.NewInt(int64(scale)), nil))
	var codes []string
	for code := range after {
		codes = append(codes, code)
	}
	for code := range before {
		if after[code] == nil {
			codes = append(codes, code)
		}
	}
	slices.Sort(codes)
	var shares []codeShare
	total := int64(0)
	for _, code := range codes {
		difference := new(big.Rat)
		if after[code] != nil {
			difference.Add(difference, after[code])
		}
		if before[code] != nil {
			difference.Sub(difference, before[code])
		}
		difference.Mul(difference, unit)
		if !difference.IsInt() || !difference.Num().IsInt64() {
			return nil, false
		}
		if share := difference.Num().Int64(); share != 0 {
			shares = append(shares, codeShare{code: code, minor: share})
			total += share
		}
	}
	return shares, total == minor && len(shares) > 0
}

// apportion 按权重把合计拆成整数，尾差给余数最大的那几份。权重可以有负的，合计不能为零。
func apportion(total int64, weights []*big.Rat) ([]int64, bool) {
	sum := new(big.Rat)
	for _, weight := range weights {
		sum.Add(sum, weight)
	}
	if sum.Sign() == 0 {
		return nil, false
	}
	shares, remainders := make([]int64, len(weights)), make([]*big.Rat, len(weights))
	left := total
	for index, weight := range weights {
		share := new(big.Rat).Mul(new(big.Rat).SetInt64(total), weight)
		share.Quo(share, sum)
		floor := new(big.Int).Div(share.Num(), share.Denom())
		if !floor.IsInt64() {
			return nil, false
		}
		shares[index] = floor.Int64()
		remainders[index] = share.Sub(share, new(big.Rat).SetInt(floor))
		left -= shares[index]
	}
	order := make([]int, len(weights))
	for index := range order {
		order[index] = index
	}
	slices.SortStableFunc(order, func(first, second int) int { return remainders[second].Cmp(remainders[first]) })
	for index := int64(0); index < left; index++ {
		shares[order[index]]++
	}
	return shares, true
}

// convertEntries 把一张凭证的原币金额折成本位币。两边各自折合计再摊到行，合计逢半远离零，所以两边折完仍相等。
func convertEntries(entries []VoucherEntry, rate, currency, bookCurrency string, scaleOf func(string) (int, bool)) error {
	if currency == bookCurrency {
		for index := range entries {
			entries[index].BookMinor = entries[index].OriginalMinor
		}
		return nil
	}
	value, ok := new(big.Rat).SetString(rate)
	from, fromKnown := scaleOf(currency)
	to, toKnown := scaleOf(bookCurrency)
	if !ok || value.Sign() <= 0 || !fromKnown || !toKnown {
		return fmt.Errorf("%w: rate %q from %s to %s", ErrInvalidLedgerBook, rate, currency, bookCurrency)
	}
	shift := new(big.Rat).SetInt(new(big.Int).Exp(big.NewInt(10), big.NewInt(int64(max(to-from, from-to))), nil))
	if to >= from {
		value.Mul(value, shift)
	} else {
		value.Quo(value, shift)
	}
	for _, debit := range []bool{true, false} {
		var members []int
		total := int64(0)
		weights := []*big.Rat{}
		for index := range entries {
			if entries[index].Debit == debit {
				members = append(members, index)
				total += entries[index].OriginalMinor
				weights = append(weights, new(big.Rat).SetInt64(entries[index].OriginalMinor))
			}
		}
		if len(members) == 0 {
			continue
		}
		converted, ok := roundHalfAway(new(big.Rat).Mul(value, new(big.Rat).SetInt64(total)))
		if !ok {
			return fmt.Errorf("%w: converted amount overflows", ErrInvalidLedgerBook)
		}
		shares, ok := apportion(converted, weights)
		if !ok {
			// 合计为零的一边没有比例可分：各行自己折，尾差记在最后一行上。
			shares = make([]int64, len(members))
			left := converted
			for position := range members {
				shares[position], _ = roundHalfAway(new(big.Rat).Mul(value, weights[position]))
				left -= shares[position]
			}
			shares[len(shares)-1] += left
		}
		for position, index := range members {
			entries[index].BookMinor = shares[position]
		}
	}
	return nil
}

// voucherSummary 写摘要：哪个月、什么业务、哪一方。收付款带上资金编号，财务照它对回单。
func voucherSummary(voucher Voucher, period AccountingPeriod) string {
	month := fmt.Sprintf("%d年%d月", period.Year(), period.Month())
	word := map[VoucherKind]string{
		VoucherReceivable: "客户费用", VoucherCompensation: "客户赔付", VoucherPayable: "供应商费用", VoucherRecovery: "追偿",
	}[voucher.Kind]
	summary := month + word + " " + voucher.PartyName
	if voucher.Kind == VoucherFunds {
		// 收还是付看银行那一行；只有核销、没有银行那一行的写核销。
		word = "核销"
		for _, entry := range voucher.Entries {
			if entry.Party == "" {
				word = "付款"
				if entry.Debit == (entry.BookMinor > 0) {
					word = "收款"
				}
			}
		}
		summary = word + " " + voucher.PartyName + " " + voucher.Document
	}
	if runes := []rune(summary); len(runes) > maxSummaryRunes {
		return string(runes[:maxSummaryRunes])
	}
	return summary
}

// Digest 是这次合成的内容摘要。预览交出它，生成时带回来核：中间多了一笔费用、改了一个科目，两边就对不上，不会生成一批没人看过的凭证。
func (composition VoucherComposition) Digest() (string, error) {
	keys := make([]string, 0, len(composition.Sources))
	for _, source := range composition.Sources {
		keys = append(keys, fmt.Sprintf("%s|%d|%d", source.Source.Key(), source.Source.Minor, source.Voucher))
	}
	raw, err := json.Marshal(struct {
		Vouchers []Voucher
		Sources  []string
	}{composition.Vouchers, keys})
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:]), nil
}
