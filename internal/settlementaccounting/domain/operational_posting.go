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

// CustomerStatementStanding 是一张对账单此刻收到哪里：总额、没撤销的核销分到它上面的净额（冲减为正，加回为负）、作废了没有。
type CustomerStatementStanding struct {
	Currency     CurrencyCode
	TotalMinor   int64
	AppliedMinor int64
	Voided       bool
}

// Admits 判再分 netMinor 上去收不收得下：冲减不越过应收的总额，加回不越过要退给客户的总额；作废的单两头都是零，只收往回挪的。
// 账户的已确认未结挡不住这一格：账户上还有别的未结单时，一张单收两遍也不会让它为负。
func (standing CustomerStatementStanding) Admits(netMinor int64) bool {
	total := standing.TotalMinor
	if standing.Voided {
		total = 0
	}
	after := standing.AppliedMinor + netMinor
	if netMinor > 0 {
		return after <= max(total, 0)
	}
	return after >= min(total, 0)
}
