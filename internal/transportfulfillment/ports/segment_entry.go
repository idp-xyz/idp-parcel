package ports

import (
	"context"

	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
)

// SegmentEntry 是一件对象经交接进入一段时，那一版交接上的交出节点与去向。两格都可缺：末端段的交接常只记接收节点。
type SegmentEntry struct {
	Releasing    domain.NetworkNodeReference
	HasReleasing bool
	Onward       domain.NetworkNodeReference
	HasOnward    bool
}

// SegmentEntryView 按（段、对象）答这件对象是从哪个节点交进这一段、交出时声明往哪去（计价按 BUY 请求选卡时，拿它对上
// 路由上落在这一段里的那几腿）。取登记方声明进这一段的那一版交接里最后登的一份；找不到答 found=false，不猜。
type SegmentEntryView interface {
	LoadSegmentEntry(
		ctx context.Context,
		tenant domain.TenantID,
		segment domain.FulfillmentSegmentReference,
		object domain.CarriedObjectReference,
	) (SegmentEntry, bool, error)
}
