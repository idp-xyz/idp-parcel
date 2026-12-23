package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// UndecidedRequestPages 是「久等不决的委托」（GET /undecided-shipment-requests）的声明，与各委托队列同形：缺省提交时刻正序，先停的先办。
var UndecidedRequestPages = cataloguepage.MustCatalogue(shipmentRequestQueueSpec("undecided-shipment-requests"))

// UndecidedRequestRecord 是一份提交了很久仍没有受理决定的委托。WaitingOn 是任务上记下的等谁；零值即没有人在被等——消费门停了，或
// 复核已录完成而链没有接着走，要人点「重新受理」。WaitingSince 与 StalledAcceptanceRecord 同一个起点。
type UndecidedRequestRecord struct {
	ShipmentRequestSummaryRecord
	WaitingOn                   domain.ResumePath
	WaitingSince                time.Time
	HasAttempt                  bool
	LastAttemptReason           string
	LastAttemptSettlementReason string
	LastAttemptedAt             time.Time
}

// UndecidedRequestQueue 列作用域内等待起点早于 waitingBefore、仍停在`已提交`的委托，不论在等谁。waitingBefore 由编排按产品常量算
// （application.UndecidedRequestGrace），读口只比较。
type UndecidedRequestQueue interface {
	ListUndecidedRequests(
		ctx context.Context,
		scope domain.ShipmentReadScope,
		waitingBefore time.Time,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[UndecidedRequestRecord], error)
}
