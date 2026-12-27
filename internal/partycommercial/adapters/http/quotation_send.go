package commercialhttp

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"time"

	"go.idp.xyz/idp-parcel/internal/partycommercial/application"
	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// 报价发出的在线口。写面与参与方登记写面同一张面。载荷不收租户、发出人、时刻或报价号：
// 租户与发出人取认证信封，时刻取服务端时钟，报价号由服务端签发。
// 列表的状态与详情一样在读的时候派生。送达不在这里记。再下载是读，不新增记录。

type QuotationSendIntake interface {
	IntakeQuotationSend(ctx context.Context, request *http.Request, now time.Time) (application.SendQuotationCommand, error)
}

var _ QuotationSendIntake = (*OperatorRegistryIntake)(nil)

type quotationSendDocument struct {
	TenantID            json.RawMessage `json:"tenantId"`
	Sender              json.RawMessage `json:"sender"`
	SentAt              json.RawMessage `json:"sentAt"`
	QuotationID         json.RawMessage `json:"quotationId"`
	Lane                string          `json:"lane"`
	PlanID              string          `json:"planId"`
	PlanVersion         string          `json:"planVersion"`
	ContentDigest       string          `json:"contentDigest"`
	CounterpartyPartyID string          `json:"counterpartyPartyId"`
	LegalEntityID       string          `json:"legalEntityId"`
	ValidFrom           *string         `json:"validFrom"`
	ValidUntil          *string         `json:"validUntil"`
	Terms               string          `json:"terms"`
	Route               string          `json:"route"`
}

func (intake *OperatorRegistryIntake) IntakeQuotationSend(ctx context.Context, request *http.Request, now time.Time) (application.SendQuotationCommand, error) {
	var none application.SendQuotationCommand
	operator, err := intake.authenticate(ctx, request)
	if err != nil {
		return none, err
	}
	document, err := decodeClosedDocument[quotationSendDocument](request)
	if err != nil {
		return none, err
	}
	if err := refuseSelfReportedTenant(document.TenantID); err != nil {
		return none, err
	}
	if err := refuseSelfReportedField(document.Sender, "sender"); err != nil {
		return none, err
	}
	if err := refuseSelfReportedField(document.SentAt, "sentAt"); err != nil {
		return none, err
	}
	if err := refuseSelfReportedField(document.QuotationID, "quotationId"); err != nil {
		return none, err
	}
	lane, known := domain.QuotationPriceLaneNamed(document.Lane)
	if !known {
		return none, fmt.Errorf("%w: lane must be APPROVED_DRAFT or REGISTERED_PRICE_CARD", ErrMalformedRequest)
	}
	counterparty, err := domain.NewPartyID(document.CounterpartyPartyID)
	if err != nil {
		return none, fmt.Errorf("%w: %v", ErrMalformedRequest, err)
	}
	legalEntity, err := domain.NewLegalEntityReference(document.LegalEntityID)
	if err != nil {
		return none, fmt.Errorf("%w: %v", ErrMalformedRequest, err)
	}
	startsAt, err := optionalClock(document.ValidFrom, "validFrom")
	if err != nil {
		return none, err
	}
	endsAt, err := optionalClock(document.ValidUntil, "validUntil")
	if err != nil {
		return none, err
	}
	if document.PlanID == "" || document.PlanVersion == "" || document.ContentDigest == "" {
		return none, fmt.Errorf("%w: planId, planVersion and contentDigest are required", ErrMalformedRequest)
	}
	if now.IsZero() {
		return none, fmt.Errorf("party commercial http: quotation send clock is unset")
	}
	return application.SendQuotationCommand{
		Tenant: operator.Tenant, Sender: operator.Operator.Reference(), SentAt: now.UTC(),
		Lane: lane, PlanID: document.PlanID, PlanVersion: document.PlanVersion, ContentDigest: document.ContentDigest,
		Counterparty: counterparty, LegalEntity: legalEntity,
		StartsAt: startsAt, EndsAt: endsAt, Terms: document.Terms, Route: document.Route,
	}, nil
}

func refuseSelfReportedField(raw json.RawMessage, name string) error {
	if len(raw) == 0 {
		return nil
	}
	return fmt.Errorf("%w: %s must not be carried in the payload", ErrMalformedRequest, name)
}

