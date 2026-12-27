package networkhttp_test

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	networkhttp "go.idp.xyz/idp-parcel/internal/networkrouting/adapters/http"
	"go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	"go.idp.xyz/idp-parcel/internal/networkrouting/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
)

type standingReader struct {
	rows   []ports.ParcelRouteStandingRow
	facets cataloguepage.Facets
	next   string
	total  int64
	err    error
	called bool
	query  cataloguepage.Query
}

func (reader *standingReader) ListParcelRouteStandings(
	_ context.Context, _ domain.TenantID, _ customerscope.Visibility, _ int, query cataloguepage.Query,
) (cataloguepage.Result[ports.ParcelRouteStandingRow], error) {
	reader.called, reader.query = true, query
	return cataloguepage.Result[ports.ParcelRouteStandingRow]{Rows: reader.rows, Next: reader.next, Total: reader.total, Facets: reader.facets}, reader.err
}

// Covers: 每件包裹的路线现状逐字段透出——有路在走的带现行计划各段与成本出处；等人改路的带原来那份计划与它怎么离场的；没定出的带
// 停在哪一格与缺口；没有的格整个缺席，不答空串。答复体与契约夹具逐字节一致。
func TestTheParcelStandingsEndpointTranscribesEachStanding(t *testing.T) {
	at := time.Date(2026, 8, 20, 12, 0, 0, 0, time.UTC)
	leg := func(reference string, cost *ports.RoutePlanLegCostCatalogueRow) ports.RoutePlanLegCatalogueRow {
		return ports.RoutePlanLegCatalogueRow{
			Reference: reference, Kind: "INTERNAL", From: "SYN-NODE-A", To: "SYN-NODE-B", Responsible: "SYN-CONN-A-B@1",
			Earliest: at, Latest: at.Add(4 * time.Hour), WindowBasis: "CONNECTION/SYN-CONN-A-B@1", Cost: cost,
		}
	}
	row := func(parcel string, standing ports.ParcelRouteStanding) ports.ParcelRouteStandingRow {
		return ports.ParcelRouteStandingRow{
			CustomerAccountID: "SYN-ACC-1", ShipmentRequestID: "SYN-REQ-1", AcceptanceBaseline: "SYN-BASELINE-1",
			DeclaredParcelID: parcel, ServicePurpose: "SYN-PURPOSE-1", Standing: standing, JudgedAt: at, WaitingSince: at,
		}
	}
	inForce := row("SYN-PARCEL-1", ports.ParcelRoutePlanInForce)
	inForce.ServiceProduct = "SYN-PROD-1"
	inForce.Candidates = []ports.RerouteSuggestionCandidateRow{
		{ID: "SYN-LINE-1@1", Outcome: "QUALIFIED"},
		{ID: "SYN-LINE-2@1", Outcome: "ELIMINATED", Reason: "SERVICE_AREA_EXCLUDES_ORIGIN/SYN-AREA-1@1"},
	}
	inForce.Plan = &ports.ParcelRoutePlanRow{
		Version: "SYN-PLAN-1#v2", Source: ports.ParcelRoutePlanFromReassessment, SelectedLine: "SYN-LINE-1@1", Strategy: "SYN-RS@1",
		EffectiveFrom: at, Rerouted: true, Applicability: "CURRENTLY_EFFECTIVE",
		Legs: []ports.RoutePlanLegCatalogueRow{leg("SYN-PLAN-1#v2#1", &ports.RoutePlanLegCostCatalogueRow{
			PlanReference: "SYN-PLAN-BUY/1", PolicyReference: "SYN-POLICY/1", HasPolicy: true, ComparisonAmount: "42.00",
			ComparisonCurrency: "CNY", FactsBasis: "DECLARED", EvaluationID: "SYN-EVAL-1",
		})},
	}
	inForce.Recheck = &ports.ParcelRouteRecheckRow{Reason: "FREEZE_FORM_UNCONFIGURED", TriggerOccurredAt: at.Add(time.Hour), SettledAt: at.Add(2 * time.Hour)}
	waiting := row("SYN-PARCEL-2", ports.ParcelRouteReroutePending)
	waiting.Plan = &ports.ParcelRoutePlanRow{
		Version: "SYN-PLAN-2#v1", Source: ports.ParcelRoutePlanFromInitialRoute, Strategy: "SYN-RS@1", EffectiveFrom: at,
		Applicability: "LAPSED", LeftAt: at.Add(3 * time.Hour), LeftBasis: "SYN-CLOSURE-7",
		Legs: []ports.RoutePlanLegCatalogueRow{leg("SYN-PLAN-2#v1#1", nil)},
	}
	waiting.WaitingSince = waiting.Plan.LeftAt
	tied := row("SYN-PARCEL-3", ports.ParcelRouteChoicePending)
	tied.NotFormed = &ports.ParcelRouteNotFormedPart{Reason: "CANDIDATES_TIED", TiedCandidates: []string{"SYN-LINE-A@1", "SYN-LINE-B@1"}}
	unformed := row("SYN-PARCEL-4", ports.ParcelRouteNotFormed)
	unformed.NotFormed = &ports.ParcelRouteNotFormedPart{
		Reason:       "CANDIDATE_COSTS_PENDING",
		PendingCosts: []ports.CandidateLegCostPendingRow{{Candidate: "SYN-LINE-A@1", Ordinal: 2, Cause: "EVALUATION_PENDING", Plan: "SYN-PLAN-BUY/1", Issues: []string{"EXCHANGE_RATE_UNRESOLVED"}}},
		Gaps:         []ports.InitialRouteEvidenceGapRow{{Reference: "SYN-GAP-1", Scope: "SYN-SCOPE", Affected: []string{"SYN-LINE-A@1"}, Reassessment: "SYN-WHEN-REGISTERED"}},
	}
	reviewed := row("SYN-PARCEL-6", ports.ParcelRouteNoCurrentRoute)
	reviewed.Review = &ports.ParcelRouteReviewRow{CandidateState: "CANDIDATE_REVIEW_UNDECIDED", ReviewedAt: at.Add(5 * time.Hour)}
	ended := row("SYN-PARCEL-7", ports.ParcelRouteConcluded)
	ended.Ended = &ports.ParcelServiceEndedPart{By: "FINAL", At: at.Add(6 * time.Hour)}
	reader := &standingReader{
		rows: []ports.ParcelRouteStandingRow{inForce, waiting, tied, unformed, row("SYN-PARCEL-5", ports.ParcelRouteNoCurrentRoute), reviewed, ended}, total: 7, next: "SYN-CURSOR",
		facets: cataloguepage.Facets{"recheckOpen": {{Value: "true", Count: 1}, {Value: "false", Count: 5}}},
	}
	recorder := httptest.NewRecorder()
	networkhttp.NewQueryParcelRouteStandingsEndpoint(grantedCatalogueIntake{tenant: "tenant-1", limit: 25}, reader).
		ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/route-parcel-standings", nil))
	if recorder.Code != http.StatusOK {
		t.Fatalf("答 %d %s", recorder.Code, recorder.Body.String())
	}
	assertContractFixture(t, "route_parcel_standings.json", recorder.Body.Bytes())

	last := routePlanBody(t, recorder)["standings"].([]any)[4].(map[string]any)
	for _, absent := range []string{"plan", "notFormed", "recheck", "serviceProduct", "candidates", "review", "ended"} {
		if _, present := last[absent]; present {
			t.Errorf("没有的格 %s 出现在答复里：%v", absent, last)
		}
	}
}

func TestTheParcelStandingsEndpointAnswersMethodAndReadFailures(t *testing.T) {
	serve := func(method string, reader *standingReader) *httptest.ResponseRecorder {
		recorder := httptest.NewRecorder()
		networkhttp.NewQueryParcelRouteStandingsEndpoint(grantedCatalogueIntake{tenant: "tenant-1", limit: 25}, reader).
			ServeHTTP(recorder, httptest.NewRequest(method, "/route-parcel-standings", nil))
		return recorder
	}
	if posted := (&standingReader{}); serve(http.MethodPost, posted).Code != http.StatusMethodNotAllowed || posted.called {
		t.Error("POST 没被拒，或触到了读口")
	}
	if code := serve(http.MethodGet, &standingReader{err: errors.New("寄了")}).Code; code != http.StatusInternalServerError {
		t.Errorf("读失败答 %d，应为 500", code)
	}
	if rows, listed := routePlanBody(t, serve(http.MethodGet, &standingReader{}))["standings"].([]any); !listed || len(rows) != 0 {
		t.Error("空册没答空数组")
	}
}
