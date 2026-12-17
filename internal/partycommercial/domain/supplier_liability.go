package domain

import (
	"errors"
	"fmt"
	"sort"
)

var (
	// ErrInvalidSupplierClaimLimit 拒绝立不住的供应商索赔期限行。
	ErrInvalidSupplierClaimLimit = errors.New("party commercial: invalid supplier claim limit")
	// ErrSupplierNoticeAfterClaim 报出预先通知的天数比正式索赔的还长：通知是先走的那一步，排在后面就没有人用得上。
	ErrSupplierNoticeAfterClaim = errors.New("party commercial: the notice limit cannot outlast the claim limit")
	// ErrEmptySupplierLiability 报出责任条款一节一行也没有：没约定就整节不写，空着一节是一句没说完的话。
	ErrEmptySupplierLiability = errors.New("party commercial: supplier liability declares nothing")
	// ErrDuplicateSupplierLiabilityRow 报出同一种索赔类型（或「全部类型」）在同一张表上写了两行。
	ErrDuplicateSupplierLiabilityRow = errors.New("party commercial: supplier liability repeats a claim kind")
)

// SupplierClaimStart 是向供应商提索赔的期限从哪一天数起。两种都是系统自己有记录的时刻：它承运（或办理）这件包裹的那天，与这件
// 包裹签收的那天。丢件没有签收，所以同一份协议常常丢件从前一种数、破损从后一种数。
type SupplierClaimStart uint8

const (
	SupplierClaimStartInvalid SupplierClaimStart = iota
	SupplierClaimFromService
	SupplierClaimFromDelivery
)

func (start SupplierClaimStart) valid() bool {
	return start == SupplierClaimFromService || start == SupplierClaimFromDelivery
}

func (start SupplierClaimStart) String() string {
	switch start {
	case SupplierClaimFromService:
		return "SERVICE"
	case SupplierClaimFromDelivery:
		return "DELIVERY"
	default:
		return ""
	}
}

// SupplierClaimStartNamed 按 String() 的原词反查，判据同 ClaimDeadlineKindNamed。
func SupplierClaimStartNamed(name string) (SupplierClaimStart, bool) {
	return closedCodeNamed(SupplierClaimStart.valid, SupplierClaimStart.String, name)
}

// SupplierClaimReceipt 是做到哪一步才算在期限内提出了。我们准备好、内部批完都不算；协议之间不同的是发出去就算，还是要送到对方、
// 还是要对方确认收到。
type SupplierClaimReceipt uint8

const (
	SupplierClaimReceiptInvalid SupplierClaimReceipt = iota
	SupplierClaimCountsWhenSent
	SupplierClaimCountsWhenDelivered
	SupplierClaimCountsWhenAcknowledged
)

func (receipt SupplierClaimReceipt) valid() bool {
	return receipt >= SupplierClaimCountsWhenSent && receipt <= SupplierClaimCountsWhenAcknowledged
}

func (receipt SupplierClaimReceipt) String() string {
	switch receipt {
	case SupplierClaimCountsWhenSent:
		return "SENT"
	case SupplierClaimCountsWhenDelivered:
		return "DELIVERED"
	case SupplierClaimCountsWhenAcknowledged:
		return "ACKNOWLEDGED"
	default:
		return ""
	}
}

// SupplierClaimReceiptNamed 按 String() 的原词反查，判据同 ClaimDeadlineKindNamed。
func SupplierClaimReceiptNamed(name string) (SupplierClaimReceipt, bool) {
	return closedCodeNamed(SupplierClaimReceipt.valid, SupplierClaimReceipt.String, name)
}

// SupplierClaimLimitTerms 是一行期限的全部输入。NoticeDays 是先发书面通知的天数，没约定要先通知时为零；ClaimDays 是正式提出
// 索赔的天数，必有。
type SupplierClaimLimitTerms struct {
	Start      SupplierClaimStart
	NoticeDays int
	ClaimDays  int
	Calendar   BusinessCalendarReference
	CountsWhen SupplierClaimReceipt
}

// SupplierClaimLimit 是供应商协议里的一行索赔期限：一种索赔类型（或全部类型）最晚哪天要向它提。截止那一天由
// visibility-exception 拿这件包裹的时刻折出来，这里只有规则。
type SupplierClaimLimit struct {
	claimKind ClaimKindReference
	terms     SupplierClaimLimitTerms
}

// NewSupplierClaimLimit 立一行管全部索赔类型的期限；点名某一种用 ForClaimKind。日历只收带时区的自然日：协议发布后包裹就照它
// 承运，一条算不出截止日的期限事后补不上。
func NewSupplierClaimLimit(terms SupplierClaimLimitTerms) (SupplierClaimLimit, error) {
	if !terms.Start.valid() || !terms.CountsWhen.valid() || terms.NoticeDays < 0 || terms.ClaimDays <= 0 {
		return SupplierClaimLimit{}, ErrInvalidSupplierClaimLimit
	}
	if terms.NoticeDays > terms.ClaimDays {
		return SupplierClaimLimit{}, ErrSupplierNoticeAfterClaim
	}
	if _, natural := terms.Calendar.NaturalDaysZone(); !natural {
		return SupplierClaimLimit{}, ErrClaimDeadlineCalendarNotComputable
	}
	return SupplierClaimLimit{terms: terms}, nil
}

