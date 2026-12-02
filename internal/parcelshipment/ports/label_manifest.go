package ports

import (
	"context"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/platform/outbound"
)

// LabelManifestOccupation 说一张面单已经列在哪张清单上。
type LabelManifestOccupation struct {
	Transaction domain.LabelTransactionID
	Parcel      domain.DeclaredParcelID
	Manifest    domain.LabelManifestID
}

// LabelManifestRepository 以（租户，清单标识）为键存取渠道交接清单。
//
// Insert 撞键交回假——同一标识已经建过，是答案不是错误。Save 把清单从 from 那一格推到它此刻的状态：清单的每一步都换
// 状态，所以「库里还停在 from」就是乐观锁，别人先走了一步即交回假、什么也不写。Insert 与 Save 都只在事务里写。
//
// LockChannelAccount 在当前事务里按（租户，渠道账号）取一把锁，事务结束即放。建立一张清单是「查占用、再插入」，两笔
// 并发的建立各自查到「没被占」就会把同一张面单列进两张清单；先取这把锁，同一个账号下的建立排成一队。
//
// ListOccupied 在给定的面单里挑出已经列在别的清单上的：`已拒绝`的清单不算（它列的面单已经放出来）。
// List 按建立时刻从新到旧交回本租户的清单，至多 limit 张。
type LabelManifestRepository interface {
	FindByID(ctx context.Context, tenant domain.TenantID, id domain.LabelManifestID) (domain.LabelManifest, bool, error)
	LockChannelAccount(ctx context.Context, tenant domain.TenantID, account domain.ChannelAccountReference) error
	Insert(ctx context.Context, manifest domain.LabelManifest) (bool, error)
	Save(ctx context.Context, manifest domain.LabelManifest, from domain.LabelManifestState) (bool, error)
	ListOccupied(ctx context.Context, tenant domain.TenantID, entries []domain.LabelManifestEntry) ([]LabelManifestOccupation, error)
	List(ctx context.Context, scope domain.ShipmentReadScope, limit int) ([]LabelManifestListing, error)
}

// LabelManifestRequest 是把一张清单交给渠道的出向请求。Configuration 与 Settings 取自清单那个渠道账号的渠道端点；
// Identifiers 是清单上各张面单的渠道面单号，次序同清单。日期与地址原样带——哪些格必填、怎么写由那家适配器判。
//
// 幂等锚取清单标识（ADR-0090：不新造传输层的键）。
type LabelManifestRequest struct {
	Tenant          domain.TenantID
	Manifest        domain.LabelManifestID
	Configuration   outbound.ChannelConfiguration
	Settings        map[string]string
	HandoverDate    string
	EntryPostalCode string
	Origin          domain.LabelManifestOrigin
	Identifiers     []string
}

// LabelManifestOutcome 是那一次调用的结果。Outcome 的纪律同 LabelSubmissionOutcome：由适配器判，不从状态码推。受理时
// ChannelReference 是渠道给的清单号，Document 是清单文件（Content 为空即渠道没交回文件）。
type LabelManifestOutcome struct {
	Outcome          outbound.Outcome
	ChannelReference string
	Document         LabelDocument
}

// LabelChannelManifester 是把清单交给渠道的出向口。不是每家渠道都有：适配器实现了它，这家渠道才有清单；没实现的由编排
// 答「该渠道无清单口」，操作员在渠道门户办完之后走录入口记下。
//
// 处置格与 LabelChannelGateway 同一套纪律：线路上的一切落进处置，error 只留给调用方的错。
type LabelChannelManifester interface {
	SubmitManifest(ctx context.Context, request LabelManifestRequest) (LabelManifestOutcome, error)
}

// LabelManifestReadiness 是适配器在发起之前能自查的那一半：凭据变量有没有值、这家渠道的清单要的格齐不齐。实现了它的
// 适配器，出向编排在改清单状态之前先问一次；列出缺口即按未配置答，不发起调用、不动清单。
type LabelManifestReadiness interface {
	MissingManifestConfiguration(request LabelManifestRequest) []string
}
