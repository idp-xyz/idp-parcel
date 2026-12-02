package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/outbound"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
)

// 本文件是拉取节拍要的两本册：轨迹源端点登记册（domain.TrackingSourceEndpoint），与「哪份凭证此刻该问、上次问到哪」的
// 拉取册。素材拉回来之后交给收编执行器，那一侧的端口在 external_tracking_fact.go。

// TrackingSourceEndpointRecord 是登记册上的一条：端点本体加登记时刻。只增修订：同一个源再登一条即新修订，旧的留着。
type TrackingSourceEndpointRecord struct {
	Endpoint     domain.TrackingSourceEndpoint
	Revision     int64
	RegisteredAt time.Time
}

// TrackingSourceEndpointRegistry 存取轨迹源端点。
//
// Register 只在事务里写，交回这一笔落成的修订号。ListCurrent 列一个租户每个源的最新修订，给查阅口；ListEveryCurrent 跨
// 租户列，只给拉取节拍——节拍不属于任何一个租户，它替每个登了端点的租户各问各的。
type TrackingSourceEndpointRegistry interface {
	Register(ctx context.Context, endpoint domain.TrackingSourceEndpoint, registeredAt time.Time) (int64, error)
	ListCurrent(ctx context.Context, tenant domain.TenantID) ([]TrackingSourceEndpointRecord, error)
	ListEveryCurrent(ctx context.Context) ([]TrackingSourceEndpointRecord, error)
}

// TrackingPullRecord 是对一份凭证问过一次的记录：什么时候问的、那一次调用落在哪一格、交回了几条素材。一份凭证在一个源上
// 只留最近一次——它是节拍自己的进度，不是事实，覆盖写。
type TrackingPullRecord struct {
	Tenant      domain.TenantID
	Source      domain.TrackingSourceReference
	Credential  domain.ExternalCarrierCredentialReference
	PulledAt    time.Time
	Disposition outbound.Disposition
	Materials   int
}

// TrackingPullLedger 答「这个源此刻该问哪几份凭证」，并记下问过。
//
// DueCredentials 取外部承运凭证登记册上满足全部条件的当前版：分配方是端点指名的那一个、标识的是载运对象、此刻适用、适用
// 起点还在拉取期之内、且在这个源上没问过或上次问是一个拉取间隔之前；久没问的在前，至多一拍上限那么多份。它读的是凭证
// 登记册本身，不另存一份「待问清单」——凭证被作废、失效、替代之后下一拍自然不再出现。
//
// RecordPull 只在事务里写。哪一格都记：`答案未确定`之后同样要等一个间隔再问，不在下一拍立刻重拉。
type TrackingPullLedger interface {
	DueCredentials(
		ctx context.Context,
		endpoint domain.TrackingSourceEndpoint,
		now time.Time,
	) ([]domain.ExternalCarrierCredentialReference, error)
	RecordPull(ctx context.Context, record TrackingPullRecord) error
}
