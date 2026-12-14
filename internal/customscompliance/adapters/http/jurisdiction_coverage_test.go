package customshttp_test

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	customshttp "go.idp.xyz/idp-parcel/internal/customscompliance/adapters/http"
	"go.idp.xyz/idp-parcel/internal/customscompliance/application"
	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/customscompliance/ports"
)

type coverageRegistrarStub struct {
	outcome application.CaseConfigurationOutcome
	got     application.RegisterJurisdictionCoverageCommand
	called  bool
}

func (stub *coverageRegistrarStub) Handle(_ context.Context, command application.RegisterJurisdictionCoverageCommand) (application.CaseConfigurationOutcome, error) {
	stub.called, stub.got = true, command
	return stub.outcome, nil
}

const coverageRegistrationBody = `{"jurisdictionRef": "SYN-JUR-UNION", "appliesFrom": "2026-01-01T00:00:00Z", "countries": ["FR", "DE"], "basis": "SYN-BASIS-UNION"}`

func postCoverage(t *testing.T, registrar *coverageRegistrarStub, token, body string) *httptest.ResponseRecorder {
	t.Helper()
	intake, err := customshttp.NewOperatorRegistryIntake(registryAuthenticator{})
	if err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequest(http.MethodPost, "/customs-jurisdiction-coverage-registrations", strings.NewReader(body))
	if token != "" {
		request.Header.Set("Authorization", "Bearer "+token)
	}
	response := httptest.NewRecorder()
	customshttp.NewRegisterJurisdictionCoverageEndpoint(intake, registrar).ServeHTTP(response, request)
	return response
}

// 登记口把租户与登记人取自认证结果，内容取自批文；没有令牌、坏批文都到不了编排；未配置的渠道一律答未配置。
func TestJurisdictionCoverageRegistrationTakesTenantAndRegistrantFromTheCredential(t *testing.T) {
	registrar := &coverageRegistrarStub{outcome: application.ConfigurationRegistered}
	response := postCoverage(t, registrar, "t", coverageRegistrationBody)
	if response.Code != http.StatusCreated || !strings.Contains(response.Body.String(), `"REGISTERED"`) {
		t.Fatalf("登记：%d %s", response.Code, response.Body.String())
	}
	if registrar.got.TenantID.String() != "SYN-TENANT-01" || registrar.got.RegisteredBy != "https://id.syn.example/dex#SYN-OPERATOR-01" ||
		registrar.got.Jurisdiction.String() != "SYN-JUR-UNION" || len(registrar.got.Countries) != 2 {
		t.Fatalf("命令 = %+v", registrar.got)
	}

	for name, attempt := range map[string]struct {
		token, body string
		status      int
	}{
		"没有令牌":  {"", coverageRegistrationBody, http.StatusUnauthorized},
		"目录外的码": {"t", strings.Replace(coverageRegistrationBody, `"DE"`, `"ZZ"`, 1), http.StatusBadRequest},
		"自报租户":  {"t", `{"tenantId": "SYN-TENANT-02"}`, http.StatusBadRequest},
	} {
		refused := &coverageRegistrarStub{}
		if response := postCoverage(t, refused, attempt.token, attempt.body); response.Code != attempt.status || refused.called {
			t.Errorf("%s：status = %d called = %v", name, response.Code, refused.called)
		}
	}

	unconfigured := httptest.NewRecorder()
	customshttp.NewRegisterJurisdictionCoverageEndpoint(customshttp.UnconfiguredIntake{}, &coverageRegistrarStub{}).
		ServeHTTP(unconfigured, httptest.NewRequest(http.MethodPost, "/customs-jurisdiction-coverage-registrations", strings.NewReader(coverageRegistrationBody)))
	if unconfigured.Code != http.StatusForbidden || !strings.Contains(unconfigured.Body.String(), "ACCESS_CHANNEL_NOT_CONFIGURED") {
		t.Fatalf("未配置：%d %s", unconfigured.Code, unconfigured.Body.String())
	}
}

type coverageCatalogueStub struct {
	entries  []ports.JurisdictionCoverageEntry
	err      error
	gotAt    time.Time
	gotLimit int
}

