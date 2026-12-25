package customshttp_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	customshttp "go.idp.xyz/idp-parcel/internal/customscompliance/adapters/http"
	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/customscompliance/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
)

type stubCaseRecords struct {
	records   []ports.CustomsCaseRecord
	err       error
	gotTenant string
	gotFilter []string
}

func (stub *stubCaseRecords) ListCustomsCases(
	_ context.Context, tenant domain.TenantID, _ customerscope.Visibility, _ int, query cataloguepage.Query,
) (cataloguepage.Result[ports.CustomsCaseRecord], error) {
	stub.gotTenant, stub.gotFilter = tenant.String(), query.Filters["case"]
	return cataloguepage.Result[ports.CustomsCaseRecord]{Rows: stub.records, Total: int64(len(stub.records))}, stub.err
}

// Covers: ADR-0055/ADR-0077 Decision 三 — 未授予（未配置 Intake）答 403，读口不被触到。
func TestUnconfiguredIntakeRefusesCustomsRecordQueries(t *testing.T) {
	for _, handler := range []http.Handler{
		customshttp.NewQueryCustomsCasesEndpoint(customshttp.UnconfiguredIntake{}, &stubCaseRecords{err: errors.New("reached")}),
	} {
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/customs-case-records", nil))
		if response.Code != http.StatusForbidden {
			t.Fatalf("status = %d, want 403", response.Code)
		}
	}
}

// Covers: 非 GET 答 405 + Allow。
func TestCustomsRecordQueriesRefuseNonGet(t *testing.T) {
	handler := customshttp.NewQueryCustomsCasesEndpoint(grantedCatalogueIntake{tenant: "T1", limit: 5}, &stubCaseRecords{})
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/customs-case-records", nil))
	if response.Code != http.StatusMethodNotAllowed || response.Header().Get("Allow") != http.MethodGet {
		t.Fatalf("status = %d allow = %q", response.Code, response.Header().Get("Allow"))
	}
}

