package networkhttp

import (
	"net/http"

	"go.idp.xyz/idp-parcel/internal/networkrouting/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// outcomeReassessmentsNotJudgedListed 是读面唯一的业务结果：空册如实答空列表。
const outcomeReassessmentsNotJudgedListed = "REASSESSMENTS_NOT_JUDGED_LISTED"

// NewQueryReassessmentsNotJudgedEndpoint 交回「复核没判成」读面（GET /route-reassessments-not-judged）：控制触发到了、复核却没判成、
// 至今也没被更晚的复核补上的那几次，停在哪一格。授权边界与解码次序同并列读面（NewQueryInitialRouteTiesEndpoint）。
func NewQueryReassessmentsNotJudgedEndpoint(intake CatalogueQueryIntake, reader ports.ReassessmentNotJudgedCatalogueRead) http.Handler {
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
		pageQuery, err := ports.ReassessmentNotJudgedPages.DecodeRaw(request.URL.RawQuery)
		if err != nil {
			writePageQueryProblem(response, err)
			return
		}
		if pageQuery.PageSize > 0 {
			query.Limit = pageQuery.PageSize
		}
		page, err := reader.ListReassessmentsNotJudged(request.Context(), query.Scope.Tenant(), query.Scope.Customers(), query.Limit, pageQuery)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		bodies := make([]reassessmentNotJudgedBody, 0, len(page.Rows))
		for _, row := range page.Rows {
			bodies = append(bodies, reassessmentNotJudgedBody{
				CorrelationID: row.CorrelationID, CustomerAccountID: row.CustomerAccountID, ShipmentRequestID: row.ShipmentRequestID,
				AcceptanceBaseline: row.AcceptanceBaseline, DeclaredParcelID: row.DeclaredParcelID, ServicePurpose: row.ServicePurpose,
				Reason: row.Reason, EvidenceGap: row.EvidenceGap, ReassessCondition: row.ReassessCondition,
				TriggerOccurredAt: utcText(row.TriggerOccurredAt), SettledAt: utcText(row.SettledAt),
			})
		}
		writeJSON(response, http.StatusOK, reassessmentNotJudgedListResponse{
			Outcome: outcomeReassessmentsNotJudgedListed, NotJudged: bodies, Page: page.Page(query.Limit),
		})
	})
}

type reassessmentNotJudgedListResponse struct {
	Outcome   string                      `json:"outcome"`
	NotJudged []reassessmentNotJudgedBody `json:"notJudged"`
	Page      cataloguepage.Page          `json:"page"`
}

// reassessmentNotJudgedBody 逐字段透出一次没判成的复核。`reason` 是未判原因原词，页面据它说该去登什么，读面不替它措辞。
type reassessmentNotJudgedBody struct {
	CorrelationID      string `json:"correlationId"`
	CustomerAccountID  string `json:"customerAccountId"`
	ShipmentRequestID  string `json:"shipmentRequestId"`
	AcceptanceBaseline string `json:"acceptanceBaseline"`
	DeclaredParcelID   string `json:"declaredParcelId"`
	ServicePurpose     string `json:"servicePurpose"`
	Reason             string `json:"reason"`
	EvidenceGap        string `json:"evidenceGap,omitempty"`
	ReassessCondition  string `json:"reassessCondition,omitempty"`
	TriggerOccurredAt  string `json:"triggerOccurredAt"`
	SettledAt          string `json:"settledAt"`
}