func optionalClock(raw *string, name string) (time.Time, error) {
	if raw == nil || *raw == "" {
		return time.Time{}, nil
	}
	at, err := time.Parse(time.RFC3339, *raw)
	if err != nil {
		return time.Time{}, fmt.Errorf("%w: %s must be RFC3339", ErrMalformedRequest, name)
	}
	return at.UTC(), nil
}

type QuotationSender interface {
	Handle(context.Context, application.SendQuotationCommand) (application.SendQuotationResult, error)
}

var _ QuotationSender = (*application.SendQuotationHandler)(nil)

func NewSendQuotationEndpoint(intake QuotationSendIntake, sender QuotationSender, now func() time.Time) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodPost {
			response.Header().Set("Allow", http.MethodPost)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		if now == nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		command, err := intake.IntakeQuotationSend(request.Context(), request, now())
		if err != nil {
			writeRegistrationIntakeProblem(response, err)
			return
		}
		result, err := sender.Handle(request.Context(), command)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		writeQuotationSendAnswer(response, result)
	})
}

func writeQuotationSendAnswer(response http.ResponseWriter, result application.SendQuotationResult) {
	if result.Outcome.String() == "" {
		writeProblem(response, http.StatusInternalServerError, codeUnnamedOutcome)
		return
	}
	status := http.StatusOK
	if result.Outcome == application.QuotationSent {
		status = http.StatusCreated
	}
	body := quotationSendAnswer{
		Outcome: result.Outcome.String(), Conclusion: result.Conclusion, DeliveryRecorded: false,
	}
	if result.Send.ID().String() != "" {
		body.QuotationID = result.Send.ID().String()
		body.SentAt = rfc3339(result.Send.SentAt())
		body.Lane = result.Send.Lane().String()
		body.PlanID = result.Send.PlanID()
		body.PlanVersion = result.Send.PlanVersion()
		body.ContentDigest = result.Send.ContentDigest()
		body.Canonicalization = result.Send.Canonicalization()
	}
	writeJSON(response, status, body)
}

type QuotationSendReader interface {
	List(ctx context.Context, tenant domain.TenantID, limit int, query cataloguepage.Query, now time.Time) (application.QuotationSendList, error)
}

var _ QuotationSendReader = (*application.QueryQuotationSendsHandler)(nil)

// NewQueryQuotationSendsEndpoint 列出发出记录，每条带此刻的读法。查询参数按 ports.QuotationSendPages 解码。
func NewQueryQuotationSendsEndpoint(intake CommercialCatalogueIntake, reader QuotationSendReader, now func() time.Time) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodGet {
			response.Header().Set("Allow", http.MethodGet)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		if now == nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		query, err := intake.IntakeCatalogueQuery(request.Context(), request)
		if err != nil {
			writeCatalogueIntakeProblem(response, err)
			return
		}
		pageQuery, err := ports.QuotationSendPages.DecodeRaw(request.URL.RawQuery)
		if err != nil {
			writePageQueryProblem(response, err)
			return
		}
		if pageQuery.PageSize > 0 {
			query.Limit = pageQuery.PageSize
		}
		asOf := now().UTC()
		list, err := reader.List(request.Context(), query.Scope.Tenant(), query.Limit, pageQuery, asOf)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		items := make([]quotationListItem, 0, len(list.Rows))
		for _, row := range list.Rows {
			if row.Reading.Status.String() == "" {
				writeProblem(response, http.StatusInternalServerError, codeUnnamedOutcome)
				return
			}
			item := quotationListItem{
				quotationSendBody: quotationSendBodyOf(row.Send), Reading: row.Reading.Status.String(),
				ReferencedDraftWithdrawn: row.Reading.ReferencedDraftWithdrawn,
				Void:                     quotationVoidBodyOf(row.Void, row.HasVoid),
			}
			if row.HasReply {
				reply := quotationReplyBodyOf(row.Reply)
				item.Reply = &reply
			}
			items = append(items, item)
		}
		writeJSON(response, http.StatusOK, quotationSendListAnswer{
			Outcome: "QUOTATION_SENDS", DeliveryNote: list.DeliveryNote, AsOf: rfc3339(asOf),
			Items: items, Page: list.Page(query.Limit), Facets: list.Facets,
		})
	})
}

