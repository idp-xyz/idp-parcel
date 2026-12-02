package ports

import (
	"context"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
)

// LabelParcelOwner 是面单经办寻址到的一件包裹，连同它所属委托的客户账户。Owned 为假即这件包裹在本租户没有所属的委托，
// Account 这时是零值——只看得见一部分客户的人看不见这样的件。
type LabelParcelOwner struct {
	Parcel  domain.DeclaredParcelID
	Account domain.CustomerAccountID
	Owned   bool
}

// LabelOperationTargetView 答面单经办各口指名的对象落在哪些客户账户上：一笔面单交易覆盖的各件、一张渠道交接清单上的各件、
// 或点名的几件。它只交回事实，看不看得见由调用方按操作者信封上的客户可见范围切（ADR-0385）——一笔交易、一张清单可以带着
// 几个客户的件，所以按件答，不把整笔归给其中一个客户。
//
// 交易或清单不在时交回空切片而不是 error：空与读不动是两件事。点名的包裹逐件都有一行，没有所属委托的那件 Owned 为假。
type LabelOperationTargetView interface {
	FindLabelTransactionParcelOwners(ctx context.Context, tenant domain.TenantID, transaction domain.LabelTransactionID) ([]LabelParcelOwner, error)
	FindLabelManifestParcelOwners(ctx context.Context, tenant domain.TenantID, manifest domain.LabelManifestID) ([]LabelParcelOwner, error)
	FindParcelOwners(ctx context.Context, tenant domain.TenantID, parcels []domain.DeclaredParcelID) ([]LabelParcelOwner, error)
}

// OperatorParcelTargetView 是操作者决定 Intake 按包裹、面单交易或交接清单寻址用的读面。
type OperatorParcelTargetView interface {
	CurrentAcceptedParcelTargetView
	LabelOperationTargetView
}

// LabelManifestListing 是查看口读回的一张渠道交接清单。Manifest 是整张（聚合不拆）；Visible 是读的人看得见的那些行，
// Partial 为真即清单上还有他看不见的件——定局带回的清单文件盖着整张，不交给只看得见一部分的人。
type LabelManifestListing struct {
	Manifest domain.LabelManifest
	Visible  []domain.LabelManifestEntry
	Partial  bool
}

// LabelDocumentVisibility 答一份面单文件或清单文件给不给这位读的人：文件盖着的每一件都落在他看得见的客户账户上才给。
// 不按客户账户收窄的作用域恒答给。摘要没有任何载荷记录或清单指着时答不给，与本体不在同答。
type LabelDocumentVisibility interface {
	LabelDocumentVisible(ctx context.Context, scope domain.ShipmentReadScope, digest domain.LabelDocumentDigest) (bool, error)
}
