package networkhttp

import (
	"context"
	"net/http"

	"go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	"go.idp.xyz/idp-parcel/internal/networkrouting/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
)

// ParcelRouteStandingReader 是「每件包裹现在走哪条路」读面消费的读口。
type ParcelRouteStandingReader interface {
	ListParcelRouteStandings(
		ctx context.Context,
		tenant domain.TenantID, customers customerscope.Visibility,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ports.ParcelRouteStandingRow], error)
}

var _ ParcelRouteStandingReader = ports.ParcelRouteStandingRead(nil)

// outcomeParcelRouteStandingsListed 是读面唯一的业务结果：空册如实答空列表。
const outcomeParcelRouteStandingsListed = "PARCEL_ROUTE_STANDINGS_LISTED"

// NewQueryParcelRouteStandingsEndpoint 交回「每件包裹现在走哪条路」读面（GET /route-parcel-standings）。授权边界与解码次序同
// 「没定出路线」读面（NewQueryInitialRoutesNotFormedEndpoint）。
func NewQueryParcelRouteStandingsEndpoint(intake CatalogueQueryIntake, reader ParcelRouteStandingReader) http.Handler {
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
		pageQuery, err := ports.ParcelRouteStandingPages.DecodeRaw(request.URL.RawQuery)
		if err != nil {
			writePageQueryProblem(response, err)
			return
		}
		if pageQuery.PageSize > 0 {
			query.Limit = pageQuery.PageSize
		}
		page, err := reader.ListParcelRouteStandings(request.Context(), query.Scope.Tenant(), query.Scope.Customers(), query.Limit, pageQuery)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		bodies := make([]parcelRouteStandingBody, 0, len(page.Rows))
		for _, row := range page.Rows {
			bodies = append(bodies, parcelRouteStandingBodyOf(row))
		}
		writeJSON(response, http.StatusOK, parcelRouteStandingListResponse{
			Outcome:   outcomeParcelRouteStandingsListed,
			Standings: bodies,
			Page:      page.Page(query.Limit),
			Facets:    page.Facets,
		})
	})
}

type parcelRouteStandingListResponse struct {
	Outcome   string                    `json:"outcome"`
	Standings []parcelRouteStandingBody `json:"standings"`
	Page      cataloguepage.Page        `json:"page"`
	Facets    cataloguepage.Facets      `json:"facets,omitempty"`
}

// parcelRouteStandingBody 逐字段透出一件包裹的路线现状，各格口径见 ports.ParcelRouteStandingRow。`plan` 不一定是当前有效的：
// 没有当前有效计划时给的是最近形成过的那一份，`applicability` 说它此刻是哪一态。
type parcelRouteStandingBody struct {
	CustomerAccountID  string                       `json:"customerAccountId"`
	ShipmentRequestID  string                       `json:"shipmentRequestId"`
	AcceptanceBaseline string                       `json:"acceptanceBaseline"`
	DeclaredParcelID   string                       `json:"declaredParcelId"`
	ServicePurpose     string                       `json:"servicePurpose"`
	ServiceProduct     string                       `json:"serviceProduct,omitempty"`
	Standing           string                       `json:"standing"`
	JudgedAt           string                       `json:"judgedAt"`
	WaitingSince       string                       `json:"waitingSince"`
	Candidates         []rerouteSuggestionCandidate `json:"candidates,omitempty"`
	Ended              *parcelServiceEndedBody      `json:"ended,omitempty"`
	NotFormed          *parcelRouteNotFormedBody    `json:"notFormed,omitempty"`
	Plan               *parcelRoutePlanBody         `json:"plan,omitempty"`
	Recheck            *parcelRouteRecheckBody      `json:"recheck,omitempty"`
	Review             *parcelRouteReviewBody       `json:"review,omitempty"`
}

type parcelServiceEndedBody struct {
	By string `json:"by"`
	At string `json:"at"`
}