func NewQueryQuotationSendEndpoint(intake CommercialCatalogueIntake, reader QuotationReading, now func() time.Time) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodGet {
			response.Header().Set("Allow", http.MethodGet)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		if now == nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		query, err := intake.IntakeCatalogueQuery(request.Context(), request)
		if err != nil {
			writeCatalogueIntakeProblem(response, err)
			return
		}
		id, err := domain.NewQuotationID(request.PathValue("quotationId"))
		if err != nil {
			writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
			return
		}
		detail, err := reader.Get(request.Context(), query.Scope.Tenant(), id, now())
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		if !detail.Found {
			writeJSON(response, http.StatusOK, quotationSendDetailAnswer{
				Outcome: "NOT_FOUND", DeliveryNote: detail.DeliveryNote, DeliveryRecorded: false,
			})
			return
		}
		if detail.Status.String() == "" {
			writeProblem(response, http.StatusInternalServerError, codeUnnamedOutcome)
			return
		}
		body := quotationSendBodyOf(detail.Send)
		answer := quotationSendDetailAnswer{
			Outcome: "QUOTATION_SEND", DeliveryNote: detail.DeliveryNote, DeliveryRecorded: false,
			Send: &body, Reading: detail.Status.String(), Conclusion: detail.Conclusion,
			ReferencedDraftWithdrawn: detail.ReferencedDraftWithdrawn,
			PriceOnRegister:          detail.Effectiveness.PriceOnRegister,
			SelectsNow:               detail.Effectiveness.SelectsNow,
			PricingScope:             detail.Effectiveness.Scope,
			ScopeNamed:               detail.Effectiveness.ScopeNamed,
			PublicationRequirement:   detail.Effectiveness.Requirement.String(),
			ValidAcceptance:          detail.Effectiveness.ValidAcceptance,
			RecordedPublicationBasis: detail.Effectiveness.RecordedBasis,
			EffectivenessNextStep:    detail.Effectiveness.NextStep,
			Void:                     quotationVoidBodyOf(detail.Void, detail.HasVoid),
		}
		if detail.HasReply {
			recorded := quotationReplyBodyOf(detail.Reply)
			answer.Reply = &recorded
		}
		writeJSON(response, http.StatusOK, answer)
	})
}

type QuotationExporter interface {
	Handle(ctx context.Context, tenant domain.TenantID, id domain.QuotationID, zone *time.Location) (application.ExportQuotationResult, error)
}

var _ QuotationExporter = (*application.ExportQuotationHandler)(nil)

func NewExportQuotationEndpoint(intake CommercialCatalogueIntake, exporter QuotationExporter) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodGet {
			response.Header().Set("Allow", http.MethodGet)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		query, err := intake.IntakeCatalogueQuery(request.Context(), request)
		if err != nil {
			writeCatalogueIntakeProblem(response, err)
			return
		}
		id, err := domain.NewQuotationID(request.PathValue("quotationId"))
		if err != nil {
			writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
			return
		}
		result, err := exporter.Handle(request.Context(), query.Scope.Tenant(), id, exportZone(request.URL.Query().Get("timeZone")))
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		if result.Outcome == application.QuotationExportReady {
			if len(result.Body) == 0 || result.FileName == "" {
				writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
				return
			}
			response.Header().Set("Content-Type", result.MediaType)
			response.Header().Set("Content-Disposition", `attachment; filename="`+result.FileName+`"`)
			response.WriteHeader(http.StatusOK)
			_, _ = response.Write(result.Body)
			return
		}
		if result.Outcome.String() == "" {
			writeProblem(response, http.StatusInternalServerError, codeUnnamedOutcome)
			return
		}
		writeJSON(response, http.StatusOK, struct {
			Outcome    string `json:"outcome"`
			Conclusion string `json:"conclusion"`
		}{Outcome: result.Outcome.String(), Conclusion: result.Conclusion})
	})
}

// exportZone 认封面上的日子按哪里的日历写。没给、认不得的按协调世界时，封面上会标出来；「Local」是部署机器所在的时区，谁也没这么说过。
func exportZone(name string) *time.Location {
	if name == "" || name == "Local" {
		return time.UTC
	}
	zone, err := time.LoadLocation(name)
	if err != nil {
		return time.UTC
	}
	return zone
}

