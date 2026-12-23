package psinbox

import (
	bentoapp "go.idp.xyz/idp-bento-go/application"
	"go.idp.xyz/idp-bento-go/eventing"
	"go.idp.xyz/idp-bento-go/postgres/inbox"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// customsCatalogueResumeConsumerName 是「关务目录已登记」续办门在 inbox 键上的稳定名，与另几份登记续办门各占一个名（理由见
// OperatorRegistrationCompletedConsumer 的类型注释）。
const customsCatalogueResumeConsumerName = "parcel-shipment/advance-acceptance-chain-on-customs-catalogue-registration"

// CustomsCatalogueRegisteredEventType 是本门认的事件类型：customs-compliance 登记口岸或申报路径的一版时与版本行同一事务交出。
// 它解开的是可达性判断停在租户自己的关务目录没登齐那一格的等待（`REACHABILITY_CUSTOMS_NOT_CONFIGURED`）。两边各写各的字面，
// 由 cmd/parcel-dispatch 那条用发布侧真交接口入队、走生产路由表的用例揪红漂移。
const CustomsCatalogueRegisteredEventType eventing.EventType = "customs-compliance.customs-catalogue.registered"

// NewCustomsCatalogueRegisteredConsumer 装配收「关务目录已登记」的那一份登记续办门。重驱纪律与另几份完全相同：不认登的是口岸
// 还是路径，链重跑到可达性那一步自会再问；这一版还不够就再停一次，下一版登记再叫醒它。
func NewCustomsCatalogueRegisteredConsumer(
	transactor bentoapp.Transactor,
	store *inbox.Store,
	queue ports.OperatorRegistrationQueue,
	advancer AcceptanceChainAdvancer,
	pageSize int,
) (*OperatorRegistrationCompletedConsumer, error) {
	return newRegistrationResumeConsumer(
		customsCatalogueResumeConsumerName,
		CustomsCatalogueRegisteredEventType,
		"advance acceptance chain on customs catalogue registration",
		decodeOperatorRegistrationCompleted,
		transactor, store, queue, advancer, pageSize,
	)
}
