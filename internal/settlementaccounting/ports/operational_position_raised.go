package ports

import (
	"context"
	"errors"
	"time"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

var (
	// ErrOperationalBalanceNotRegistered 是「这个结算作用域还从没有过运营余额」：没有一笔收款映射或费用确认推进过它。它与读不回
	// 分开，因为恢复动作不同——读不回等依赖自己回来，重试是对的；没登过要等钱进来（把客户的预付款映射到这个结算账户），重投
	// 一万次也长不出一行余额。适配器读到没有行时交回它（可以包一层），编排按 errors.Is 认，不导入适配器。
	ErrOperationalBalanceNotRegistered = errors.New("settlement accounting: 结算作用域未登记运营余额")

	// ErrCreditStandingNotRegistered 同理：这个作用域还从没有过信用状况。额度未登记不等于额度为零，更不等于有额度。
	ErrCreditStandingNotRegistered = errors.New("settlement accounting: 结算作用域未登记信用状况")
)

// OperationalPositionKind 指名上调的是哪一样：运营余额，还是信用状况。进载荷的 registrationKind，消费门不据它分派。
type OperationalPositionKind uint8

const (
	OperationalPositionKindInvalid OperationalPositionKind = iota
	OperationalBalancePosition
	CreditStandingPosition
)

func (kind OperationalPositionKind) String() string {
	switch kind {
	case OperationalBalancePosition:
		return "OPERATIONAL_BALANCE"
	case CreditStandingPosition:
		return "CREDIT_STANDING"
	default:
		return ""
	}
}

// OperationalPositionRaisedIntent 是一次上调：哪个租户、哪个结算作用域、哪一样、截至哪一刻。
type OperationalPositionRaisedIntent struct {
	Tenant domain.TenantID
	Scope  domain.SettlementScope
	Kind   OperationalPositionKind
	AsOf   time.Time
}

// ErrOperationalPositionHandoffRejected 表示铸出的信封被框架的确定性校验拒收，同一份输入重投永远同一个结果。形同
// ErrSettlementAccountHandoffRejected。
var ErrOperationalPositionHandoffRejected = errors.New("settlement accounting: operational position raised handoff rejected")

// OperationalPositionRaisedHandoff 在推进余额或信用状况的同一事务里交「运营余额或信用状况已上调」。小包托运停在
// `余额未登记`、`信用状况未登记`上的委托等的就是它：按租户重驱`等待运营登记`的队列，链重跑到财务控制那一步再问一次。
type OperationalPositionRaisedHandoff interface {
	HandOffOperationalPositionRaised(ctx context.Context, intent OperationalPositionRaisedIntent) error
}
