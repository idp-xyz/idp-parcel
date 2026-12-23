package application

import (
	"context"
	"fmt"
	"time"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// 发出记录的列表与再导出。状态在读的时候派生，不另存；送达不在这里记。
// 再导出按记录上的摘要重新投影，不插行。

const quotationDeliveryNote = "送达不在这里记。"

// QueryQuotationSendsHandler 列出发出记录。单条的读法归 ReadQuotationHandler。
type QueryQuotationSendsHandler struct {
	store     ports.QuotationSendStore
	withdrawn ports.WithdrawnQuotedDrafts
}

func NewQueryQuotationSendsHandler(store ports.QuotationSendStore, withdrawn ports.WithdrawnQuotedDrafts) (*QueryQuotationSendsHandler, error) {
	if store == nil || withdrawn == nil {
		return nil, fmt.Errorf("party commercial: quotation list needs the send store and the withdrawn draft reader")
	}
	return &QueryQuotationSendsHandler{store: store, withdrawn: withdrawn}, nil
}

// QuotationSendList 是一页发出记录与各状态的条数。
type QuotationSendList struct {
	cataloguepage.Result[ports.QuotationSendRow]
	DeliveryNote string
}

func (handler *QueryQuotationSendsHandler) List(
	ctx context.Context,
	tenant domain.TenantID,
	limit int,
	query cataloguepage.Query,
	now time.Time,
) (QuotationSendList, error) {
	if tenant.String() == "" || limit <= 0 || now.IsZero() {
		return QuotationSendList{}, fmt.Errorf("party commercial: quotation list needs a tenant, a positive limit and the server time")
	}
	withdrawn, err := handler.withdrawn.ListWithdrawnQuotedDrafts(ctx, tenant)
	if err != nil {
		return QuotationSendList{}, err
	}
	page, err := handler.store.ListQuotationSends(ctx, tenant, ports.QuotationSendListing{
		Now: now, WithdrawnDrafts: withdrawn, Limit: limit, Page: query,
	})
	if err != nil {
		return QuotationSendList{}, err
	}
	return QuotationSendList{Result: page, DeliveryNote: quotationDeliveryNote}, nil
}

// ExportQuotationOutcome 是再导出的结论。READY 才有文件。任何一格都不插行。
type ExportQuotationOutcome uint8

const (
	ExportQuotationOutcomeInvalid ExportQuotationOutcome = iota
	QuotationExportReady
	QuotationExportNotFound
	QuotationExportContentChanged
	QuotationExportNotRepresentable
)

func (outcome ExportQuotationOutcome) String() string {
	switch outcome {
	case QuotationExportReady:
		return "READY"
	case QuotationExportNotFound:
		return "NOT_FOUND"
	case QuotationExportContentChanged:
		return "CONTENT_CHANGED"
	case QuotationExportNotRepresentable:
		return "NOT_REPRESENTABLE"
	default:
		return ""
	}
}

// ExportQuotationResult 是再导出的文件或业务结论。
type ExportQuotationResult struct {
	Outcome    ExportQuotationOutcome
	Conclusion string
	Body       []byte
	MediaType  string
	FileName   string
}

// ExportQuotationHandler 按发出记录上的摘要重新投影对客价格表。已作废的仍能下载留底，封面与文件名都写明作废，免得被当成有效的发给客户。
type ExportQuotationHandler struct {
	store  ports.QuotationSendStore
	voids  ports.QuotationVoidStore
	prices ports.QuotedPriceReader
}

func NewExportQuotationHandler(store ports.QuotationSendStore, voids ports.QuotationVoidStore, prices ports.QuotedPriceReader) (*ExportQuotationHandler, error) {
	if store == nil || voids == nil || prices == nil {
		return nil, fmt.Errorf("party commercial: quotation export needs the send store, the void store and the price reader")
	}
	return &ExportQuotationHandler{store: store, voids: voids, prices: prices}, nil
}

func (handler *ExportQuotationHandler) Handle(
	ctx context.Context,
	tenant domain.TenantID,
	id domain.QuotationID,
	zone *time.Location,
) (ExportQuotationResult, error) {
	var none ExportQuotationResult
	if tenant.String() == "" || id.String() == "" || zone == nil {
		return none, fmt.Errorf("party commercial: quotation export needs a tenant, an id and a time zone")
	}
	send, found, err := handler.store.GetQuotationSend(ctx, tenant, id)
	if err != nil {
		return none, err
	}
	if !found {
		return ExportQuotationResult{Outcome: QuotationExportNotFound, Conclusion: "没有这一条发出记录"}, nil
	}
	fact, err := handler.prices.ReadQuotedPrice(ctx, ports.QuotedPriceQuery{
		Tenant: tenant, Lane: send.Lane(), PlanID: send.PlanID(), PlanVersion: send.PlanVersion(),
	})
	if err != nil {
		return none, err
	}
	if !fact.Found || fact.ContentDigest != send.ContentDigest() || fact.Canonicalization != send.Canonicalization() {
		return ExportQuotationResult{Outcome: QuotationExportContentChanged, Conclusion: "所引价格内容已变，不能按发出记录上的摘要再导出"}, nil
	}
	if fact.GapWhere != "" || len(fact.Workbook) == 0 {
		conclusion := fact.GapConclusion
		if conclusion == "" {
			conclusion = "这份价格内容表达不成对客价格表"
		}
		return ExportQuotationResult{Outcome: QuotationExportNotRepresentable, Conclusion: conclusion}, nil
	}
	void, _, err := handler.voids.GetQuotationVoid(ctx, tenant, id)
	if err != nil {
		return none, err
	}
	file, fileName, err := customerRateSheet(send, void.VoidedAt(), fact.Workbook, zone)
	if err != nil {
		return none, err
	}
	media := fact.MediaType
	if media == "" {
		media = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
	}
	return ExportQuotationResult{
		Outcome: QuotationExportReady, Conclusion: quotationDeliveryNote,
		Body: file, MediaType: media, FileName: fileName,
	}, nil
}
