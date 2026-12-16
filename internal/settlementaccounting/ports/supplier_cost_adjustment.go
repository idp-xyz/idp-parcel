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

// SupplierCostAdjustmentStore 以（租户，版本）为键存取人工登记的预期成本。
//
// InsertSupplierCostAdjustment 撞键交回假——同一标识已经登过，是答案不是错误。WithdrawSupplierCostAdjustment 只在库里那
// 一笔还没撤、且没有审核应付依着它时落：应付已经形成的调整成本撤下，那笔应付就没有成本撑着了。两个写口都只在事务里写。
//
// LockSupplierCostAdjustment 读回一笔并把它锁到事务结束。撤下与「凭它通过审核」都先拿这把锁：两边排了队，后到的一边
// 读到的就是先到那一边提交之后的样子——撤下看得见刚形成的应付，审核看得见刚落的撤下。
//
// HasPayableOnSupplierCostAdjustment 答有没有审核应付依着这一版。StandingCustomsFee 答一个报关批次的报关费是不是已经有了。
// ListSupplierCostAdjustments 按登记时刻从新到旧交回，至多 limit 笔。
type SupplierCostAdjustmentStore interface {
	SupplierCostAdjustmentGuard
	FindSupplierCostAdjustment(ctx context.Context, tenant domain.TenantID, version domain.SupplierCostVersionID) (domain.SupplierCostAdjustment, bool, error)
	InsertSupplierCostAdjustment(ctx context.Context, tenant domain.TenantID, adjustment domain.SupplierCostAdjustment) (bool, error)
	WithdrawSupplierCostAdjustment(ctx context.Context, tenant domain.TenantID, adjustment domain.SupplierCostAdjustment) (SupplierCostAdjustmentWithdrawOutcome, error)
	HasPayableOnSupplierCostAdjustment(ctx context.Context, tenant domain.TenantID, version domain.SupplierCostVersionID) (bool, error)
	StandingCustomsFee(ctx context.Context, tenant domain.TenantID, declaration string) (StandingCustomsFee, error)
	ListSupplierCostAdjustments(ctx context.Context, tenant domain.TenantID, filter SupplierCostAdjustmentFilter, limit int) ([]domain.SupplierCostAdjustment, error)
}

// SupplierCostAdjustmentFilter 收窄查看口交回哪几笔；各格空着即不按它筛。Declarations 是指着这几个报关批次当中任一个的——关务页
// 拿一页批次来问哪几批的报关费已经有人登过。
type SupplierCostAdjustmentFilter struct {
	Parcel       string
	Supplier     string
	Declarations []string
}

// StandingCustomsFee 是一个报关批次此刻已有的报关费：按协议自动算出的预期成本在不在，没撤下的人工登记是哪一笔（没有为空串）。
type StandingCustomsFee struct {
	Evaluated bool
	Manual    string
}

// DeclaredParcelsView 按报关批次（申报单元）答它载着哪几件，由关务答；登记指着批次的费用时用它落到件上。
type DeclaredParcelsView interface {
	DeclaredParcels(ctx context.Context, tenant domain.TenantID, declaration string) ([]string, bool, error)
}

// SupplierCostAdjustmentGuard 是审核那一侧要的窄面：通过一行之前锁住它所凭的那笔调整成本，看它撤下没有。
type SupplierCostAdjustmentGuard interface {
	LockSupplierCostAdjustment(ctx context.Context, tenant domain.TenantID, version domain.SupplierCostVersionID) (domain.SupplierCostAdjustment, bool, error)
}
