package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// OperationalBalanceAdvanceOutcome 是一次入账余额推进的落点。未推进不是错误：
// 截至时点不比登记上的更新，迟到的快照不盖新值。
//
// 推进了的再分两格：OperationalBalanceRaised 是这一次头一回立起这个作用域的余额行，或入账余额减已确认未结比推进前大
// （可用余额因此变多）；其余推进是 OperationalBalanceAdvanced。分开是因为前者可能解开一份停在`余额未登记`上的接受前
// 控制，编排要在同一事务里交「运营余额或信用状况已上调」；后者（费用确认、调整往下走）解不开任何等待，不交。
type OperationalBalanceAdvanceOutcome uint8

const (
	OperationalBalanceAdvanceInvalid OperationalBalanceAdvanceOutcome = iota
	OperationalBalanceAdvanced
	OperationalBalanceNotAdvanced
	OperationalBalanceRaised
)

func (outcome OperationalBalanceAdvanceOutcome) String() string {
	switch outcome {
	case OperationalBalanceAdvanced:
		return "ADVANCED"
	case OperationalBalanceNotAdvanced:
		return "NOT_ADVANCED"
	case OperationalBalanceRaised:
		return "RAISED"
	default:
		return ""
	}
}

// CustomerReceiptBooks 读客户收款映射要重算的那几本账。COD 代收本金不在这里：
// 代收分户账归 collection-remittance，本接口不读那一侧。
type CustomerReceiptBooks interface {
	// CustomerStatementScope 把一张客户对账单收成应收方向的结算作用域。
	// found 为 false：没有这张单，或它的账户不是应收、币种对不上。那不是客户收款这一支。
	CustomerStatementScope(
		ctx context.Context,
		tenant domain.TenantID,
		statement string,
	) (domain.SettlementScope, bool, error)

	// CustomerStatementStanding 交回一张对账单此刻的总额与已核净额，在锁住它的作用域之后读，并发核同一张单的后一笔才看得到前一笔。
	// found 为 false：没有这张单。
	CustomerStatementStanding(
		ctx context.Context,
		tenant domain.TenantID,
		statement string,
	) (domain.CustomerStatementStanding, bool, error)

	// ReceivableAccountScope 把一个结算账户收成应收方向的作用域。
	// found 为 false：没有这个账户，或它不是应收。
	ReceivableAccountScope(
		ctx context.Context,
		tenant domain.TenantID,
		account string,
	) (domain.SettlementScope, bool, error)

	// FactCustomerScopes 交回一条事实经对账单或账户映射落到的客户应收作用域，次序不作数。P 怎么记这条事实看的就是
	// 这一组有几个（CustomerDirectionNets）；映射、核销与撤销据它取要重算的作用域。
	FactCustomerScopes(
		ctx context.Context,
		tenant domain.TenantID,
		fact domain.FundsFactReference,
	) ([]domain.SettlementScope, error)

	// CustomerDirectionNets 交回该作用域的 P、W、已确认应收与记进对账单的赔付。
	// P 逐条事实记一次确认到账（进）与资金退回（出），取这条事实在本作用域上可能的最小记入（ADR-0283）：指向本作用域、
	// 尚未撤销的核销分配；收款只落到本作用域一个时再加没核销的部分，退回没核销的部分不论落到几个作用域都扣；一条事实
	// 记到或扣掉的不超过它的金额。只有客户映射、只落到本作用域时这就是链头全额。W 只加总尚未撤销、且指向本作用域
	// 对账单的核销分配。
	CustomerDirectionNets(
		ctx context.Context,
		tenant domain.TenantID,
		scope domain.SettlementScope,
	) (domain.CustomerDirectionNets, error)

	// ConfirmedChargeAging 交回该作用域已确认客户应收的到期画像。
	// 没有已确认费用时 ConfirmedCount 为 0。缺到期日时 MissingDueDate 为真，此时不写信用状况。
	ConfirmedChargeAging(
		ctx context.Context,
		tenant domain.TenantID,
		scope domain.SettlementScope,
		asOf time.Time,
	) (ChargeDuePicture, error)
}

// ChargeDuePicture 是账户级收款映射重算信用状况时读到的已确认费用。
type ChargeDuePicture struct {
	ConfirmedCount int64
	MissingDueDate bool
	Overdue        bool
}

// OperationalBalanceAdvance 在调用方已经打开的事务里推进运营余额登记。
// 新行的授信额度列写 0；之后的推进不覆盖该列。
type OperationalBalanceAdvance interface {
	// LockOperationalBalanceScope 在调用方的事务里锁住一个作用域的重算：映射、核销、核销撤销各自按账求 P、W 再推进，
	// 并发两笔不锁就各按自己的快照求、后提交的那笔盖掉前一笔的贡献。锁之后另起的读才看得到先到那笔已提交的账。
	// 在资金侧锁序全序的末位（FundsFactApplicationLock 头注）；同一事务里再取一次是重入。无环境事务即拒。
	LockOperationalBalanceScope(ctx context.Context, tenant domain.TenantID, scope domain.SettlementScope) error

	AdvanceOperationalBalance(
		ctx context.Context,
		tenant domain.TenantID,
		scope domain.SettlementScope,
		postedMinor, unsettledMinor int64,
		asOf time.Time,
	) (OperationalBalanceAdvanceOutcome, error)
}

// CreditStandingAdvanceOutcome 是一次信用状况推进的落点。未推进不是错误。CreditStandingRaised 是头一回立起这个作用域的
// 信用状况行，或逾期由真转假；理由同 OperationalBalanceRaised。
type CreditStandingAdvanceOutcome uint8

const (
	CreditStandingAdvanceInvalid CreditStandingAdvanceOutcome = iota
	CreditStandingAdvanced
	CreditStandingNotAdvanced
	CreditStandingRaised
)

func (outcome CreditStandingAdvanceOutcome) String() string {
	switch outcome {
	case CreditStandingAdvanced:
		return "ADVANCED"
	case CreditStandingNotAdvanced:
		return "NOT_ADVANCED"
	case CreditStandingRaised:
		return "RAISED"
	default:
		return ""
	}
}

// CreditStandingAdvance 在调用方已经打开的事务里推进信用状况。
// 新行的登记额度列写 0；之后的推进只改逾期与截至时点，不覆盖该列。
type CreditStandingAdvance interface {
	AdvanceCreditStanding(
		ctx context.Context,
		tenant domain.TenantID,
		scope domain.SettlementScope,
		overdue bool,
		asOf time.Time,
	) (CreditStandingAdvanceOutcome, error)
}
