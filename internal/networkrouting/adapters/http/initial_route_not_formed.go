package networkhttp

import (
	"context"
	"net/http"

	"go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	"go.idp.xyz/idp-parcel/internal/networkrouting/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
)

// InitialRouteNotFormedCatalogueReader 是「没定出路线」读面消费的读口。
type InitialRouteNotFormedCatalogueReader interface {
	ListInitialRoutesNotFormed(
		ctx context.Context,
		tenant domain.TenantID, customers customerscope.Visibility,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ports.InitialRouteNotFormedCatalogueRow], error)
}

var _ InitialRouteNotFormedCatalogueReader = ports.InitialRouteNotFormedCatalogueRead(nil)

// outcomeInitialRoutesNotFormedListed 是读面唯一的业务结果：空册如实答空列表。
const outcomeInitialRoutesNotFormedListed = "INITIAL_ROUTES_NOT_FORMED_LISTED"

// NewQueryInitialRoutesNotFormedEndpoint 交回「没定出路线」读面（GET /route-initial-routes-not-formed）：受理之后至今没定出
// 初始路由的包裹、停在哪一格、头一处缺口在哪。授权边界与解码次序同并列读面（NewQueryInitialRouteTiesEndpoint）。
func NewQueryInitialRoutesNotFormedEndpoint(intake CatalogueQueryIntake, reader InitialRouteNotFormedCatalogueReader) http.Handler {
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
		pageQuery, err := ports.InitialRouteNotFormedPages.DecodeRaw(request.URL.RawQuery)
		if err != nil {
			writePageQueryProblem(response, err)
			return
		}
		if pageQuery.PageSize > 0 {
			query.Limit = pageQuery.PageSize
		}
		page, err := reader.ListInitialRoutesNotFormed(request.Context(), query.Scope.Tenant(), query.Scope.Customers(), query.Limit, pageQuery)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		bodies := make([]initialRouteNotFormedBody, 0, len(page.Rows))
		for _, row := range page.Rows {
			bodies = append(bodies, initialRouteNotFormedBodyOf(row))
		}
		writeJSON(response, http.StatusOK, initialRouteNotFormedListResponse{
			Outcome:   outcomeInitialRoutesNotFormedListed,
			NotFormed: bodies,
			Page:      page.Page(query.Limit),
		})
	})
}

type initialRouteNotFormedListResponse struct {
	Outcome   string                      `json:"outcome"`
	NotFormed []initialRouteNotFormedBody `json:"notFormed"`
	Page      cataloguepage.Page          `json:"page"`
}

// initialRouteNotFormedBody 逐字段透出一件没定出路线的包裹。`reason` 是未形成原因原词；`pendingCosts` 只随候选成本待判断
// 在场，`gaps` 只随候选证据不全在场；页面据原因与缺口说该去登什么，读面不替它措辞。
type initialRouteNotFormedBody struct {
	CustomerAccountID  string                       `json:"customerAccountId"`
	ShipmentRequestID  string                       `json:"shipmentRequestId"`
	AcceptanceBaseline string                       `json:"acceptanceBaseline"`
	DeclaredParcelID   string                       `json:"declaredParcelId"`
	ServicePurpose     string                       `json:"servicePurpose"`
	Reason             string                       `json:"reason"`
	PendingCosts       []candidateLegCostPending    `json:"pendingCosts,omitempty"`
	Gaps               []initialRouteEvidenceGapRow `json:"gaps,omitempty"`
	AcceptedAt         string                       `json:"acceptedAt"`
	SettledAt          string                       `json:"settledAt"`
}

type candidateLegCostPending struct {
	Candidate string   `json:"candidate"`
	Ordinal   int      `json:"ordinal"`
	Cause     string   `json:"cause"`
	Plan      string   `json:"plan,omitempty"`
	Issues    []string `json:"issues,omitempty"`
}

type initialRouteEvidenceGapRow struct {
	Reference    string   `json:"reference"`
	Scope        string   `json:"scope"`
	Affected     []string `json:"affected,omitempty"`
	Reassessment string   `json:"reassessment"`
}

func initialRouteNotFormedBodyOf(row ports.InitialRouteNotFormedCatalogueRow) initialRouteNotFormedBody {
	body := initialRouteNotFormedBody{
		CustomerAccountID:  row.CustomerAccountID,
		ShipmentRequestID:  row.ShipmentRequestID,
		AcceptanceBaseline: row.AcceptanceBaseline,
		DeclaredParcelID:   row.DeclaredParcelID,
		ServicePurpose:     row.ServicePurpose,
		Reason:             row.Reason,
		AcceptedAt:         utcText(row.AcceptedAt),
		SettledAt:          utcText(row.SettledAt),
	}
	body.PendingCosts, body.Gaps = candidateLegCostPendingBodies(row.PendingCosts), evidenceGapBodies(row.Gaps)
	return body
}

func candidateLegCostPendingBodies(rows []ports.CandidateLegCostPendingRow) []candidateLegCostPending {
	var bodies []candidateLegCostPending
	for _, pending := range rows {
		bodies = append(bodies, candidateLegCostPending{
			Candidate: pending.Candidate, Ordinal: pending.Ordinal, Cause: pending.Cause, Plan: pending.Plan, Issues: pending.Issues,
		})
	}
	return bodies
}

func evidenceGapBodies(rows []ports.InitialRouteEvidenceGapRow) []initialRouteEvidenceGapRow {
	var bodies []initialRouteEvidenceGapRow
	for _, gap := range rows {
		bodies = append(bodies, initialRouteEvidenceGapRow{
			Reference: gap.Reference, Scope: gap.Scope, Affected: gap.Affected, Reassessment: gap.Reassessment,
		})
	}
	return bodies
}
