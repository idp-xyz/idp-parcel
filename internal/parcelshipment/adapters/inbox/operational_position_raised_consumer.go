package psinbox

import (
	bentoapp "go.idp.xyz/idp-bento-go/application"
	"go.idp.xyz/idp-bento-go/eventing"
	"go.idp.xyz/idp-bento-go/postgres/inbox"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// operationalPositionResumeConsumerName 是「运营余额或信用状况已上调」续办门在 inbox 键上的稳定名，与另几份登记续办门各占
// 一个名（理由见 OperatorRegistrationCompletedConsumer 的类型注释）。
const operationalPositionResumeConsumerName = "parcel-shipment/advance-acceptance-chain-on-operational-position-raised"

// OperationalPositionRaisedEventType 是本门认的事件类型：settlement-accounting 推进一个结算作用域的运营余额或信用状况、且头一回
// 立行或往上推时，与推进同一事务交出（客户预付款映射到结算账户就是最常见的那一笔）。它解开的是财务控制停在`余额未登记`、
// `信用状况未登记`上的等待。发布侧是 settlement-accounting 的 Outbox 交接适配器，两边各写各的字面；两串漂开撞
// dispatch.no_subscriber，由 cmd/parcel-dispatch 那条用发布侧真交接口入队、走生产路由表的用例揪红。
const OperationalPositionRaisedEventType eventing.EventType = "settlement-accounting.operational-position.raised"

// NewOperationalPositionRaisedConsumer 装配收「运营余额或信用状况已上调」的那一份登记续办门。重驱纪律与另几份相同：按租户取回
// `等待运营登记`的队列逐份再驱一拍，不认是哪个作用域——链重跑到财务控制那一步自会再问账，钱还不够就落业务限制、走授权
// 处置，与这封信无关。载荷与「结算账户已登记」同骨架（tenantId、registrationKind），译法共用。
func NewOperationalPositionRaisedConsumer(
	transactor bentoapp.Transactor,
	store *inbox.Store,
	queue ports.OperatorRegistrationQueue,
	advancer AcceptanceChainAdvancer,
	pageSize int,
) (*OperatorRegistrationCompletedConsumer, error) {
	return newRegistrationResumeConsumer(
		operationalPositionResumeConsumerName,
		OperationalPositionRaisedEventType,
		"advance acceptance chain on operational position raised",
		decodeOperatorRegistrationCompleted,
		transactor, store, queue, advancer, pageSize,
	)
}
