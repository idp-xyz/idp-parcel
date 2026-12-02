package ports

import (
	"context"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// SupplierCostAdjustmentWithdrawOutcome 是撤下一笔调整成本的落库结果。
type SupplierCostAdjustmentWithdrawOutcome uint8

const (
	SupplierCostAdjustmentWithdrawOutcomeInvalid SupplierCostAdjustmentWithdrawOutcome = iota
	// SupplierCostAdjustmentWithdrawn：撤下了。
	SupplierCostAdjustmentWithdrawn
	// SupplierCostAdjustmentNotWithdrawable：库里那一笔不在可撤的样子上——已经有人撤过，或已经有审核应付依着它。
	SupplierCostAdjustmentNotWithdrawable
)

// SupplierCostAdjustmentStore 以（租户，版本）为键存取承运商调整成本。
//
// InsertSupplierCostAdjustment 撞键交回假——同一标识已经登过，是答案不是错误。WithdrawSupplierCostAdjustment 只在库里那
// 一笔还没撤、且没有审核应付依着它时落：应付已经形成的调整成本撤下，那笔应付就没有成本撑着了。两个写口都只在事务里写。
//
// HasPayableOnSupplierCostAdjustment 答有没有审核应付依着这一版。ListSupplierCostAdjustments 按登记时刻从新到旧交回，
// parcel 为空即本租户全部，至多 limit 笔。
type SupplierCostAdjustmentStore interface {
	FindSupplierCostAdjustment(ctx context.Context, tenant domain.TenantID, version domain.SupplierCostVersionID) (domain.SupplierCostAdjustment, bool, error)
	InsertSupplierCostAdjustment(ctx context.Context, tenant domain.TenantID, adjustment domain.SupplierCostAdjustment) (bool, error)
	WithdrawSupplierCostAdjustment(ctx context.Context, tenant domain.TenantID, adjustment domain.SupplierCostAdjustment) (SupplierCostAdjustmentWithdrawOutcome, error)
	HasPayableOnSupplierCostAdjustment(ctx context.Context, tenant domain.TenantID, version domain.SupplierCostVersionID) (bool, error)
	ListSupplierCostAdjustments(ctx context.Context, tenant domain.TenantID, parcel string, limit int) ([]domain.SupplierCostAdjustment, error)
}
