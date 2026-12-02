package main

import (
	"context"

	shipmenthttp "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/http"
	shipmentdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	shipmentports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

func init() {
	registerUnwired(labelTransactionOperationsWiring{
		labelTransactions: unwiredLabelTransactionOperations{},
		labelDocuments:    unwiredLabelDocuments{},
		// 面单文件给不给读的人：占位恒答给，读不回的稳定错误由 unwiredLabelDocuments 那一只交回。
		labelDocumentVisibility: unwiredLabelDocumentVisibility{},
		labelChannel:            unwiredLabelChannelOperations{},
		labelChannelEndpoints:   unwiredLabelChannelEndpoints{},

		channelSelectionSourcing:  unwiredChannelSelectionSourcings{},
		channelSelectionSourcings: unwiredChannelSelectionSourcings{},
	})
}

// unwiredChannelSelectionSourcings 是渠道择优取数登记的登记与查看两口的占位：装配测试用它证每一行都接到了处理器、且未配置
// Intake 拒在写口之前。读口读不回交回稳定错误而不是空册。
type unwiredChannelSelectionSourcings struct{}

func (unwiredChannelSelectionSourcings) RegisterChannelSelectionSourcing(context.Context, shipmenthttp.ChannelSelectionSourcingRegistrationCommand) (shipmentports.ChannelSelectionSourcingRecord, error) {
	return shipmentports.ChannelSelectionSourcingRecord{}, errOrchestrationNotWired
}

func (unwiredChannelSelectionSourcings) ListCurrent(context.Context, shipmentdomain.TenantID) ([]shipmentports.ChannelSelectionSourcingRecord, error) {
	return nil, errOrchestrationNotWired
}

type unwiredLabelDocumentVisibility struct{}

func (unwiredLabelDocumentVisibility) LabelDocumentVisible(context.Context, shipmentdomain.ShipmentReadScope, shipmentdomain.LabelDocumentDigest) (bool, error) {
	return true, nil
}
