package tfhttp

import (
	"context"
	"net/http"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/application"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

const outcomeStalledObjectsListed = "STALLED_OBJECTS_LISTED"

// StalledObjectReader 是「停在路上」一队消费的编排：两个截止时刻由编排算，端点只转交租户、客户范围与分页。
type StalledObjectReader interface {
	ListStalledObjects(
		ctx context.Context,
		tenant domain.TenantID, customers customerscope.Visibility,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ports.StalledObjectRow], error)
}

var _ StalledObjectReader = (*application.ListStalledObjectsHandler)(nil)

type stalledObjectBody struct {
	Kind          string   `json:"kind"`
	Object        string   `json:"object"`
	Segment       string   `json:"segment,omitempty"`
	Task          string   `json:"task,omitempty"`
	Place         string   `json:"place,omitempty"`
	Carrier       string   `json:"carrier,omitempty"`
	OnwardNode    string   `json:"onwardNode,omitempty"`
	Since         string   `json:"since"`
	Missing       []string `json:"missing,omitempty"`
	LastOutcome   string   `json:"lastOutcome,omitempty"`
	LastAttemptAt string   `json:"lastAttemptAt,omitempty"`
}

type stalledObjectListResponse struct {
	Outcome string              `json:"outcome"`
	Objects []stalledObjectBody `json:"objects"`
	Page    cataloguepage.Page  `json:"page"`
}

// NewQueryStalledObjectsEndpoint 交回 GET /stalled-transport-objects：停在路上的货，停得最久的在前，答复带总数（工作台那一格用它）。
// 门次序与其余查阅口同：方法 → 准入 → 查询参数。
func NewQueryStalledObjectsEndpoint(intake CatalogueQueryIntake, reader StalledObjectReader) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if !guardGet(response, request) {
			return
		}
		query, ok := intakeCatalogueQuery(response, request, intake)
		if !ok {
			return
		}
		pageQuery, err := ports.StalledObjectPages.DecodeRaw(request.URL.RawQuery)
		if err != nil {
			writePageQueryProblem(response, err)
			return
		}
		if pageQuery.PageSize > 0 {
			query.Limit = pageQuery.PageSize
		}
		page, err := reader.ListStalledObjects(request.Context(), query.Scope.Tenant(), query.Scope.Customers(), query.Limit, pageQuery)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		bodies := make([]stalledObjectBody, 0, len(page.Rows))
		for _, row := range page.Rows {
			body := stalledObjectBody{
				Kind: row.Kind, Object: row.Object, Segment: row.Segment, Task: row.Task, Place: row.Place,
				Carrier: row.Carrier, OnwardNode: row.OnwardNode, Since: rfc3339(row.Since),
				Missing: row.Missing, LastOutcome: row.LastOutcome,
			}
			if !row.LastAttemptAt.IsZero() {
				body.LastAttemptAt = rfc3339(row.LastAttemptAt)
			}
			bodies = append(bodies, body)
		}
		writeJSON(response, http.StatusOK, stalledObjectListResponse{
			Outcome: outcomeStalledObjectsListed,
			Objects: bodies,
			Page:    page.Page(query.Limit),
		})
	})
}