type quotationSendAnswer struct {
	Outcome          string `json:"outcome"`
	Conclusion       string `json:"conclusion,omitempty"`
	QuotationID      string `json:"quotationId,omitempty"`
	SentAt           string `json:"sentAt,omitempty"`
	Lane             string `json:"lane,omitempty"`
	PlanID           string `json:"planId,omitempty"`
	PlanVersion      string `json:"planVersion,omitempty"`
	ContentDigest    string `json:"contentDigest,omitempty"`
	Canonicalization string `json:"canonicalization,omitempty"`
	DeliveryRecorded bool   `json:"deliveryRecorded"`
}

type quotationSendListAnswer struct {
	Outcome      string `json:"outcome"`
	DeliveryNote string `json:"deliveryNote"`
	// AsOf 是派生这一页各行状态用的服务端时刻。
	AsOf   string               `json:"asOf"`
	Items  []quotationListItem  `json:"items"`
	Page   cataloguepage.Page   `json:"page"`
	Facets cataloguepage.Facets `json:"facets,omitempty"`
}

type quotationListItem struct {
	quotationSendBody
	Reading                  string              `json:"reading"`
	ReferencedDraftWithdrawn bool                `json:"referencedDraftWithdrawn,omitempty"`
	Reply                    *quotationReplyBody `json:"reply,omitempty"`
	Void                     *quotationVoidBody  `json:"void,omitempty"`
}

type quotationSendDetailAnswer struct {
	Outcome                  string              `json:"outcome"`
	DeliveryNote             string              `json:"deliveryNote"`
	DeliveryRecorded         bool                `json:"deliveryRecorded"`
	Send                     *quotationSendBody  `json:"send,omitempty"`
	Reading                  string              `json:"reading,omitempty"`
	Conclusion               string              `json:"conclusion,omitempty"`
	ReferencedDraftWithdrawn bool                `json:"referencedDraftWithdrawn,omitempty"`
	Reply                    *quotationReplyBody `json:"reply,omitempty"`
	Void                     *quotationVoidBody  `json:"void,omitempty"`
	PriceOnRegister          bool                `json:"priceOnRegister,omitempty"`
	SelectsNow               bool                `json:"selectsNow,omitempty"`
	PricingScope             string              `json:"pricingScope,omitempty"`
	ScopeNamed               bool                `json:"scopeNamed,omitempty"`
	PublicationRequirement   string              `json:"publicationRequirement,omitempty"`
	ValidAcceptance          bool                `json:"validAcceptance,omitempty"`
	RecordedPublicationBasis bool                `json:"recordedPublicationBasis,omitempty"`
	EffectivenessNextStep    string              `json:"effectivenessNextStep,omitempty"`
}

type quotationSendBody struct {
	QuotationID      string `json:"quotationId"`
	Lane             string `json:"lane"`
	PlanID           string `json:"planId"`
	PlanVersion      string `json:"planVersion"`
	Canonicalization string `json:"canonicalization"`
	ContentDigest    string `json:"contentDigest"`
	CounterpartyID   string `json:"counterpartyPartyId"`
	CounterpartyName string `json:"counterpartyName"`
	LegalEntityID    string `json:"legalEntityId"`
	LegalEntityName  string `json:"legalEntityName"`
	ValidFrom        string `json:"validFrom"`
	ValidUntil       string `json:"validUntil"`
	Terms            string `json:"terms"`
	Route            string `json:"route,omitempty"`
	Sender           string `json:"sender"`
	SentAt           string `json:"sentAt"`
	Method           string `json:"method"`
	DeliveryRecorded bool   `json:"deliveryRecorded"`
}

func quotationSendBodyOf(send domain.QuotationSend) quotationSendBody {
	return quotationSendBody{
		QuotationID: send.ID().String(), Lane: send.Lane().String(),
		PlanID: send.PlanID(), PlanVersion: send.PlanVersion(),
		Canonicalization: send.Canonicalization(), ContentDigest: send.ContentDigest(),
		CounterpartyID: send.Counterparty().String(), CounterpartyName: send.CounterpartyName().String(),
		LegalEntityID: send.LegalEntity().String(), LegalEntityName: send.LegalEntityName().String(),
		ValidFrom: rfc3339(send.Validity().StartsAt()), ValidUntil: rfc3339(send.Validity().EndsAt()),
		Terms: send.Terms().Text(), Route: send.Route().Text(), Sender: send.Sender().String(), SentAt: rfc3339(send.SentAt()),
		Method: send.Method().String(), DeliveryRecorded: false,
	}
}
