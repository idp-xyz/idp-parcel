package visibilityhttp_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	visibilityhttp "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/http"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/application"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
)

// placerStub 记下收到的两种命令，按备好的结果作答：端点测试只看载荷怎么解、按哪一种决定认证。
type placerStub struct {
	established application.EstablishCaseCommand
	attached    application.AttachSignalCommand
}

func (stub *placerStub) Establish(_ context.Context, command application.EstablishCaseCommand) (application.PlaceSignalResult, error) {
	stub.established = command
	return application.PlaceSignalResult{}, nil
}

func (stub *placerStub) Attach(_ context.Context, command application.AttachSignalCommand) (application.PlaceSignalResult, error) {
	stub.attached = command
	return application.PlaceSignalResult{}, nil
}

// Covers: 立案按案件接单认证、并进已有案件按案件归并认证；经办人只取认证结果，载荷自报一格即拒；标识立不起来 400，没令牌 401；
// 编排交回没有名字的结果时答 500，不编一个。
func TestTheSignalPlacementFacesAuthenticateUnderTheCaseDecisionKinds(t *testing.T) {
	var asked []visibilityhttp.OperatorDecision
	intake, err := visibilityhttp.NewOperatorDecisionIntake(caseDecisionAuthenticator{asked: &asked})
	if err != nil {
		t.Fatal(err)
	}
	stub := &placerStub{}
	establish, attach := visibilityhttp.NewEstablishExceptionCaseEndpoint(intake, stub), visibilityhttp.NewAttachSignalToCaseEndpoint(intake, stub)
	body := func(extra map[string]any) string {
		payload := map[string]any{"parcel": "SYN-PARCEL-1", "signalKind": "DELIVERY_FAILED", "episodeId": "EPS-1", "grounds": "收件人没收到"}
		for key, value := range extra {
			payload[key] = value
		}
		raw, _ := json.Marshal(payload)
		return string(raw)
	}
	if status, _ := serveRaw(t, establish, "", body(map[string]any{"responsibleTeam": "SYN-TEAM"})); status != http.StatusUnauthorized {
		t.Fatalf("没令牌 = %d", status)
	}
	asked = nil
	if status, raw := serveRaw(t, establish, "token", body(map[string]any{"responsibleTeam": "SYN-TEAM", "takeUp": true})); status != http.StatusInternalServerError {
		t.Fatalf("没有名字的结果 = %d %s", status, raw)
	}
	if stub.established.Operator != "https://issuer#alice" || !stub.established.TakeUp || stub.established.Team.String() != "SYN-TEAM" || stub.established.Grounds != "收件人没收到" {
		t.Fatalf("立案命令 = %+v", stub.established)
	}
	if status, _ := serveRaw(t, attach, "token", body(map[string]any{"caseId": "CASE-1"})); status != http.StatusInternalServerError || stub.attached.Case.String() != "CASE-1" {
		t.Fatalf("并案 = %d %+v", status, stub.attached)
	}
	if len(asked) != 2 || asked[0] != visibilityhttp.OperatorDecisionExceptionCaseTakeUp || asked[1] != visibilityhttp.OperatorDecisionExceptionCaseMerge {
		t.Fatalf("认证的种类 = %v", asked)
	}
	for name, raw := range map[string]string{
		"自报经办人": body(map[string]any{"responsibleTeam": "SYN-TEAM", "operator": "mallory"}),
		"没指名组":  body(nil),
	} {
		if status, _ := serveRaw(t, establish, "token", raw); status != http.StatusBadRequest {
			t.Fatalf("%s = %d, want 400", name, status)
		}
	}
}

// Covers: 案件证据读口——逐项带案件上管它叫什么、来源、评价与披露版本；案件看不见或不在册答 CASE_NOT_FOUND；没有证据的案件答空数组，
// 不答 null；没给案件标识 400。
func TestCaseEvidenceIsListedForAVisibleCase(t *testing.T) {
	at := time.Date(2026, 11, 13, 2, 0, 0, 0, time.UTC)
	reader := &caseReaderDouble{evidence: map[string][]ports.CaseEvidenceRow{
		"CASE-1": {{
			EvidenceID: "EV-1", Label: "签收单照片", CitedBy: "https://issuer#alice", CitedAt: at, Provider: "SYN-CARRIER",
			ContentDigest: "sha256:1", SubmittedAt: at, Appraisal: domain.EvidenceCredited.String(), AppraisalBasis: "与轨迹对得上",
			AppraisedBy: "https://issuer#bob", AppraisedAt: &at,
			Disclosures: []ports.EvidenceDisclosureRow{{Scope: "给客户", RedactedDigest: "sha256:2", PreparedAt: at}},
		}},
		"CASE-2": {},
	}}
	endpoint := visibilityhttp.NewQueryCaseEvidenceEndpoint(operationsIntakeDouble{query: operationsScope(t)}, reader)
	get := func(target string) (int, map[string]any) {
		recorder := httptest.NewRecorder()
		endpoint.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, target, nil))
		var decoded map[string]any
		if err := json.Unmarshal(recorder.Body.Bytes(), &decoded); err != nil {
			t.Fatalf("响应不是 JSON：%v（%s）", err, recorder.Body)
		}
		return recorder.Code, decoded
	}
	status, answer := get("/exception-case-evidence?case=CASE-1")
	items, _ := answer["evidence"].([]any)
	if status != http.StatusOK || answer["outcome"] != "CASE_EVIDENCE_LISTED" || len(items) != 1 {
		t.Fatalf("证据 = %d %v", status, answer)
	}
	item := items[0].(map[string]any)
	if item["label"] != "签收单照片" || item["appraisal"] != "CREDITED" || item["appraisedAt"] != "2026-11-13T02:00:00Z" || len(item["disclosures"].([]any)) != 1 {
		t.Fatalf("一项 = %v", item)
	}
	if _, answer := get("/exception-case-evidence?case=CASE-2"); answer["evidence"] == nil {
		t.Fatalf("没有证据的案件 = %v, want 空数组", answer)
	}
	if status, answer := get("/exception-case-evidence?case=CASE-9"); status != http.StatusOK || answer["outcome"] != "CASE_NOT_FOUND" {
		t.Fatalf("不在册 = %d %v", status, answer)
	}
	if status, _ := get("/exception-case-evidence"); status != http.StatusBadRequest {
		t.Fatalf("没给案件 = %d, want 400", status)
	}
}