func (stub *coverageCatalogueStub) ListJurisdictionCoverages(
	_ context.Context, _ domain.TenantID, at time.Time, limit int,
) ([]ports.JurisdictionCoverageEntry, error) {
	stub.gotAt, stub.gotLimit = at, limit
	return stub.entries, stub.err
}

type fixedCoverageClock struct{}

func (fixedCoverageClock) Now() time.Time { return catalogueBaseAt }

func coverageEntry(t *testing.T, jurisdiction string, from time.Time, inForce bool, registeredBy string, countries ...string) ports.JurisdictionCoverageEntry {
	t.Helper()
	reference, err := domain.NewRegulatoryJurisdictionReference(jurisdiction)
	if err != nil {
		t.Fatal(err)
	}
	coverage, err := domain.NewJurisdictionCoverage(reference, from, countries, "SYN-BASIS-COVERAGE")
	if err != nil {
		t.Fatal(err)
	}
	return ports.JurisdictionCoverageEntry{Coverage: coverage, RegisteredBy: registeredBy, RegisteredAt: catalogueBaseAt, InForce: inForce}
}

// 查阅口逐版透出，按此刻标生效的一版；多问一行来分「恰好列完」与「还有没列的」；读不动答 500，不交空册。
func TestJurisdictionCoverageQueryListsEachVersionAndMarksTruncation(t *testing.T) {
	serve := func(stub *coverageCatalogueStub, method string) *httptest.ResponseRecorder {
		response := httptest.NewRecorder()
		customshttp.NewQueryJurisdictionCoveragesEndpoint(grantedCatalogueIntake{tenant: "SYN-TENANT-01", limit: 2}, stub, fixedCoverageClock{}).
			ServeHTTP(response, httptest.NewRequest(method, "/customs-jurisdiction-coverages", nil))
		return response
	}
	stub := &coverageCatalogueStub{entries: []ports.JurisdictionCoverageEntry{
		coverageEntry(t, "SYN-JUR-UNION", catalogueBaseAt.AddDate(-1, 0, 0), true, "SYN-ISSUER#SYN-OPERATOR-01", "FR", "DE"),
		coverageEntry(t, "SYN-JUR-UNION", catalogueBaseAt.AddDate(-2, 0, 0), false, "", "DE"),
	}}
	response := serve(stub, http.MethodGet)
	if response.Code != http.StatusOK || stub.gotLimit != 3 || !stub.gotAt.Equal(catalogueBaseAt) {
		t.Fatalf("status = %d limit = %d at = %v", response.Code, stub.gotLimit, stub.gotAt)
	}
	body := response.Body.String()
	for _, want := range []string{
		`"outcome":"JURISDICTION_COVERAGES_LISTED"`, `"truncated":false`, `"jurisdiction":"SYN-JUR-UNION"`,
		`"countries":["DE","FR"]`, `"inForce":true`, `"registeredBy":"SYN-ISSUER#SYN-OPERATOR-01"`, `"inForce":false`, `"basis":"SYN-BASIS-COVERAGE"`,
	} {
		if !strings.Contains(body, want) {
			t.Errorf("答复缺 %s：%s", want, body)
		}
	}
	if strings.Count(body, `"registeredBy"`) != 1 {
		t.Errorf("受控命令登的那一版不该带登记人：%s", body)
	}

	stub.entries = append(stub.entries, coverageEntry(t, "SYN-JUR-ZED", catalogueBaseAt.AddDate(-1, 0, 0), true, "", "SG"))
	if body := serve(stub, http.MethodGet).Body.String(); !strings.Contains(body, `"truncated":true`) || strings.Contains(body, "SYN-JUR-ZED") {
		t.Errorf("多出的一行只用来标截断：%s", body)
	}
	if body := serve(&coverageCatalogueStub{}, http.MethodGet).Body.String(); !strings.Contains(body, `"coverages":[]`) {
		t.Errorf("空册要交空数组：%s", body)
	}
	if response := serve(&coverageCatalogueStub{err: errors.New("SYN-DOWN")}, http.MethodGet); response.Code != http.StatusInternalServerError {
		t.Errorf("读不动 = %d", response.Code)
	}
	if response := serve(stub, http.MethodPost); response.Code != http.StatusMethodNotAllowed {
		t.Errorf("POST = %d", response.Code)
	}
}
