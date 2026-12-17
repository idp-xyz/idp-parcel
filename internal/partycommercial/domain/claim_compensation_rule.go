package domain

import (
	"errors"
	"sort"
)

var (
	// ErrInvalidClaimCompensationRule 拒绝立不住的赔付规则行。
	ErrInvalidClaimCompensationRule = errors.New("party commercial: invalid claim compensation rule")
	// ErrClaimCompensationCurrencyMismatch 报出免赔额或上限与币种没有同时给：有金额没币种算不了，有币种没金额是一句没说完的话。
	ErrClaimCompensationCurrencyMismatch = errors.New("party commercial: compensation amounts and their currency come together")
	// ErrClaimCompensationGoodsTermsWithoutBasis 报出不赔货值的行上写了比例、免赔或上限：那些数没有东西可算。
	ErrClaimCompensationGoodsTermsWithoutBasis = errors.New("party commercial: goods terms need a goods value basis")
)

// compensationShareWhole 是万分比里的全额。
const compensationShareWhole = 10_000

// ClaimCompensationBasis 是货物损失按什么价值赔。封闭三值：按客户委托时申报的价值、按客户索赔时交来的货值证明，或者不赔货值
// （只按比例退运费，或者这一类明说不赔）。
type ClaimCompensationBasis uint8

const (
	ClaimCompensationBasisInvalid ClaimCompensationBasis = iota
	CompensateDeclaredValue
	CompensateProvenValue
	CompensateNoGoodsValue
)

func (basis ClaimCompensationBasis) valid() bool {
	return basis >= CompensateDeclaredValue && basis <= CompensateNoGoodsValue
}

func (basis ClaimCompensationBasis) String() string {
	switch basis {
	case CompensateDeclaredValue:
		return "DECLARED_VALUE"
	case CompensateProvenValue:
		return "PROVEN_VALUE"
	case CompensateNoGoodsValue:
		return "NO_GOODS_VALUE"
	default:
		return ""
	}
}

// ClaimCompensationBasisNamed 按 String() 的原词反查，判据同 ClaimDeadlineKindNamed。
func ClaimCompensationBasisNamed(name string) (ClaimCompensationBasis, bool) {
	return closedCodeNamed(ClaimCompensationBasis.valid, ClaimCompensationBasis.String, name)
}

// ClaimCompensationTerms 是一行赔付规则的全部输入。比例都是万分比；金额是 Currency 的最小单位，零即没有这一项。
//
// ParcelCapMinor 是每件最多赔多少，KilogramCapMinor 是每公斤最多赔多少（按这一件的重量折成这一件的上限），两项都写时取低的。
type ClaimCompensationTerms struct {
	Basis                    ClaimCompensationBasis
	RatioBasisPoints         int64
	Currency                 CurrencyCode
	DeductibleMinor          int64
	ParcelCapMinor           int64
	KilogramCapMinor         int64
	FreightRefundBasisPoints int64
}

// ClaimCompensationRule 是赔付正文的一行：一种索赔类型（或全部类型）认定责任之后赔多少。
//
// 它只说怎么算。赔多少由 settlement-accounting 按这一行、这一件的货值与重量算出来并由有权的人核定；本上下文不存任何一笔
// 赔付金额（CustomerServiceRuleVersion 的类型注释）。
type ClaimCompensationRule struct {
	claimKind ClaimKindReference
	terms     ClaimCompensationTerms
}

