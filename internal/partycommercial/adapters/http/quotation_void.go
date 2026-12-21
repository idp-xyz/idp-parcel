package commercialhttp

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"time"

	"go.idp.xyz/idp-parcel/internal/partycommercial/application"
	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

// 报价作废的在线口。写面与发出、答复同一张登记写面。载荷只收哪一条与为什么：
// 租户与作废人取认证信封，时刻取服务端时钟。

type QuotationVoidIntake interface {
	IntakeQuotationVoid(ctx context.Context, request *http.Request, now time.Time) (application.VoidQuotationCommand, error)
}

var _ QuotationVoidIntake = (*OperatorRegistryIntake)(nil)

type quotationVoidDocument struct {
	TenantID    json.RawMessage `json:"tenantId"`
	VoidedBy    json.RawMessage `json:"voidedBy"`
	VoidedAt    json.RawMessage `json:"voidedAt"`
	QuotationID string          `json:"quotationId"`
	Reason      string          `json:"reason"`
}

func (intake *OperatorRegistryIntake) IntakeQuotationVoid(ctx context.Context, request *http.Request, now time.Time) (application.VoidQuotationCommand, error) {
	var none application.VoidQuotationCommand
	operator, err := intake.authenticate(ctx, request)
	if err != nil {
		return none, err
	}
	document, err := decodeClosedDocument[quotationVoidDocument](request)
	if err != nil {
		return none, err
	}
	if err := refuseSelfReportedTenant(document.TenantID); err != nil {
		return none, err
	}
	if err := refuseSelfReportedField(document.VoidedBy, "voidedBy"); err != nil {
		return none, err
	}
	if err := refuseSelfReportedField(document.VoidedAt, "voidedAt"); err != nil {
		return none, err
	}
	quotationID, err := domain.NewQuotationID(document.QuotationID)
	if err != nil {
		return none, fmt.Errorf("%w: %v", ErrMalformedRequest, err)
	}
	if now.IsZero() {
		return none, fmt.Errorf("party commercial http: quotation void clock is unset")
	}
	return application.VoidQuotationCommand{
		Tenant: operator.Tenant, QuotationID: quotationID, Reason: document.Reason,
		VoidedBy: operator.Operator.Reference(), VoidedAt: now.UTC(),
	}, nil
}

type QuotationVoider interface {
	Handle(context.Context, application.VoidQuotationCommand) (application.VoidQuotationResult, error)
}

var _ QuotationVoider = (*application.VoidQuotationHandler)(nil)

func NewVoidQuotationEndpoint(intake QuotationVoidIntake, voider QuotationVoider, now func() time.Time) http.Handler {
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
		command, err := intake.IntakeQuotationVoid(request.Context(), request, now())
		if err != nil {
			writeRegistrationIntakeProblem(response, err)
			return
		}
		result, err := voider.Handle(request.Context(), command)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		if result.Outcome.String() == "" {
			writeProblem(response, http.StatusInternalServerError, codeUnnamedOutcome)
			return
		}
		status := http.StatusOK
		if result.Outcome == application.QuotationVoidRecorded {
			status = http.StatusCreated
		}
		writeJSON(response, status, quotationVoidAnswer{
			Outcome: result.Outcome.String(), Conclusion: result.Conclusion,
			Void: quotationVoidBodyOf(result.Void, result.Void.QuotationID().String() != ""),
		})
	})
}

type quotationVoidAnswer struct {
	Outcome    string             `json:"outcome"`
	Conclusion string             `json:"conclusion"`
	Void       *quotationVoidBody `json:"void,omitempty"`
}

type quotationVoidBody struct {
	Reason   string `json:"reason"`
	VoidedBy string `json:"voidedBy"`
	VoidedAt string `json:"voidedAt"`
}

func quotationVoidBodyOf(void domain.QuotationVoid, present bool) *quotationVoidBody {
	if !present {
		return nil
	}
	return &quotationVoidBody{
		Reason: void.Reason().Text(), VoidedBy: void.VoidedBy().String(), VoidedAt: rfc3339(void.VoidedAt()),
	}
}
