package ports

import (
	"context"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

// PartyAccountingReference 是一个业务参与方的名称与它在某个外部系统里作客户、作供应商各是什么编码。登记时没分客户与供应商的
// 编码两边都答它。没登的那一边留空。
type PartyAccountingReference struct {
	Name         string
	CustomerCode string
	SupplierCode string
}

// PartyAccountingReferences 按参与方号一次读许多家。system 空即只要名称。
type PartyAccountingReferences interface {
	PartyAccountingReferences(ctx context.Context, tenant domain.TenantID, system string, parties []string) (map[string]PartyAccountingReference, error)
}
