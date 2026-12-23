package shipmenthttp

import (
	"context"
	"net/http"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

const outcomeUndecidedRequestsListed = "UNDECIDED_REQUESTS_LISTED"

// UndecidedRequestReader 是读口消费的编排：截止时刻由编排算，端点只转交作用域与分页。
type UndecidedRequestReader interface {
	ListUndecidedRequests(
		ctx context.Context,
		scope domain.ShipmentReadScope,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ports.UndecidedRequestRecord], error)
}

var _ UndecidedRequestReader = (*application.ListUndecidedRequestsHandler)(nil)

type undecidedRequestEntryBody struct {
	requestSummaryBody
	// WaitingOn 缺席即没有记下在等谁：链停了，要人重新受理。
	WaitingOn                   string `json:"waitingOn,omitempty"`
	WaitingSince                string `json:"waitingSince"`
	LastAttemptReason           string `json:"lastAttemptReason,omitempty"`
	LastAttemptSettlementReason string `json:"lastAttemptSettlementReason,omitempty"`
	LastAttemptedAt             string `json:"lastAttemptedAt,omitempty"`
}

type undecidedRequestListResponse struct {
	Outcome string                      `json:"outcome"`
	Entries []undecidedRequestEntryBody `json:"entries"`
	Page    cataloguepage.Page          `json:"page"`
}

// NewQueryUndecidedRequestsEndpoint 交回 GET /undecided-shipment-requests：与 NewQueryStalledAcceptanceQueueEndpoint 同一个 Intake、
// 同一套作用域与页大小裁决，答复带总数。空列表照常答 UNDECIDED_REQUESTS_LISTED。
func NewQueryUndecidedRequestsEndpoint(intake ShipmentRequestViewsIntake, reader UndecidedRequestReader) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodGet {
			response.Header().Set("Allow", http.MethodGet)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		query, err := intake.IntakeListQuery(request.Context(), request)
		if err != nil {
			writeIntakeProblem(response, err)
			return
		}
		pageQuery, err := ports.UndecidedRequestPages.DecodeRaw(request.URL.RawQuery)
		if err != nil {
			writePageQueryProblem(response, err)
			return
		}
		if pageQuery.PageSize > 0 {
			query.Limit = pageQuery.PageSize
		}
		page, err := reader.ListUndecidedRequests(request.Context(), query.Scope, query.Limit, pageQuery)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		entries := make([]undecidedRequestEntryBody, 0, len(page.Rows))
		for _, record := range page.Rows {
			entry := undecidedRequestEntryBody{
				requestSummaryBody: summaryBodyOf(record.ShipmentRequestSummaryRecord),
				WaitingOn:          record.WaitingOn.String(),
				WaitingSince:       record.WaitingSince.UTC().Format(time.RFC3339Nano),
			}
			if record.HasAttempt {
				entry.LastAttemptReason = record.LastAttemptReason
				entry.LastAttemptSettlementReason = record.LastAttemptSettlementReason
				entry.LastAttemptedAt = record.LastAttemptedAt.UTC().Format(time.RFC3339Nano)
			}
			entries = append(entries, entry)
		}
		writeJSON(response, http.StatusOK, undecidedRequestListResponse{
			Outcome: outcomeUndecidedRequestsListed,
			Entries: entries,
			Page:    page.Page(query.Limit),
		})
	})
}
