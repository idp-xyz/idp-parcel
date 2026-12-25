package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
)

// TrackingSourceOverview 是一家轨迹源的现状：有没有有效时间规则、接没接连接器、几条轨迹等人判、最近一条几时收到。三本册子里登过
// 或报来过轨迹的都算一家源；源没有自己的登记册，它就是这几处共用的那一个词。
type TrackingSourceOverview struct {
	Source string
	// Rule 是此刻在用的有效时间规则；没登过即 nil，报来的轨迹逐条等人判。
	Rule *EffectiveTimeRuleRecord
	// Endpoint 是最新一次登记的连接器端点；没登过即 nil，轨迹靠手工录入。
	Endpoint *TrackingSourceEndpointRecord
	// Pending 是等人判的当前版有几条；OldestPendingAt 是其中最早一条的接收时刻，没有等着的即 nil。
	Pending         int64
	OldestPendingAt *time.Time
	// LastReceivedAt 是最近一条轨迹的接收时刻；一条都没有即 nil。
	LastReceivedAt *time.Time
}

// TrackingSourceRead 列一个租户的各家轨迹源，等人判的在前、等得最久的更前，其余按源的词排。条数与两个时刻只数看得见的货。
type TrackingSourceRead interface {
	ListTrackingSources(ctx context.Context, tenant domain.TenantID, customers customerscope.Visibility) ([]TrackingSourceOverview, error)
}