type parcelRouteNotFormedBody struct {
	Reason         string                       `json:"reason"`
	TiedCandidates []string                     `json:"tiedCandidates,omitempty"`
	PendingCosts   []candidateLegCostPending    `json:"pendingCosts,omitempty"`
	Gaps           []initialRouteEvidenceGapRow `json:"gaps,omitempty"`
}

type parcelRoutePlanBody struct {
	Version       string           `json:"version"`
	Source        string           `json:"source"`
	SelectedLine  string           `json:"selectedLine,omitempty"`
	RouteStrategy string           `json:"routeStrategy"`
	EffectiveFrom string           `json:"effectiveFrom"`
	Rerouted      bool             `json:"rerouted"`
	Applicability string           `json:"applicability"`
	LeftAt        string           `json:"leftAt,omitempty"`
	LeftBasis     string           `json:"leftBasis,omitempty"`
	Legs          []plannedLegBody `json:"legs"`
}

type parcelRouteReviewBody struct {
	CandidateState string `json:"candidateState"`
	ReviewedAt     string `json:"reviewedAt"`
}

type parcelRouteRecheckBody struct {
	Reason            string `json:"reason"`
	TriggerOccurredAt string `json:"triggerOccurredAt"`
	SettledAt         string `json:"settledAt"`
}

func parcelRouteStandingBodyOf(row ports.ParcelRouteStandingRow) parcelRouteStandingBody {
	body := parcelRouteStandingBody{
		CustomerAccountID:  row.CustomerAccountID,
		ShipmentRequestID:  row.ShipmentRequestID,
		AcceptanceBaseline: row.AcceptanceBaseline,
		DeclaredParcelID:   row.DeclaredParcelID,
		ServicePurpose:     row.ServicePurpose,
		ServiceProduct:     row.ServiceProduct,
		Standing:           string(row.Standing),
		JudgedAt:           utcText(row.JudgedAt),
		WaitingSince:       utcText(row.WaitingSince),
	}
	for _, candidate := range row.Candidates {
		body.Candidates = append(body.Candidates, rerouteSuggestionCandidate{ID: candidate.ID, Outcome: candidate.Outcome, Reason: candidate.Reason})
	}
	if ended := row.Ended; ended != nil {
		body.Ended = &parcelServiceEndedBody{By: ended.By, At: utcText(ended.At)}
	}
	if part := row.NotFormed; part != nil {
		body.NotFormed = &parcelRouteNotFormedBody{
			Reason:         part.Reason,
			TiedCandidates: part.TiedCandidates,
			PendingCosts:   candidateLegCostPendingBodies(part.PendingCosts),
			Gaps:           evidenceGapBodies(part.Gaps),
		}
	}
	if plan := row.Plan; plan != nil {
		body.Plan = &parcelRoutePlanBody{
			Version:       plan.Version,
			Source:        string(plan.Source),
			SelectedLine:  plan.SelectedLine,
			RouteStrategy: plan.Strategy,
			EffectiveFrom: utcText(plan.EffectiveFrom),
			Rerouted:      plan.Rerouted,
			Applicability: plan.Applicability,
			LeftBasis:     plan.LeftBasis,
			Legs:          plannedLegBodiesOf(plan.Legs),
		}
		if !plan.LeftAt.IsZero() {
			body.Plan.LeftAt = utcText(plan.LeftAt)
		}
	}
	if recheck := row.Recheck; recheck != nil {
		body.Recheck = &parcelRouteRecheckBody{
			Reason:            recheck.Reason,
			TriggerOccurredAt: utcText(recheck.TriggerOccurredAt),
			SettledAt:         utcText(recheck.SettledAt),
		}
	}
	if review := row.Review; review != nil {
		body.Review = &parcelRouteReviewBody{CandidateState: review.CandidateState, ReviewedAt: utcText(review.ReviewedAt)}
	}
	return body
}