// NewClaimCompensationRule 立一行管全部索赔类型的赔付规则；点名某一种用 ForClaimKind。
//
// 不赔货值的行不能带比例、免赔或上限；赔货值的行比例必须大于零、不超过全额。运费退还比例可以是零：「不赔货值也不退运费」
// 是合同里会写的一句话（例如延误不赔），与没有这一行不同——没有这一行是还没约定，核定时要人写理由定。
func NewClaimCompensationRule(terms ClaimCompensationTerms) (ClaimCompensationRule, error) {
	if !terms.Basis.valid() ||
		terms.RatioBasisPoints < 0 || terms.RatioBasisPoints > compensationShareWhole ||
		terms.FreightRefundBasisPoints < 0 || terms.FreightRefundBasisPoints > compensationShareWhole ||
		terms.DeductibleMinor < 0 || terms.ParcelCapMinor < 0 || terms.KilogramCapMinor < 0 {
		return ClaimCompensationRule{}, ErrInvalidClaimCompensationRule
	}
	amounts := terms.DeductibleMinor > 0 || terms.ParcelCapMinor > 0 || terms.KilogramCapMinor > 0
	if terms.Basis == CompensateNoGoodsValue {
		if terms.RatioBasisPoints != 0 || amounts || terms.Currency.valid() {
			return ClaimCompensationRule{}, ErrClaimCompensationGoodsTermsWithoutBasis
		}
		return ClaimCompensationRule{terms: terms}, nil
	}
	if terms.RatioBasisPoints == 0 {
		return ClaimCompensationRule{}, ErrInvalidClaimCompensationRule
	}
	if amounts != terms.Currency.valid() {
		return ClaimCompensationRule{}, ErrClaimCompensationCurrencyMismatch
	}
	return ClaimCompensationRule{terms: terms}, nil
}

// ForClaimKind 把这一行收窄到一种索赔类型。
func (rule ClaimCompensationRule) ForClaimKind(claimKind ClaimKindReference) (ClaimCompensationRule, error) {
	if !rule.valid() || !claimKind.valid() {
		return ClaimCompensationRule{}, ErrInvalidClaimCompensationRule
	}
	rule.claimKind = claimKind
	return rule, nil
}

func (rule ClaimCompensationRule) valid() bool {
	return rule.terms.Basis.valid()
}

// ClaimKind 的第二个返回值为假即管全部索赔类型。
func (rule ClaimCompensationRule) ClaimKind() (ClaimKindReference, bool) {
	return rule.claimKind, rule.claimKind.valid()
}

func (rule ClaimCompensationRule) Terms() ClaimCompensationTerms {
	return rule.terms
}

// filedClaimCompensations 按索赔类型归档，每一种类型（连同「全部类型」那一格）至多一行。
func filedClaimCompensations(rules []ClaimCompensationRule) (map[ClaimKindReference]ClaimCompensationRule, error) {
	filed := make(map[ClaimKindReference]ClaimCompensationRule, len(rules))
	for _, rule := range rules {
		if !rule.valid() {
			return nil, ErrInvalidClaimCompensationRule
		}
		if _, duplicate := filed[rule.claimKind]; duplicate {
			return nil, ErrDuplicateCustomerServiceRuleItem
		}
		filed[rule.claimKind] = rule
	}
	return filed, nil
}

// sortedClaimCompensations 按索赔类型引用串的顺序展开，管全部类型的那一行因为类型为空排在最前，理由同 sortedClaimDeadlines。
func sortedClaimCompensations(filed map[ClaimKindReference]ClaimCompensationRule) []ClaimCompensationRule {
	rules := make([]ClaimCompensationRule, 0, len(filed))
	for _, rule := range filed {
		rules = append(rules, rule)
	}
	sort.Slice(rules, func(left, right int) bool {
		return rules[left].claimKind.String() < rules[right].claimKind.String()
	})
	return rules
}

// ClaimCompensationNaming 交回点名这一种索赔类型的赔付行；没有点名它的行答 false，不退回管全部类型的那一行，理由同
// FirstClaimDeadlineNaming。
func (rule CustomerServiceRuleVersion) ClaimCompensationNaming(claimKind ClaimKindReference) (ClaimCompensationRule, bool) {
	if !claimKind.valid() {
		return ClaimCompensationRule{}, false
	}
	found, present := rule.compensations[claimKind]
	return found, present
}

// ClaimCompensationForAll 交回管全部索赔类型的那一行。
func (rule CustomerServiceRuleVersion) ClaimCompensationForAll() (ClaimCompensationRule, bool) {
	found, present := rule.compensations[ClaimKindReference{}]
	return found, present
}

// ClaimCompensations 按稳定顺序交回全部赔付行（副本）。
func (rule CustomerServiceRuleVersion) ClaimCompensations() []ClaimCompensationRule {
	return sortedClaimCompensations(rule.compensations)
}