// ForClaimKind 把这一行收窄到一种索赔类型。
func (limit SupplierClaimLimit) ForClaimKind(claimKind ClaimKindReference) (SupplierClaimLimit, error) {
	if !limit.valid() || !claimKind.valid() {
		return SupplierClaimLimit{}, ErrInvalidSupplierClaimLimit
	}
	limit.claimKind = claimKind
	return limit, nil
}

func (limit SupplierClaimLimit) valid() bool { return limit.terms.Start.valid() }

// ClaimKind 的第二个返回值为假即管全部索赔类型。
func (limit SupplierClaimLimit) ClaimKind() (ClaimKindReference, bool) {
	return limit.claimKind, limit.claimKind.valid()
}

func (limit SupplierClaimLimit) Terms() SupplierClaimLimitTerms { return limit.terms }

// SupplierLiability 是供应商协议里的责任条款：出了事最晚哪天要向它提，它按什么赔、赔多少。赔多少那几行与赔给客户的是同一种行
// （ClaimCompensationRule）：两边算的是同一道题，只是付钱的人反过来。
//
// 两张表可以只写一张：只约定了期限的，金额由人照往来文件定；只约定了赔多少的，期限由人填。
type SupplierLiability struct {
	limits        map[ClaimKindReference]SupplierClaimLimit
	compensations map[ClaimKindReference]ClaimCompensationRule
}

func NewSupplierLiability(limits []SupplierClaimLimit, compensations []ClaimCompensationRule) (SupplierLiability, error) {
	if len(limits) == 0 && len(compensations) == 0 {
		return SupplierLiability{}, ErrEmptySupplierLiability
	}
	filed := make(map[ClaimKindReference]SupplierClaimLimit, len(limits))
	for _, limit := range limits {
		if !limit.valid() {
			return SupplierLiability{}, ErrInvalidSupplierClaimLimit
		}
		if _, duplicate := filed[limit.claimKind]; duplicate {
			return SupplierLiability{}, fmt.Errorf("%w: claim limits", ErrDuplicateSupplierLiabilityRow)
		}
		filed[limit.claimKind] = limit
	}
	filedCompensations, err := filedClaimCompensations(compensations)
	if errors.Is(err, ErrDuplicateCustomerServiceRuleItem) {
		return SupplierLiability{}, fmt.Errorf("%w: compensations", ErrDuplicateSupplierLiabilityRow)
	}
	if err != nil {
		return SupplierLiability{}, err
	}
	return SupplierLiability{limits: filed, compensations: filedCompensations}, nil
}

func (liability SupplierLiability) valid() bool {
	return len(liability.limits)+len(liability.compensations) > 0
}

// Limits 按稳定顺序交回全部期限行：管全部类型的那一行在最前，其余按索赔类型引用串的顺序。
func (liability SupplierLiability) Limits() []SupplierClaimLimit {
	limits := make([]SupplierClaimLimit, 0, len(liability.limits))
	for _, limit := range liability.limits {
		limits = append(limits, limit)
	}
	sort.Slice(limits, func(left, right int) bool {
		return limits[left].claimKind.String() < limits[right].claimKind.String()
	})
	return limits
}

// Compensations 按稳定顺序交回全部赔付行，排法同 Limits。
func (liability SupplierLiability) Compensations() []ClaimCompensationRule {
	return sortedClaimCompensations(liability.compensations)
}

// LimitFor 取管这种索赔类型的期限：先找点名它的，没有才取管全部类型的那一行。
func (liability SupplierLiability) LimitFor(claimKind ClaimKindReference) (SupplierClaimLimit, bool) {
	if limit, named := liability.limits[claimKind]; named && claimKind.valid() {
		return limit, true
	}
	limit, general := liability.limits[ClaimKindReference{}]
	return limit, general
}

// CompensationFor 取管这种索赔类型的赔付行，先后同 LimitFor。
func (liability SupplierLiability) CompensationFor(claimKind ClaimKindReference) (ClaimCompensationRule, bool) {
	if rule, named := liability.compensations[claimKind]; named && claimKind.valid() {
		return rule, true
	}
	rule, general := liability.compensations[ClaimKindReference{}]
	return rule, general
}

// Equal 逐行比对；期限行里的日历按写法比。
func (liability SupplierLiability) Equal(other SupplierLiability) bool {
	if len(liability.limits) != len(other.limits) || len(liability.compensations) != len(other.compensations) {
		return false
	}
	for claimKind, limit := range liability.limits {
		if found, present := other.limits[claimKind]; !present || found != limit {
			return false
		}
	}
	for claimKind, rule := range liability.compensations {
		if found, present := other.compensations[claimKind]; !present || found != rule {
			return false
		}
	}
	return true
}
