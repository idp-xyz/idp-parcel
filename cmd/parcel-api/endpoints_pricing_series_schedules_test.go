package main

import (
	"context"

	pricingapp "go.idp.xyz/idp-parcel/internal/parcelpricing/application"
)

func init() {
	registerUnwired(pricingSeriesScheduleWiring{registrar: unwiredSeriesSchedules{}})
}

// unwiredSeriesSchedules 只给装配测试用，答法同 unwired_orchestration.go 里的各占位。
type unwiredSeriesSchedules struct{}

func (unwiredSeriesSchedules) Handle(context.Context, pricingapp.RegisterSeriesPublicationScheduleCommand) (pricingapp.RegisterSeriesPublicationScheduleResult, error) {
	return pricingapp.RegisterSeriesPublicationScheduleResult{}, errOrchestrationNotWired
}
