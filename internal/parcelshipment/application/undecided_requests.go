package application

import (
	"context"
	"errors"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// UndecidedRequestGrace 是一份委托提交之后多久还没有受理决定，就列进停滞清单。
//
// 它是产品策略，随产品发布，不是租户取值：受理判断本身几秒就有结果，停下来的都在等一个人。一天够那个人当班看见自己那支队列；过了
// 一天还停着，就是没人在办，或者办的人不知道轮到自己。各等待态自己的队列照旧一进来就列，不受它影响。
const UndecidedRequestGrace = 24 * time.Hour

// ListUndecidedRequestsHandler 列久等不决的委托：截止时刻由本编排按 UndecidedRequestGrace 与钟算出，读口只比较。
type ListUndecidedRequestsHandler struct {
	queue ports.UndecidedRequestQueue
	clock ports.Clock
}

func NewListUndecidedRequestsHandler(queue ports.UndecidedRequestQueue, clock ports.Clock) (*ListUndecidedRequestsHandler, error) {
	if queue == nil || clock == nil {
		return nil, errors.New("parcel shipment: undecided request listing needs a queue and a clock")
	}
	return &ListUndecidedRequestsHandler{queue: queue, clock: clock}, nil
}

func (handler *ListUndecidedRequestsHandler) ListUndecidedRequests(
	ctx context.Context,
	scope domain.ShipmentReadScope,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.UndecidedRequestRecord], error) {
	return handler.queue.ListUndecidedRequests(ctx, scope, handler.clock.Now().Add(-UndecidedRequestGrace), limit, query)
}
