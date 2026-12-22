package ports

import (
	"context"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// SettlementParameterRow 是结算参数册上的一行，或一件停着的计费。Register 取在线登记口与受控批量口共用的册名（CLI 命令名）；
// 停着的计费那几行是 billing-stall。Fields 按列名原样读出、值一律成串，空格不出现；这是管理台「结算参数」页的查阅面，
// 不进任何编排。
type SettlementParameterRow struct {
	Register string
	Fields   map[string]string
}

// SettlementParameterRead 读一个租户在各本结算参数册上登了什么，连同还停着、没续办出来的计费。
type SettlementParameterRead interface {
	ListSettlementParameters(ctx context.Context, tenant domain.TenantID, visible domain.CustomerVisibility) ([]SettlementParameterRow, error)
}
