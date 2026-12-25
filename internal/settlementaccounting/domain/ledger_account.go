package domain

import (
	"errors"
	"fmt"
	"regexp"
	"strings"
	"unicode/utf8"
)

// 会计科目是租户财务系统里的科目，照抄进来只为一件事：把每个费用代码对到收入科目与成本科目上，往后由结算事实生成凭证交给财务
// 系统。本上下文不记账、不过账、不算科目余额，也不结账——那是总账的事，在租户的财务系统里（dox/product.md「首发包含什么，
// 不包含什么」）。所以科目只带对接要的几格：编码、名称、类别、余额方向、上级与停用。

// ErrInvalidLedgerAccount 说明登进会计科目的编码、名称、类别或余额方向不成形。
var ErrInvalidLedgerAccount = errors.New("settlement accounting: invalid ledger account")

// 一级科目照《企业会计准则》与《小企业会计准则》的附录都是 4 位数字。明细科目在上级编码后接 1 到 4 位数字，可以隔一个点：用友类
// 软件写 600101，金蝶类软件写 6001.01，编码要与租户财务系统里的一字不差，凭证才导得进去，所以两种写法都收、不改写。
var (
	topLedgerAccountCode    = regexp.MustCompile(`^[0-9]{4}$`)
	ledgerAccountCodeSuffix = regexp.MustCompile(`^\.?[0-9]{1,4}$`)
)

const (
	maxLedgerAccountCodeLength = 32
	maxLedgerAccountNameRunes  = 40
)

// LedgerAccountCategory 是科目类别，照会计准则附录的分类。小企业会计准则没有共同类，用哪几类由租户采用的准则定。
type LedgerAccountCategory string

const (
	LedgerAccountAsset      LedgerAccountCategory = "ASSET"
	LedgerAccountLiability  LedgerAccountCategory = "LIABILITY"
	LedgerAccountCommon     LedgerAccountCategory = "COMMON"
	LedgerAccountEquity     LedgerAccountCategory = "EQUITY"
	LedgerAccountCost       LedgerAccountCategory = "COST"
	LedgerAccountProfitLoss LedgerAccountCategory = "PROFIT_LOSS"
)

func LedgerAccountCategoryFromName(name string) (LedgerAccountCategory, error) {
	switch category := LedgerAccountCategory(name); category {
	case LedgerAccountAsset, LedgerAccountLiability, LedgerAccountCommon, LedgerAccountEquity, LedgerAccountCost, LedgerAccountProfitLoss:
		return category, nil
	}
	return "", fmt.Errorf("%w: category %q", ErrInvalidLedgerAccount, name)
}

// BalanceDirection 是科目的余额方向。收入科目在贷方、成本费用科目在借方，费用代码选科目时据此分得出收与付。
type BalanceDirection string

const (
	BalanceDebit  BalanceDirection = "DEBIT"
	BalanceCredit BalanceDirection = "CREDIT"
)

func BalanceDirectionFromName(name string) (BalanceDirection, error) {
	switch direction := BalanceDirection(name); direction {
	case BalanceDebit, BalanceCredit:
		return direction, nil
	}
	return "", fmt.Errorf("%w: balance direction %q", ErrInvalidLedgerAccount, name)
}

// LedgerAccountCode 是科目编码，照字面比对。
type LedgerAccountCode struct{ requiredValue }

func NewLedgerAccountCode(value string) (LedgerAccountCode, error) {
	required, err := newRequiredValue("ledger account code", strings.TrimSpace(value))
	if err != nil {
		return LedgerAccountCode{}, err
	}
	if len(required.value) > maxLedgerAccountCodeLength {
		return LedgerAccountCode{}, fmt.Errorf("%w: code longer than %d", ErrInvalidLedgerAccount, maxLedgerAccountCodeLength)
	}
	return LedgerAccountCode{required}, nil
}

// LedgerAccountRegistration 是会计科目的一次登记。编码、类别、余额方向与上级登了不改——凭证按它们记账，改了已导出的凭证就和
// 科目对不上；名称与停用可以改，改一次追加一版。
type LedgerAccountRegistration struct {
	code      LedgerAccountCode
	name      string
	category  LedgerAccountCategory
	direction BalanceDirection
	parent    LedgerAccountCode
	active    bool
	seen      SeenRevision
}

