package settlementhttp_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	settlementhttp "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/http"
)

// resumerDouble 记下交给它的那一次续办，交回预设的答案。
type resumerDouble struct {
	got    *settlementhttp.EvaluationResumeRequest
	answer settlementhttp.EvaluationResumeAnswer
	err    error
}

func (double resumerDouble) ResumeEvaluation(_ context.Context, request settlementhttp.EvaluationResumeRequest) (settlementhttp.EvaluationResumeAnswer, error) {
	*double.got = request
	return double.answer, double.err
}

func postResume(t *testing.T, resumer settlementhttp.EvaluationResumer, token, body string) *httptest.ResponseRecorder {
	t.Helper()
	intake, err := settlementhttp.NewOperatorRegistryIntake(registryAuthenticator{})
	if err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequest(http.MethodPost, "/settlement-evaluation-resumes", strings.NewReader(body))
	if token != "" {
		request.Header.Set("Authorization", "Bearer "+token)
	}
	recorder := httptest.NewRecorder()
	settlementhttp.NewResumeEvaluationEndpoint(intake, resumer).ServeHTTP(recorder, request)
	return recorder
}

const sellResume = `{"direction":"SELL","parcel":"SYN-PARCEL-01","resumeReference":"SYN-RESUME-01"}`

// Covers: 租户取认证结果注入载荷，逐件答案原名过线；发出了新请求带它的标识，又停下带新停因。
func TestEvaluationResumeInjectsTheTenantAndListsEachItem(t *testing.T) {
	var got settlementhttp.EvaluationResumeRequest
	resumer := resumerDouble{got: &got, answer: settlementhttp.EvaluationResumeAnswer{Accepted: true, Items: []settlementhttp.ResumedEvaluation{
		{Kind: "SELL_REQUEST", Cause: "PRICING_INPUT_UNAVAILABLE", Result: "RESUMED", Request: "SYN-SELL-REQ-02"},
		{Kind: "SELL_INITIATION", Cause: "SELL_BILLING_MOMENT_NOT_ADOPTED", Result: "STILL_STALLED", StillStalledOn: "SELL_BILLING_MOMENT_NOT_ADOPTED"},
	}}}
	recorder := postResume(t, resumer, "token", sellResume)
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, body %s", recorder.Code, recorder.Body)
	}
	var document map[string]string
	if err := json.Unmarshal(got.Document, &document); err != nil {
		t.Fatal(err)
	}
	if got.Tenant.String() != clientTenant || document["tenantId"] != clientTenant || document["parcel"] != "SYN-PARCEL-01" {
		t.Fatalf("request = %+v document = %v", got, document)
	}
	want := `{"outcome":"OPERATOR_RESUME_DONE","items":[` +
		`{"kind":"SELL_REQUEST","cause":"PRICING_INPUT_UNAVAILABLE","result":"RESUMED","request":"SYN-SELL-REQ-02"},` +
		`{"kind":"SELL_INITIATION","cause":"SELL_BILLING_MOMENT_NOT_ADOPTED","result":"STILL_STALLED","stillStalledOn":"SELL_BILLING_MOMENT_NOT_ADOPTED"}]}`
	if strings.TrimSpace(recorder.Body.String()) != want {
		t.Fatalf("body = %s", recorder.Body)
	}
}

// Covers: 一件都没有也是办过——空数组而不是缺席；命令立不住是业务答案，不是坏报文。
func TestEvaluationResumeAnswersNothingWaitingAndNotAcceptedAsBusinessOutcomes(t *testing.T) {
	var got settlementhttp.EvaluationResumeRequest
	recorder := postResume(t, resumerDouble{got: &got, answer: settlementhttp.EvaluationResumeAnswer{Accepted: true}}, "token", sellResume)
	if recorder.Code != http.StatusOK || strings.TrimSpace(recorder.Body.String()) != `{"outcome":"OPERATOR_RESUME_DONE","items":[]}` {
		t.Fatalf("status = %d, body = %s", recorder.Code, recorder.Body)
	}
	recorder = postResume(t, resumerDouble{got: &got}, "token", sellResume)
	if recorder.Code != http.StatusOK || !strings.Contains(recorder.Body.String(), `"outcome":"OPERATOR_RESUME_NOT_ACCEPTED"`) {
		t.Fatalf("status = %d, body = %s", recorder.Code, recorder.Body)
	}
}

// Covers: 在线口不采信自报租户；令牌不过的看不到载荷校验的结果。
func TestEvaluationResumeRefusesASelfDeclaredTenantAndAuthenticatesFirst(t *testing.T) {
	var got settlementhttp.EvaluationResumeRequest
	recorder := postResume(t, resumerDouble{got: &got}, "token", `{"TenantId":"SYN-OTHER","direction":"SELL","parcel":"SYN-PARCEL-01","resumeReference":"SYN-RESUME-01"}`)
	if recorder.Code != http.StatusBadRequest || got.Document != nil || !strings.Contains(recorder.Body.String(), "租户取登录身份") {
		t.Fatalf("status = %d, resumer got %+v, body %s", recorder.Code, got, recorder.Body)
	}
	if recorder := postResume(t, resumerDouble{got: &got}, "", `not json`); recorder.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d", recorder.Code)
	}
}

// Covers: 译不出的载荷答 400 带那一句；未决 503（整笔已回滚、同一个引用再交）；其余没形成答案 500。
func TestEvaluationResumeFailuresKeepTheirGrades(t *testing.T) {
	cases := map[string]struct {
		err    error
		status int
	}{
		"rejected":  {err: settlementhttp.RejectedInput{Detail: "direction（SELL 或 BUY）：不认得 SIDEWAYS"}, status: http.StatusBadRequest},
		"undecided": {err: settlementhttp.ErrEvaluationResumeUndecided, status: http.StatusServiceUnavailable},
		"broken":    {err: errors.New("connection reset"), status: http.StatusInternalServerError},
	}
	for name, testCase := range cases {
		var got settlementhttp.EvaluationResumeRequest
		recorder := postResume(t, resumerDouble{got: &got, err: testCase.err}, "token", sellResume)
		if recorder.Code != testCase.status {
			t.Fatalf("%s: status = %d, body %s", name, recorder.Code, recorder.Body)
		}
	}
}
