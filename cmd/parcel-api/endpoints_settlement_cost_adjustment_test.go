package main

import (
	"context"

	saapplication "go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

func init() {
	registerUnwired(settlementCostAdjustmentWiring{
		costAdjuster:    unwiredSupplierCostAdjustments{},
		costAdjustments: unwiredSupplierCostAdjustments{},
	})
}

// unwiredSupplierCostAdjustments 是承运商调整成本登记、撤下与查看各口的占位：装配测试用它证每一行都接到了处理器、且未配置 Intake 拒在
// 编排之前。读口读不回交回稳定错误而不是空册。
type unwiredSupplierCostAdjustments struct{}

func (unwiredSupplierCostAdjustments) RegisterSupplierCostAdjustment(context.Context, saapplication.RegisterSupplierCostAdjustmentCommand) (saapplication.SupplierCostAdjustmentResult, error) {
	return saapplication.SupplierCostAdjustmentResult{}, errOrchestrationNotWired
}

func (unwiredSupplierCostAdjustments) WithdrawSupplierCostAdjustment(context.Context, saapplication.WithdrawSupplierCostAdjustmentCommand) (saapplication.SupplierCostAdjustmentResult, error) {
	return saapplication.SupplierCostAdjustmentResult{}, errOrchestrationNotWired
}

func (unwiredSupplierCostAdjustments) ListSupplierCostAdjustments(context.Context, sadomain.TenantID, string, string, int) ([]sadomain.SupplierCostAdjustment, error) {
	return nil, errOrchestrationNotWired
}