// NewLedgerAccountRegistration 只核这一行自身成不成形：一级科目 4 位数字；明细科目以上级编码开头、后接 1 到 4 位数字。上级在不在、
// 类别与上级一致与否要看册，由登记用例判。
func NewLedgerAccountRegistration(
	code LedgerAccountCode,
	name string,
	category LedgerAccountCategory,
	direction BalanceDirection,
	parent LedgerAccountCode,
	active bool,
) (LedgerAccountRegistration, error) {
	if !code.valid() {
		return LedgerAccountRegistration{}, fmt.Errorf("%w: ledger account code", ErrBlankValue)
	}
	trimmed := strings.TrimSpace(name)
	if trimmed == "" {
		return LedgerAccountRegistration{}, fmt.Errorf("%w: ledger account name", ErrBlankValue)
	}
	if utf8.RuneCountInString(trimmed) > maxLedgerAccountNameRunes {
		return LedgerAccountRegistration{}, fmt.Errorf("%w: name longer than %d characters", ErrInvalidLedgerAccount, maxLedgerAccountNameRunes)
	}
	if _, err := LedgerAccountCategoryFromName(string(category)); err != nil {
		return LedgerAccountRegistration{}, err
	}
	if _, err := BalanceDirectionFromName(string(direction)); err != nil {
		return LedgerAccountRegistration{}, err
	}
	if parent.valid() {
		suffix, found := strings.CutPrefix(code.String(), parent.String())
		if !found || !ledgerAccountCodeSuffix.MatchString(suffix) {
			return LedgerAccountRegistration{}, fmt.Errorf("%w: a detail account code is its parent code followed by 1 to 4 digits", ErrInvalidLedgerAccount)
		}
	} else if !topLedgerAccountCode.MatchString(code.String()) {
		return LedgerAccountRegistration{}, fmt.Errorf("%w: a top-level account code is 4 digits", ErrInvalidLedgerAccount)
	}
	return LedgerAccountRegistration{code: code, name: trimmed, category: category, direction: direction, parent: parent, active: active}, nil
}

func (registration LedgerAccountRegistration) Code() LedgerAccountCode { return registration.code }
func (registration LedgerAccountRegistration) Name() string            { return registration.name }
func (registration LedgerAccountRegistration) Category() LedgerAccountCategory {
	return registration.category
}
func (registration LedgerAccountRegistration) Direction() BalanceDirection {
	return registration.direction
}
func (registration LedgerAccountRegistration) Parent() (LedgerAccountCode, bool) {
	return registration.parent, registration.parent.valid()
}
func (registration LedgerAccountRegistration) Active() bool { return registration.active }

// Seeing 带上登记的人照着哪一版。
func (registration LedgerAccountRegistration) Seeing(seen SeenRevision) LedgerAccountRegistration {
	registration.seen = seen
	return registration
}
func (registration LedgerAccountRegistration) Seen() SeenRevision { return registration.seen }

// LedgerSide 是费用代码对科目的哪一头：收客户的钱记收入科目，付供应商的钱记成本科目。同一个代码在销售价卡与采购价卡上都会出现，
// 两头各选各的科目。
type LedgerSide string

const (
	LedgerSideIncome LedgerSide = "INCOME"
	LedgerSideCost   LedgerSide = "COST"
)

func LedgerSideFromName(name string) (LedgerSide, error) {
	switch side := LedgerSide(name); side {
	case LedgerSideIncome, LedgerSideCost:
		return side, nil
	}
	return "", fmt.Errorf("%w: side %q", ErrInvalidLedgerAccount, name)
}

// AcceptsLedgerAccount 答这一头能不能记到某类科目上，不能时给出给人看的那一句。收入一头不能记借方的损益科目与成本类科目，成本
// 一头不能记贷方的损益科目；两头都可以记资产、负债与共同类——代收代付的钱（代垫的关税、代收的款项）照新收入准则不算本公司的收入
// 与成本，记其他应收款、其他应付款这类往来科目；所有者权益科目两头都不收。
func (side LedgerSide) AcceptsLedgerAccount(category LedgerAccountCategory, direction BalanceDirection) (bool, string) {
	if category == LedgerAccountEquity {
		return false, "所有者权益类科目不能作费用代码的科目"
	}
	switch side {
	case LedgerSideIncome:
		if category == LedgerAccountCost || (category == LedgerAccountProfitLoss && direction == BalanceDebit) {
			return false, "收入科目要选贷方的损益科目（如主营业务收入的明细），代收代付的选往来科目；这个科目是成本或费用"
		}
	case LedgerSideCost:
		if category == LedgerAccountProfitLoss && direction == BalanceCredit {
			return false, "成本科目要选借方的损益或成本科目（如主营业务成本的明细），代收代付的选往来科目；这个科目是收入"
		}
	}
	return true, ""
}

// ChargeCodeLedgerAccount 是一个费用代码一头的科目。改选追加一版，之后生成的凭证用新科目，已导出的不动。
type ChargeCodeLedgerAccount struct {
	code    PricingChargeCode
	side    LedgerSide
	account LedgerAccountCode
	seen    SeenRevision
}

func NewChargeCodeLedgerAccount(code PricingChargeCode, side LedgerSide, account LedgerAccountCode) (ChargeCodeLedgerAccount, error) {
	if !code.valid() || !account.valid() {
		return ChargeCodeLedgerAccount{}, fmt.Errorf("%w: charge code ledger account", ErrBlankValue)
	}
	if _, err := LedgerSideFromName(string(side)); err != nil {
		return ChargeCodeLedgerAccount{}, err
	}
	return ChargeCodeLedgerAccount{code: code, side: side, account: account}, nil
}

func (mapping ChargeCodeLedgerAccount) ChargeCode() PricingChargeCode { return mapping.code }
func (mapping ChargeCodeLedgerAccount) Side() LedgerSide              { return mapping.side }
func (mapping ChargeCodeLedgerAccount) Account() LedgerAccountCode    { return mapping.account }

// Seeing 带上登记的人照着哪一版。
func (mapping ChargeCodeLedgerAccount) Seeing(seen SeenRevision) ChargeCodeLedgerAccount {
	mapping.seen = seen
	return mapping
}
func (mapping ChargeCodeLedgerAccount) Seen() SeenRevision { return mapping.seen }
