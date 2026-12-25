package nodeopshttp_test

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	nodeopshttp "go.idp.xyz/idp-parcel/internal/nodeoperations/adapters/http"
	"go.idp.xyz/idp-parcel/internal/nodeoperations/domain"
)

type stubWindowCatalogue struct {
	windows []domain.PreAdviceValidityWindow
	asked   []domain.TenantID
	err     error
}

func (stub *stubWindowCatalogue) ListPreAdviceWindows(_ context.Context, tenant domain.TenantID) ([]domain.PreAdviceValidityWindow, error) {
	stub.asked = append(stub.asked, tenant)
	return stub.windows, stub.err
}

func getWindows(intake nodeopshttp.CatalogueQueryIntake, catalogue *stubWindowCatalogue) *httptest.ResponseRecorder {
	response := httptest.NewRecorder()
	nodeopshttp.NewQueryPreAdviceWindowsEndpoint(intake, catalogue).ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/node-operations-pre-advice-windows", nil))
	return response
}

// Covers: 时窗册的查阅读——逐行带两个时长、起止与收口，次序照册；没登过是空列表不是 null；信封不过不读册；册读不动不冒充空册。
func TestPreAdviceWindowsAreListedWithTheirClosures(t *testing.T) {
	jan, jul := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC), time.Date(2026, 7, 1, 0, 0, 0, 0, time.UTC)
	form := func(from time.Time, lead time.Duration) domain.PreAdviceValidityWindow {
		window, err := domain.FormPreAdviceValidityWindow(domain.PreAdviceValidityWindowSpec{
			TenantID: scopeMust(t, domain.NewTenantID, "SYN-TENANT-01"), Lead: lead, Grace: 6 * time.Hour, EffectiveFrom: from, Basis: "SYN-BASIS", RegisteredAt: jan,
		})
		if err != nil {
			t.Fatal(err)
		}
		return window
	}
	closure, err := domain.FormPreAdviceWindowClosure(domain.PreAdviceWindowClosureSpec{
		TenantID: scopeMust(t, domain.NewTenantID, "SYN-TENANT-01"), WindowFrom: jan, ClosedAt: jul, Basis: "SYN-NEXT", RegisteredAt: jul,
	})
	if err != nil {
		t.Fatal(err)
	}
	closed, err := form(jan, 24*time.Hour).Close(closure)
	if err != nil {
		t.Fatal(err)
	}

	catalogue := &stubWindowCatalogue{windows: []domain.PreAdviceValidityWindow{form(jul, 48*time.Hour), closed}}
	const want = `{"outcome":"PRE_ADVICE_WINDOWS_LISTED","windows":[` +
		`{"leadMinutes":2880,"graceMinutes":360,"effectiveFrom":"2026-07-01T00:00:00Z","basis":"SYN-BASIS","registeredAt":"2026-01-01T00:00:00Z"},` +
		`{"leadMinutes":1440,"graceMinutes":360,"effectiveFrom":"2026-01-01T00:00:00Z","basis":"SYN-BASIS","registeredAt":"2026-01-01T00:00:00Z",` +
		`"closure":{"closedAt":"2026-07-01T00:00:00Z","basis":"SYN-NEXT","registeredAt":"2026-07-01T00:00:00Z"}}]}`
	if response := getWindows(grantedIntake(), catalogue); response.Code != http.StatusOK || trimmed(response) != want {
		t.Fatalf("status = %d body = %s", response.Code, response.Body.String())
	}
	if len(catalogue.asked) != 1 {
		t.Fatalf("读册 %d 次", len(catalogue.asked))
	}
	if response := getWindows(grantedIntake(), &stubWindowCatalogue{}); trimmed(response) != `{"outcome":"PRE_ADVICE_WINDOWS_LISTED","windows":[]}` {
		t.Fatalf("没登过的 = %s", response.Body.String())
	}
	refused := &stubWindowCatalogue{}
	if response := getWindows(nodeopshttp.UnconfiguredIntake{}, refused); response.Code != http.StatusForbidden || len(refused.asked) != 0 {
		t.Fatalf("信封不过的 = %d，读册 %d 次", response.Code, len(refused.asked))
	}
	if response := getWindows(grantedIntake(), &stubWindowCatalogue{err: errors.New("register unreachable")}); response.Code != http.StatusInternalServerError {
		t.Fatalf("册读不动的 = %d", response.Code)
	}
}

func trimmed(response *httptest.ResponseRecorder) string {
	body := response.Body.String()
	for len(body) > 0 && body[len(body)-1] == '\n' {
		body = body[:len(body)-1]
	}
	return body
}
