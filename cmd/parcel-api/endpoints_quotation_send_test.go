package main

import (
	"context"
	"time"

	commercialapp "go.idp.xyz/idp-parcel/internal/partycommercial/application"
	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

func init() {
	registerUnwired(quotationSendWiring{
		send:    unwiredQuotationSend{},
		query:   unwiredQuotationSendQuery{},
		reading: unwiredQuotationReading{},
		reply:   unwiredQuotationReply{},
		void:    unwiredQuotationVoid{},
		rule:    unwiredQuotationRequirement{},
		export:  unwiredQuotationExport{},
	})
}

type unwiredQuotationSend struct{}

func (unwiredQuotationSend) Handle(context.Context, commercialapp.SendQuotationCommand) (commercialapp.SendQuotationResult, error) {
	return commercialapp.SendQuotationResult{}, errOrchestrationNotWired
}

type unwiredQuotationSendQuery struct{}

func (unwiredQuotationSendQuery) List(context.Context, domain.TenantID, int, cataloguepage.Query, time.Time) (commercialapp.QuotationSendList, error) {
	return commercialapp.QuotationSendList{}, errOrchestrationNotWired
}

type unwiredQuotationReply struct{}

func (unwiredQuotationReply) Handle(context.Context, commercialapp.RecordQuotationReplyCommand) (commercialapp.RecordQuotationReplyResult, error) {
	return commercialapp.RecordQuotationReplyResult{}, errOrchestrationNotWired
}

type unwiredQuotationVoid struct{}

func (unwiredQuotationVoid) Handle(context.Context, commercialapp.VoidQuotationCommand) (commercialapp.VoidQuotationResult, error) {
	return commercialapp.VoidQuotationResult{}, errOrchestrationNotWired
}

type unwiredQuotationRequirement struct{}

func (unwiredQuotationRequirement) Handle(context.Context, domain.TenantID, bool) (commercialapp.QuotationPublicationRequirementOutcome, error) {
	return 0, errOrchestrationNotWired
}

type unwiredQuotationReading struct{}

func (unwiredQuotationReading) Get(context.Context, domain.TenantID, domain.QuotationID, time.Time) (commercialapp.QuotationReadingDetail, error) {
	return commercialapp.QuotationReadingDetail{}, errOrchestrationNotWired
}

type unwiredQuotationExport struct{}

func (unwiredQuotationExport) Handle(context.Context, domain.TenantID, domain.QuotationID, *time.Location) (commercialapp.ExportQuotationResult, error) {
	return commercialapp.ExportQuotationResult{}, errOrchestrationNotWired
}
