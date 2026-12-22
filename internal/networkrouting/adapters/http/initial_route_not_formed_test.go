package networkhttp_test

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	networkhttp "go.idp.xyz/idp-parcel/internal/networkrouting/adapters/http"
	"go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	"go.idp.xyz/idp-parcel/internal/networkrouting/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
)

type notFormedReader struct {
	rows   []ports.InitialRouteNotFormedCatalogueRow
	next   string
	total  int64
	err    error
	called bool
	tenant domain.TenantID
	limit  int
	query  cataloguepage.Query
}

func (reader *notFormedReader) ListInitialRoutesNotFormed(
	_ context.Context, tenant domain.TenantID, _ customerscope.Visibility, limit int, query cataloguepage.Query,
) (cataloguepage.Result[ports.InitialRouteNotFormedCatalogueRow], error) {
	reader.called, reader.tenant, reader.limit, reader.query = true, tenant, limit, query
	return cataloguepage.Result[ports.InitialRouteNotFormedCatalogueRow]{Rows: reader.rows, Next: reader.next, Total: reader.total}, reader.err
}

// Covers: 「没定出路线」读面逐行透出判断键、未形成原因原词与头一处缺口；不在场的缺口不出键；空册答空数组；读不回答 500。
func TestTheNotFormedReadFaceListsParcelsWithTheirReason(t *testing.T) {
	settledAt := time.Date(2026, 12, 10, 9, 0, 0, 0, time.UTC)
	reader := &notFormedReader{rows: []ports.InitialRouteNotFormedCatalogueRow{{
		CustomerAccountID: "SYN-CUST-1", ShipmentRequestID: "SYN-REQ-1", AcceptanceBaseline: "SYN-REQ-1/v1",
		DeclaredParcelID: "SYN-PARCEL-1", ServicePurpose: "NETWORK_SERVICE", Reason: "CANDIDATE_COSTS_PENDING",
		PendingCosts: []ports.CandidateLegCostPendingRow{{
			Candidate: "SYN-LINE-A@1", Ordinal: 2, Cause: "EVALUATION_PENDING", Plan: "SYN-PLAN-01/1",
			Issues: []string{"EXCHANGE_RATE_UNRESOLVED"},
		}},
		AcceptedAt: settledAt.Add(-time.Hour), SettledAt: settledAt,
	}}}
	response := httptest.NewRecorder()
	networkhttp.NewQueryInitialRoutesNotFormedEndpoint(readIntake{}, reader).
		ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/route-initial-routes-not-formed", nil))
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d %s", response.Code, response.Body.String())
	}
	text := response.Body.String()
	for _, want := range []string{
		`"outcome":"INITIAL_ROUTES_NOT_FORMED_LISTED"`, `"shipmentRequestId":"SYN-REQ-1"`, `"declaredParcelId":"SYN-PARCEL-1"`,
		`"reason":"CANDIDATE_COSTS_PENDING"`,
		`"candidate":"SYN-LINE-A@1","ordinal":2,"cause":"EVALUATION_PENDING","plan":"SYN-PLAN-01/1","issues":["EXCHANGE_RATE_UNRESOLVED"]`,
		`"settledAt":"2026-12-10T09:00:00Z"`,
	} {
		if !strings.Contains(text, want) {
			t.Errorf("响应缺 %s：%s", want, text)
		}
	}
	if strings.Contains(text, `"gaps"`) {
		t.Errorf("没有证据缺口却出了 gaps 键：%s", text)
	}
	if reader.tenant.String() != "SYN-TENANT-01" || reader.limit != 200 {
		t.Fatalf("读口收到 tenant=%q limit=%d", reader.tenant, reader.limit)
	}

	empty := httptest.NewRecorder()
	networkhttp.NewQueryInitialRoutesNotFormedEndpoint(readIntake{}, &notFormedReader{}).
		ServeHTTP(empty, httptest.NewRequest(http.MethodGet, "/route-initial-routes-not-formed", nil))
	if !strings.Contains(empty.Body.String(), `"notFormed":[]`) {
		t.Fatalf("空册 = %s", empty.Body.String())
	}
	failing := httptest.NewRecorder()
	networkhttp.NewQueryInitialRoutesNotFormedEndpoint(readIntake{}, &notFormedReader{err: errors.New("boom")}).
		ServeHTTP(failing, httptest.NewRequest(http.MethodGet, "/route-initial-routes-not-formed", nil))
	if failing.Code != http.StatusInternalServerError || errorCodeOf(t, failing) != "NO_ANSWER_FORMED" {
		t.Fatalf("读不回：%d %s", failing.Code, failing.Body.String())
	}
}
