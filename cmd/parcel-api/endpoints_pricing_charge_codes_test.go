package main

import (
	"context"

	pricingapp "go.idp.xyz/idp-parcel/internal/parcelpricing/application"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
)

func init() {
	registerUnwired(pricingChargeCodeWiring{registrar: unwiredChargeCodes{}, list: unwiredChargeCodeList{}})
}

// unwiredChargeCodes 只给装配测试用，答法同 unwired_orchestration.go 里的各占位。
type unwiredChargeCodes struct{}

func (unwiredChargeCodes) Handle(context.Context, pricingapp.RegisterChargeCodeCommand) (pricingapp.RegisterChargeCodeResult, error) {
	return pricingapp.RegisterChargeCodeResult{}, errOrchestrationNotWired
}

// unwiredChargeCodeList 是列出口的占位：同名方法收的参数不同，另起一个类型。
type unwiredChargeCodeList struct{}

func (unwiredChargeCodeList) Handle(context.Context, domain.TenantID) ([]pricingapp.ChargeCodeListing, error) {
	return nil, errOrchestrationNotWired
}
