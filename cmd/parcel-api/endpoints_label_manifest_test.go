package main

import (
	"context"

	shipmentapp "go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	shipmentdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	shipmentports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

func init() {
	registerUnwired(labelManifestWiring{
		manifests:     unwiredLabelManifestOperations{},
		manifestViews: unwiredLabelManifests{},
	})
}

// unwiredLabelManifestOperations 是渠道交接清单各写口的占位：装配测试用它证每一行都接到了处理器、且未配置 Intake 拒在
// 编排之前。
type unwiredLabelManifestOperations struct{}

func (unwiredLabelManifestOperations) Establish(context.Context, shipmentapp.EstablishLabelManifestCommand) (shipmentapp.LabelManifestResult, error) {
	return shipmentapp.LabelManifestResult{}, errOrchestrationNotWired
}

func (unwiredLabelManifestOperations) Dispatch(context.Context, shipmentapp.LabelManifestStepCommand) (shipmentapp.LabelManifestDispatchResult, error) {
	return shipmentapp.LabelManifestDispatchResult{}, errOrchestrationNotWired
}

func (unwiredLabelManifestOperations) RecordResult(context.Context, shipmentapp.RecordLabelManifestResultCommand) (shipmentapp.LabelManifestResult, error) {
	return shipmentapp.LabelManifestResult{}, errOrchestrationNotWired
}

// unwiredLabelManifests 是清单查看口的读占位；读不回交回稳定错误而不是空册。
type unwiredLabelManifests struct{}

func (unwiredLabelManifests) List(context.Context, shipmentdomain.ShipmentReadScope, int) ([]shipmentports.LabelManifestListing, error) {
	return nil, errOrchestrationNotWired
}
