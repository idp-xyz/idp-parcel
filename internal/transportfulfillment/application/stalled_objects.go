package application

import (
	"context"
	"errors"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// CarrierSilenceGrace 是货交给承运商之后，多久没有任何动静就列进运单页「停在路上」一队。
//
// 它是产品策略，随产品发布，不是租户取值：动静包括下一次交接、承运商轨迹与段上的移动事实，来一条就重新起算，所以它问的不是「该不该到
// 了」（那是计划与时效的事），而是「还有没有人知道货在哪」。三天是跨境小包行业查件的通行起点：空运干线两三天内必有到港或清关的轨迹，
// 末端派送也按天有扫描；更短会把正常的周末与中转列进来，更长就晚于客户自己来问。
const CarrierSilenceGrace = 72 * time.Hour

// ListStalledObjectsHandler 列停在路上的货：两个截止时刻由本编排按常量与钟算出，读口只比较。
type ListStalledObjectsHandler struct {
	queue ports.StalledObjectQueue
	clock ports.Clock
}

func NewListStalledObjectsHandler(queue ports.StalledObjectQueue, clock ports.Clock) (*ListStalledObjectsHandler, error) {
	if queue == nil || clock == nil {
		return nil, errors.New("transport fulfillment: stalled object listing needs a queue and a clock")
	}
	return &ListStalledObjectsHandler{queue: queue, clock: clock}, nil
}

func (handler *ListStalledObjectsHandler) ListStalledObjects(
	ctx context.Context,
	tenant domain.TenantID, customers customerscope.Visibility,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.StalledObjectRow], error) {
	now := handler.clock.Now()
	return handler.queue.ListStalledObjects(ctx, tenant, customers,
		ports.StalledObjectCutoffs{Now: now, SilentBefore: now.Add(-CarrierSilenceGrace)}, limit, query)
}
