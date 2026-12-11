package nodeopshttp_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	nodeopshttp "go.idp.xyz/idp-parcel/internal/nodeoperations/adapters/http"
	"go.idp.xyz/idp-parcel/internal/nodeoperations/application"
)

// 本文件证补录号码口：认证的是手工登记收寄同一种决定，补录人取认证出的操作者，号码与所凭依据取载荷；编排答出的各格照 ADR-0022
// 映射成状态码。编排是替身，只记下译出的命令。夹具全为合成（S 级）。

type recordingSupplements struct {
	received []application.SupplementMarkCommand
	err      error
}

func (handler *recordingSupplements) Supplement(_ context.Context, command application.SupplementMarkCommand) (application.SupplementMarkResult, error) {
	handler.received = append(handler.received, command)
	return application.SupplementMarkResult{}, handler.err
}

const validMarkSupplement = `{"judgmentVersion":"SYN-INTAKEV-1","mark":"SYN-TRACK-1","basis":"SYN-CALL-LOG-1"}`

// Covers: 补录的命令——租户与补录人取自认证（手工登记收寄那一种决定），判断版本、号码与所凭依据取自载荷；自报补录人或租户的载荷
// 不收，判断版本缺席也不收。号码去空白与缺件由编排判，口上原样交过去。
func TestAMarkSupplementCarriesTheOperatorAsRecorder(t *testing.T) {
	intake, err := nodeopshttp.NewOperatorDecisionIntake(receptionDecisionAuthenticator{})
	if err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(validMarkSupplement))
	command, err := intake.IntakeMarkSupplement(request.Context(), request)
	if err != nil {
		t.Fatal(err)
	}
	if command.TenantID.String() != "SYN-TENANT-01" || command.Version.String() != "SYN-INTAKEV-1" ||
		command.RecordedBy != "https://id.syn.example#SYN-CLERK" || command.Mark != "SYN-TRACK-1" || command.Basis != "SYN-CALL-LOG-1" {
		t.Fatalf("命令 = %+v", command)
	}
	for name, body := range map[string]string{
		"缺判断版本": strings.Replace(validMarkSupplement, `"judgmentVersion":"SYN-INTAKEV-1",`, ``, 1),
		"自报补录人": strings.Replace(validMarkSupplement, `"mark"`, `"recordedBy":"someone","mark"`, 1),
		"自报租户":  strings.Replace(validMarkSupplement, `"mark"`, `"tenantId":"SYN-TENANT-02","mark"`, 1),
	} {
		request := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(body))
		if _, err := intake.IntakeMarkSupplement(request.Context(), request); !errors.Is(err, nodeopshttp.ErrMalformedRequest) {
			t.Fatalf("%s：err = %v，want 坏请求", name, err)
		}
	}
}

// Covers: 口上的错误映射——没有决定答 403 且到不了编排；编排说号码或依据缺件答 400，册上没有那一版答 404，没形成答案答 500，三格
// 都不带 outcome；未配置的 Intake 答 403。
func TestAMarkSupplementMapsRefusalsWithoutAnOutcome(t *testing.T) {
	denied, err := nodeopshttp.NewOperatorDecisionIntake(receptionDecisionAuthenticator{err: nodeopshttp.ErrOperatorNotGranted})
	if err != nil {
		t.Fatal(err)
	}
	unreached := &recordingSupplements{}
	status, body := postSupplement(t, nodeopshttp.NewSupplementMarkEndpoint(denied, unreached))
	if status != http.StatusForbidden || body["error"] == nil || len(unreached.received) != 0 {
		t.Fatalf("没有决定：%d %v，编排收到 %d 条", status, body, len(unreached.received))
	}
	status, _ = postSupplement(t, nodeopshttp.NewSupplementMarkEndpoint(nodeopshttp.UnconfiguredIntake{}, unreached))
	if status != http.StatusForbidden || len(unreached.received) != 0 {
		t.Fatalf("未配置：%d，编排收到 %d 条", status, len(unreached.received))
	}

	granted, err := nodeopshttp.NewOperatorDecisionIntake(receptionDecisionAuthenticator{})
	if err != nil {
		t.Fatal(err)
	}
	for name, testCase := range map[string]struct {
		err    error
		status int
		code   string
	}{
		"缺件":    {fmt.Errorf("%w: blank mark", application.ErrSupplementCommandRejected), http.StatusBadRequest, "MALFORMED_REQUEST"},
		"册上没有":  {application.ErrRecheckSubjectNotFound, http.StatusNotFound, "JUDGMENT_NOT_VISIBLE"},
		"没形成答案": {fmt.Errorf("resolve parcel identity: %w", application.ErrParcelIdentityUnreadable), http.StatusInternalServerError, "NO_ANSWER_FORMED"},
	} {
		status, body := postSupplement(t, nodeopshttp.NewSupplementMarkEndpoint(granted, &recordingSupplements{err: testCase.err}))
		problem, _ := body["error"].(map[string]any)
		if _, carries := body["outcome"]; status != testCase.status || carries || problem["code"] != testCase.code {
			t.Fatalf("%s：%d %v, want %d %s 不带 outcome", name, status, body, testCase.status, testCase.code)
		}
	}
	status, _ = postSupplement(t, nodeopshttp.NewSupplementMarkEndpoint(granted, &recordingSupplements{}))
	if status != http.StatusInternalServerError {
		t.Fatalf("编排答了一个没有名字的结果，口上答 %d，want 500", status)
	}
}

func postSupplement(t *testing.T, endpoint http.Handler) (int, map[string]any) {
	t.Helper()
	response := httptest.NewRecorder()
	endpoint.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/node-operations/mark-supplements", strings.NewReader(validMarkSupplement)))
	var body map[string]any
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatalf("响应不是 JSON：%v（%s）", err, response.Body.String())
	}
	return response.Code, body
}
