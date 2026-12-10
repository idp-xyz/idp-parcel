package identityhttp_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	identityhttp "go.idp.xyz/idp-parcel/internal/accessidentity/adapters/http"
)

// 本文件证准入现状查阅口：租户只取自认证结果、时刻取钟；逐对转写族、能力、事实类型、现状与对象范围，对象范围只在对照生效时
// 在场；权威串没配答 configured=false 与空数组；读不动答 500 NO_ANSWER_FORMED，不折成「都没放行」；认证失败各格同作业设备册。

var coverageAt = time.Date(2026, 12, 10, 8, 0, 0, 0, time.UTC)

type coverageFake struct {
	answer accessidentity.AdmissionCoverageAnswer
	err    error
	tenant string
	at     time.Time
	calls  int
}

func (fake *coverageFake) AdmissionCoverage(_ context.Context, tenantID string, at time.Time) (accessidentity.AdmissionCoverageAnswer, error) {
	fake.calls++
	fake.tenant, fake.at = tenantID, at
	return fake.answer, fake.err
}

func coverageHandler(t *testing.T, authenticator identityhttp.OperatorCatalogueAuthenticator, coverage accessidentity.AdmissionCoverage) http.Handler {
	t.Helper()
	handler, err := identityhttp.NewQueryAdmissionCoverageEndpoint(authenticator, coverage, func() time.Time { return coverageAt })
	if err != nil {
		t.Fatal(err)
	}
	return handler
}

func serveCoverage(handler http.Handler, method string) *httptest.ResponseRecorder {
	request := httptest.NewRequest(method, identityhttp.AdmissionCoveragePath+"?tenant=SYN-TENANT-OTHER", nil)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	return response
}

func TestQueryAdmissionCoverageTranscribesEveryStandingForTheEnvelopeTenant(t *testing.T) {
	load := accessidentity.AdmissionRequirement{Capability: "OPERATION_DECISION", FactKind: "LOAD_ASSIGNMENT"}
	pick := accessidentity.AdmissionRequirement{Capability: "WORK_FACT_REGISTRATION", FactKind: "PICK"}
	coverage := &coverageFake{answer: accessidentity.AdmissionCoverageAnswer{Configured: true, Standings: []accessidentity.AdmissionStanding{
		{Family: accessidentity.AdmissionFamilyOperationDecision, Requirement: load, Kind: accessidentity.AdmissionAdmitted, ObjectScope: "SYN-SCOPE-A"},
		{Family: accessidentity.AdmissionFamilyWorkFact, Requirement: pick, Kind: accessidentity.AdmissionNotMapped},
	}}}
	response := serveCoverage(coverageHandler(t, authenticatorFake{tenant: "SYN-TENANT-01"}, coverage), http.MethodGet)
	if response.Code != http.StatusOK {
		t.Fatalf("status %d body %s", response.Code, response.Body.String())
	}
	if coverage.tenant != "SYN-TENANT-01" || !coverage.at.Equal(coverageAt) {
		t.Fatalf("问的是租户 %q、时刻 %v，want 信封上的租户与钟上那一刻", coverage.tenant, coverage.at)
	}
	var body map[string]any
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	want := map[string]any{
		"outcome":    "ADMISSION_COVERAGE_ANSWERED",
		"configured": true,
		"at":         "2026-12-10T08:00:00Z",
		"requirements": []any{
			map[string]any{"family": "OPERATION_DECISION", "capability": "OPERATION_DECISION", "factKind": "LOAD_ASSIGNMENT", "standing": "ADMITTED", "objectScope": "SYN-SCOPE-A"},
			map[string]any{"family": "WORK_FACT", "capability": "WORK_FACT_REGISTRATION", "factKind": "PICK", "standing": "NOT_MAPPED"},
		},
	}
	if !reflect.DeepEqual(body, want) {
		t.Fatalf("答复 %s", response.Body.String())
	}
}

func TestQueryAdmissionCoverageUnconfiguredAuthorityIsAnAnswer(t *testing.T) {
	response := serveCoverage(coverageHandler(t, authenticatorFake{tenant: "SYN-TENANT-01"}, accessidentity.UnconfiguredAdmissionCoverage{}), http.MethodGet)
	if response.Code != http.StatusOK {
		t.Fatalf("status %d body %s", response.Code, response.Body.String())
	}
	var body map[string]any
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	want := map[string]any{"outcome": "ADMISSION_COVERAGE_ANSWERED", "configured": false, "requirements": []any{}}
	if !reflect.DeepEqual(body, want) {
		t.Fatalf("答复 %s，want configured=false、空数组、不带时刻", response.Body.String())
	}
}

func TestQueryAdmissionCoverageAnswerGrades(t *testing.T) {
	for _, testCase := range []struct {
		err    error
		status int
		code   string
	}{
		{accessidentity.ErrAccessChannelNotConfigured, http.StatusForbidden, "ACCESS_CHANNEL_NOT_CONFIGURED"},
		{accessidentity.ErrCredentialRejected, http.StatusUnauthorized, "OPERATOR_CREDENTIAL_REJECTED"},
		{accessidentity.ErrOperatorNotGranted, http.StatusForbidden, "OPERATOR_NOT_GRANTED"},
		{accessidentity.ErrOperatorRegistryUnavailable, http.StatusServiceUnavailable, "IDENTITY_DEPENDENCY_UNAVAILABLE"},
	} {
		coverage := &coverageFake{}
		response := serveCoverage(coverageHandler(t, authenticatorFake{err: testCase.err}, coverage), http.MethodGet)
		if response.Code != testCase.status || problemCode(t, response) != testCase.code || coverage.calls != 0 {
			t.Fatalf("%v：%d %s，读了 %d 次", testCase.err, response.Code, response.Body.String(), coverage.calls)
		}
	}
	broken := serveCoverage(coverageHandler(t, authenticatorFake{tenant: "SYN-TENANT-01"}, &coverageFake{err: errors.New("synthetic outage")}), http.MethodGet)
	if broken.Code != http.StatusInternalServerError || problemCode(t, broken) != "NO_ANSWER_FORMED" {
		t.Fatalf("读不动 = %d %s", broken.Code, broken.Body.String())
	}
	post := serveCoverage(coverageHandler(t, authenticatorFake{tenant: "SYN-TENANT-01"}, &coverageFake{}), http.MethodPost)
	if post.Code != http.StatusMethodNotAllowed || post.Header().Get("Allow") != http.MethodGet {
		t.Fatalf("POST = %d %s", post.Code, post.Body.String())
	}
	unwired := serveCoverage(identityhttp.AdmissionCoverageHandler(nil), http.MethodGet)
	if unwired.Code != http.StatusForbidden || problemCode(t, unwired) != "ACCESS_CHANNEL_NOT_CONFIGURED" {
		t.Fatalf("没装 = %d %s", unwired.Code, unwired.Body.String())
	}
	if _, err := identityhttp.NewQueryAdmissionCoverageEndpoint(authenticatorFake{}, nil, time.Now); err == nil {
		t.Fatal("缺读件也建成了")
	}
}
