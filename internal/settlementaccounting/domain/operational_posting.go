package domain

import "errors"

// ErrNegativeConfirmedUnsettled 说明按账求出的已确认未结为负。那是账不平，
// 推进失败，不把负数截成 0——截成 0 会把可用余额凭空撑大。
var ErrNegativeConfirmedUnsettled = errors.New(
	"settlement accounting: confirmed unsettled recomputed negative")

// ErrNotReceivableAccount 是映射目标写成了结算账户，账户册上却没有这个应收账户。
// 映射不能留下：留下就会有一笔客户收款对不上作用域（ADR-0182 决定一）。
var ErrNotReceivableAccount = errors.New(
	"settlement accounting: mapping target is not a receivable settlement account")

// CustomerDirectionNets 是一个客户应收作用域从账上求出的四个净额（ADR-0181 决定二）。
type CustomerDirectionNets struct {
	// Posted 是已映射客户方向收付净额 P：确认到账为正，资金退回为负。
	Posted int64
	// Writeoff 是指向该作用域客户应收、且尚未撤销的核销分配净额 W。
	Writeoff int64
	// Confirmed 是当前有效的已确认客户运营应收，含改定时要从客户那里收回的赔付：那一部分和费用一样由客户照单付。
	Confirmed int64
	// Compensated 是记进对账单赔给客户的合计。它不并进 Confirmed 相减：客户可能已经把费用付清，那时 Confirmed − W 是零，
	// 再减就成了账不平，而实情是我们欠客户这一笔。
	Compensated int64
	// FinalOutcomeCredited 是按终局计收冲减掉的净额，已经算在 Confirmed 里。单列出来是因为客户可能早把原额付清：那时 Confirmed − W 为负
	// 不是账不平，是我们欠客户这一笔。
	FinalOutcomeCredited int64
}

// PostedAndUnsettled 求入账余额与已确认未结两列。没算赔付时，入账余额 = P − W，已确认未结 = Confirmed − W，未分配就是
// P − W，不另加一项；赔给客户的先抵减还没结的，抵完还有剩的归入账余额，那是客户可以用的钱。
// 已付清的费用按终局冲减同此：负的那一段在冲减净额以内就归入账余额，超出的才是账不平。
func (nets CustomerDirectionNets) PostedAndUnsettled() (posted, unsettled int64, err error) {
	posted = nets.Posted - nets.Writeoff
	unsettled = nets.Confirmed - nets.Writeoff
	if unsettled < 0 {
		if -unsettled > nets.FinalOutcomeCredited {
			return 0, 0, ErrNegativeConfirmedUnsettled
		}
		posted, unsettled = posted-unsettled, 0
	}
	offset := min(nets.Compensated, unsettled)
	return posted + nets.Compensated - offset, unsettled - offset, nil
}
