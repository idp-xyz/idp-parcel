package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// ParcelSupplier 是承运或办理过一件包裹的一家供应商，照它当时凭的那一版协议分行：前后用过两版协议就是两行。
type ParcelSupplier struct {
	Supplier    string
	Agreement   string
	LegalEntity string
	// Services 是它为这件包裹做过的各次服务，先做的在前。
	Services []ParcelSupplierService
	// Costs 是它为这件包裹收的钱：照价卡算出来的成本，加上凭原件登的补收与费用。那一次服务还没算出成本的不在其中。
	Costs []ParcelSupplierCost
}

// ParcelSupplierService 是一次服务。Reason 是它因为什么收费（发生项上的词），只用来认出是运输还是报关。
type ParcelSupplierService struct {
	Reason string
	Scope  string
	At     time.Time
}

// ParcelSupplierCost 是一笔成本。Parcels 是这笔钱一共管几件包裹，大于一就是按整批计的、没有分到件。
type ParcelSupplierCost struct {
	Source      string
	FeeItem     string
	Currency    string
	AmountMinor int64
	Parcels     int
}

// ParcelSupplierView 答一件包裹经过哪几家供应商的手。凭的是收费发生项：谁、凭哪一版协议、在哪个责任法人名下做了这一次。
type ParcelSupplierView interface {
	SuppliersOfParcel(ctx context.Context, tenant domain.TenantID, parcel domain.ParcelReference) ([]ParcelSupplier, error)
}
