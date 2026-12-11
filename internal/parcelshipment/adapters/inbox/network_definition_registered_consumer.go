package psinbox

import (
	bentoapp "go.idp.xyz/idp-bento-go/application"
	"go.idp.xyz/idp-bento-go/eventing"
	"go.idp.xyz/idp-bento-go/postgres/inbox"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// networkDefinitionResumeConsumerName 是「网络定义已登记」续办门在 inbox 键上的稳定名，与另几份登记续办门各占一个名（理由见
// OperatorRegistrationCompletedConsumer 的类型注释）。
const networkDefinitionResumeConsumerName = "parcel-shipment/advance-acceptance-chain-on-network-definition-registration"

// NetworkDefinitionRegisteredEventType 是本门认的事件类型：network-routing 登记网点、运输连接、线路、服务区域、服务日历或
// 路线策略的一版时与版本行同一事务交出。它解开的是可达性判断停在网络定义还没登那一格的等待（`REACHABILITY_NETWORK_NOT_CONFIGURED`，
// 端口的`未配置`格）。发布侧是 network-routing 的 Outbox 交接适配器，两边各写各的字面；两串漂开撞 dispatch.no_subscriber，
// 由 cmd/parcel-dispatch 那条用发布侧真交接口入队、走生产路由表的用例揪红。
const NetworkDefinitionRegisteredEventType eventing.EventType = "network-routing.network-definition.registered"

// NewNetworkDefinitionRegisteredConsumer 装配收「网络定义已登记」的那一份登记续办门。重驱纪律与另几份完全相同：按租户取回
// `等待运营登记`的队列逐份再驱一拍，不认是哪一族、哪一版——链重跑到可达性那一步自会去问网络路由，这一版还不够（比如登了
// 网点、还没登路线策略）就再停一次，下一版登记再叫醒它。载荷契约与 party-commercial 那一份同骨架（tenantId、registrationKind），
// 译法共用。
func NewNetworkDefinitionRegisteredConsumer(
	transactor bentoapp.Transactor,
	store *inbox.Store,
	queue ports.OperatorRegistrationQueue,
	advancer AcceptanceChainAdvancer,
	pageSize int,
) (*OperatorRegistrationCompletedConsumer, error) {
	return newRegistrationResumeConsumer(
		networkDefinitionResumeConsumerName,
		NetworkDefinitionRegisteredEventType,
		"advance acceptance chain on network definition registration",
		decodeOperatorRegistrationCompleted,
		transactor, store, queue, advancer, pageSize,
	)
}