// Covers: 租户只取自信封（请求自报的 tenant 是集外键，解码处就答 400，见
// TestCustomsCataloguesRefuseQueriesOutsideTheirDeclaration）；空册以空数组在场；按案件的窄口参数作 case 筛选维下传。
func TestCustomsCaseQueryTakesTenantFromEnvelopeAndAnswersEmptyArray(t *testing.T) {
	stub := &stubCaseRecords{}
	handler := customshttp.NewQueryCustomsCasesEndpoint(grantedCatalogueIntake{tenant: "T1", limit: 5}, stub)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/customs-case-records?case=CASE-1", nil))
	if response.Code != http.StatusOK || stub.gotTenant != "T1" || len(stub.gotFilter) != 1 || stub.gotFilter[0] != "CASE-1" {
		t.Fatalf("status = %d tenant = %q filter = %q", response.Code, stub.gotTenant, stub.gotFilter)
	}
	var body struct {
		Outcome string          `json:"outcome"`
		Cases   json.RawMessage `json:"cases"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Outcome != "CUSTOMS_CASES_LISTED" || string(body.Cases) != "[]" {
		t.Fatalf("空册没有以空数组在场：%s", response.Body.String())
	}
}

// Covers: ADR-0022 — 读不回是答案未形成（5xx），不伪装成空册。
func TestFailingCustomsCaseReadIsNoAnswer(t *testing.T) {
	handler := customshttp.NewQueryCustomsCasesEndpoint(
		grantedCatalogueIntake{tenant: "T1", limit: 5}, &stubCaseRecords{err: errors.New("down")})
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/customs-case-records", nil))
	if response.Code != http.StatusInternalServerError || problemCode(t, response) != "NO_ANSWER_FORMED" {
		t.Fatalf("status = %d body = %s", response.Code, response.Body.String())
	}
}

// Covers: ADR-0355 决定十一——案件读口带单据号；没有单据号的案件不带 documentNumber 这一格（不答空串、不拿案件标识顶），
// 另由 documentNumberAbsence 说是上线前开立还是建案时单据编号时区未配置。点名 `AT-CC-459`、`AT-CC-460`（读口半边）。
func TestCustomsCaseRecordsCarryTheDocumentNumberOrItsAbsence(t *testing.T) {
	stub := &stubCaseRecords{records: []ports.CustomsCaseRecord{
		{Case: "CASE-1", DocumentNumber: "CC-20261102-0001"},
		{Case: "CASE-2", DocumentNumberAbsence: "NUMBERING_TIME_ZONE_NOT_CONFIGURED"},
		{Case: "CASE-3", DocumentNumberAbsence: "ISSUED_BEFORE_NUMBERING"},
	}}
	handler := customshttp.NewQueryCustomsCasesEndpoint(grantedCatalogueIntake{tenant: "T1", limit: 5}, stub)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/customs-case-records", nil))
	var body struct {
		Cases []map[string]any `json:"cases"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil || response.Code != http.StatusOK || len(body.Cases) != 3 {
		t.Fatalf("%d %s %v", response.Code, response.Body.String(), err)
	}
	if body.Cases[0]["documentNumber"] != "CC-20261102-0001" {
		t.Fatalf("有号的案件：%v", body.Cases[0])
	}
	if _, absent := body.Cases[0]["documentNumberAbsence"]; absent {
		t.Fatalf("有号的案件带了无号情形：%v", body.Cases[0])
	}
	for i, want := range map[int]string{1: "NUMBERING_TIME_ZONE_NOT_CONFIGURED", 2: "ISSUED_BEFORE_NUMBERING"} {
		if _, present := body.Cases[i]["documentNumber"]; present || body.Cases[i]["documentNumberAbsence"] != want {
			t.Fatalf("无号的案件 %d：%v", i, body.Cases[i])
		}
	}
}

// 一张清关单带着下一步、各批的两道陈述、当前那一版与海关答过的，和关单前的核对；没有的那几格不在场，不写成空对象。
func TestCustomsCaseRecordsCarryTheNextStepAndEachUnitsCourse(t *testing.T) {
	at := time.Date(2026, 12, 25, 4, 0, 0, 0, time.UTC)
	stub := &stubCaseRecords{records: []ports.CustomsCaseRecord{
		{
			Case: "CASE-1", NextStep: ports.CaseClose, LastMovedAt: at,
			Units: []ports.DeclarationUnitRecord{{
				Unit: "SYN-DU-1", Versions: 2,
				Readiness:  &ports.UnitStatementRecord{Reference: "SYN-CHECK-1", StatedAt: at},
				Authority:  &ports.UnitStatementRecord{Reference: "SYN-GRANT@SYN-OPERATOR", StatedAt: at, RevokedBy: "SYN-OPERATOR", RevokedAt: at},
				Submission: &ports.SubmissionVersionRecord{Version: "SYN-V-2", IsCurrent: true},
				Results:    []ports.ExternalResultViewRecord{{Source: "SYN-RESULT-1", Standing: ports.ResultInForce, Unit: "SYN-DU-1", Case: "CASE-1"}},
			}},
			Checklist: &ports.CaseChecklistRecord{RegisteredAt: at, Items: []ports.CaseChecklistItemRecord{{Obligation: "放行", State: "CONCLUDED", AppliesFrom: at}}},
		},
		{Case: "CASE-2", NextStep: ports.CaseDeclare, LastMovedAt: at, Units: []ports.DeclarationUnitRecord{{Unit: "SYN-DU-2"}}},
	}}
	response := httptest.NewRecorder()
	customshttp.NewQueryCustomsCasesEndpoint(grantedCatalogueIntake{tenant: "T1", limit: 5}, stub).
		ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/customs-case-records", nil))
	var body struct {
		Cases []map[string]any `json:"cases"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil || len(body.Cases) != 2 {
		t.Fatalf("答复读不出两张：%v %s", err, response.Body.String())
	}
	full, bare := body.Cases[0], body.Cases[1]
	unit := full["units"].([]any)[0].(map[string]any)
	if full["nextStep"] != "CLOSE" || full["lastMovedAt"] != "2026-12-25T04:00:00Z" ||
		unit["versions"] != float64(2) || unit["submission"].(map[string]any)["version"] != "SYN-V-2" ||
		unit["readiness"].(map[string]any)["reference"] != "SYN-CHECK-1" ||
		unit["authority"].(map[string]any)["revokedBy"] != "SYN-OPERATOR" ||
		unit["results"].([]any)[0].(map[string]any)["standing"] != "IN_FORCE" ||
		full["checklist"].(map[string]any)["items"].([]any)[0].(map[string]any)["obligation"] != "放行" {
		t.Errorf("走了一程的那张走样：%v", full)
	}
	// 这一口不查复测：给个空的会被读成查过了、没有变。
	if _, present := unit["submission"].(map[string]any)["measurementsNow"]; present {
		t.Errorf("没查过复测却带了那一格：%v", unit["submission"])
	}
	plain := bare["units"].([]any)[0].(map[string]any)
	for _, key := range []string{"readiness", "authority", "submission"} {
		if _, present := plain[key]; present {
			t.Errorf("还没有的 %s 却在场：%v", key, plain)
		}
	}
	if _, present := bare["checklist"]; present || len(plain["results"].([]any)) != 0 {
		t.Errorf("还没核对、没答复的那张走样：%v", bare)
	}
}
