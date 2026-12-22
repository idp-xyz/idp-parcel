package customshttp

import (
	"context"
	"net/http"
	"time"

	"go.idp.xyz/idp-parcel/internal/customscompliance/application"
	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
)

const outcomePendingCaseParcelsListed = "PENDING_CASE_PARCELS_LISTED"

// PendingCaseParcelReader 是待建清关单端点消费的读口：应用编排那一只，它跨着 parcel-shipment 的已接受委托与本上下文的规则册、
// 案件册拼答案，不是单表读面。
type PendingCaseParcelReader interface {
	ListPendingCaseParcels(ctx context.Context, tenant domain.TenantID, customers customerscope.Visibility, limit int) (application.PendingCaseParcels, error)
}

var _ PendingCaseParcelReader = (*application.ListPendingCaseParcelsHandler)(nil)

// pendingCaseCandidateBody 的 coverageRegistered 为真即这个辖区登了覆盖且覆盖这一侧的国家；为假即辖区没登覆盖，
// 这条规则管不管这个国家要人自己核对。
type pendingCaseCandidateBody struct {
	Jurisdiction       string `json:"jurisdiction"`
	Procedure          string `json:"procedure"`
	Basis              string `json:"basis"`
	CoverageRegistered bool   `json:"coverageRegistered"`
}

// pendingCaseParcelBody 的 documentNumber 在委托没有单据号时缺席；candidates 恒为数组且至少一项。finalOutcome 与 finalAt 只在
// endedParcels 的行上：这件怎么走完的、什么时候。
type pendingCaseParcelBody struct {
	ShipmentRequest string                     `json:"shipmentRequest"`
	DocumentNumber  string                     `json:"documentNumber,omitempty"`
	Customer        string                     `json:"customer"`
	Parcel          string                     `json:"parcel"`
	Direction       string                     `json:"direction"`
	Country         string                     `json:"country"`
	SenderCountry   string                     `json:"senderCountry"`
	DeliveryCountry string                     `json:"deliveryCountry"`
	SubmittedAt     string                     `json:"submittedAt"`
	Candidates      []pendingCaseCandidateBody `json:"candidates"`
	FinalOutcome    string                     `json:"finalOutcome,omitempty"`
	FinalAt         string                     `json:"finalAt,omitempty"`
}

// pendingCaseParcelsResponse 的 olderUnscanned 为真即只扫了最近受理的那一段、更早受理的没有查；truncated 为真即清单不是全貌，
// 它包含 olderUnscanned。两者分开交，页面才说得清「还有没列出的」与「更早的没查」。parcels 只有还在途的；endedParcels 是已经走完
// 而那一侧一直没建过单的，endedCount 是它截断之前的行数。
type pendingCaseParcelsResponse struct {
	Outcome        string                  `json:"outcome"`
	RequiredRules  int                     `json:"requiredRules"`
	Truncated      bool                    `json:"truncated"`
	OlderUnscanned bool                    `json:"olderUnscanned"`
	Parcels        []pendingCaseParcelBody `json:"parcels"`
	EndedCount     int                     `json:"endedCount"`
	EndedParcels   []pendingCaseParcelBody `json:"endedParcels"`
}

func pendingCaseParcelBodies(rows []application.PendingCaseParcel) []pendingCaseParcelBody {
	bodies := make([]pendingCaseParcelBody, 0, len(rows))
	for _, row := range rows {
		candidates := make([]pendingCaseCandidateBody, 0, len(row.Candidates))
		for _, candidate := range row.Candidates {
			candidates = append(candidates, pendingCaseCandidateBody(candidate))
		}
		body := pendingCaseParcelBody{
			ShipmentRequest: row.ShipmentRequest,
			DocumentNumber:  row.DocumentNumber,
			Customer:        row.Customer,
			Parcel:          row.Parcel,
			Direction:       row.Direction.String(),
			Country:         row.Country,
			SenderCountry:   row.SenderCountry,
			DeliveryCountry: row.DeliveryCountry,
			SubmittedAt:     row.SubmittedAt.UTC().Format(time.RFC3339Nano),
			Candidates:      candidates,
			FinalOutcome:    row.FinalOutcome,
		}
		if !row.FinalAt.IsZero() {
			body.FinalAt = row.FinalAt.UTC().Format(time.RFC3339Nano)
		}
		bodies = append(bodies, body)
	}
	return bodies
}

// NewQueryPendingCaseParcelsEndpoint 交回待建清关单的 HTTP 入口（GET /customs-pending-case-parcels）：哪些已接受的跨境包裹在哪一侧
// 还该建清关单而没建，哪几条建案要求规则可用来建（按辖区覆盖收窄到管得到那一侧国家的）。判法见 application.ListPendingCaseParcelsHandler。不翻页：一次至多列接入面给的
// 页大小那么多行，清单不是全貌就标截断；建一张少一行，人照着列表从上往下做。读不动答 500，不伪装成空清单。
func NewQueryPendingCaseParcelsEndpoint(intake CatalogueQueryIntake, reader PendingCaseParcelReader) http.Handler {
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
		listed, err := reader.ListPendingCaseParcels(request.Context(), query.Scope.Tenant(), query.Scope.Customers(), query.Limit)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		writeJSON(response, http.StatusOK, pendingCaseParcelsResponse{
			Outcome:        outcomePendingCaseParcelsListed,
			RequiredRules:  listed.RequiredRules,
			Truncated:      listed.Truncated,
			OlderUnscanned: listed.OlderUnscanned,
			Parcels:        pendingCaseParcelBodies(listed.Rows),
			EndedCount:     listed.EndedTotal,
			EndedParcels:   pendingCaseParcelBodies(listed.Ended),
		})
	})
}
