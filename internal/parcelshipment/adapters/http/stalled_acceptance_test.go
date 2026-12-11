package shipmenthttp_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	shipmenthttp "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/http"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// 「受理没有跑起来」读口与「重新受理」命令口的传输层测试：行的转写（没有处理记录、没请求过的格缺席而不是空串）、命令的寻址与
// 授予种类、各结局的状态码。

type stalledReaderDouble struct {
	rows []ports.StalledAcceptanceRecord
	err  error
}

func (double stalledReaderDouble) ListStalledAcceptances(
	_ context.Context, _ domain.ShipmentReadScope, limit int, query cataloguepage.Query,
) (cataloguepage.Result[ports.StalledAcceptanceRecord], error) {
	if double.err != nil {
		return cataloguepage.Result[ports.StalledAcceptanceRecord]{}, double.err
	}
	return cataloguepage.Finish(query, double.rows, limit, int64(len(double.rows)),
		func(record ports.StalledAcceptanceRecord, _ string) cataloguepage.Position {
			return cataloguepage.Position{Value: record.ShipmentRequestID.String(), Identity: []string{record.ShipmentRequestID.String()}}
		})
}

func TestStalledAcceptanceQueueTranscribesRowsAndAnswersTheTotal(t *testing.T) {
	silent := ports.StalledAcceptanceRecord{
		ShipmentRequestSummaryRecord: viewSummaryRecord(t, "SYN-REQ-SILENT"),
		WaitingSince:                 viewSubmittedAt,
	}
	retried := ports.StalledAcceptanceRecord{
		ShipmentRequestSummaryRecord: viewSummaryRecord(t, "SYN-REQ-RETRIED"),
		WaitingSince:                 viewSubmittedAt,
		HasAttempt:                   true,
		LastAttemptReason:            "FINANCIAL_CONTROL_UNAVAILABLE",
		LastAttemptSettlementReason:  "SETTLEMENT_SCOPE_UNREADABLE",
		LastAttemptedAt:              viewSubmittedAt.Add(time.Hour),
		RerunRequested:               true,
		RerunRequestedAt:             viewSubmittedAt.Add(2 * time.Hour),
		RerunRequestedBy:             "OPERATOR/SYN-OPERATOR-01",
		RerunReason:                  "结算账户已登记",
	}
	endpoint := shipmenthttp.NewQueryStalledAcceptanceQueueEndpoint(&viewsIntakeDouble{scope: viewsScope(t)},
		stalledReaderDouble{rows: []ports.StalledAcceptanceRecord{silent, retried}})
	recorder := httptest.NewRecorder()
	endpoint.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/stalled-acceptance-queue", nil))
	if recorder.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", recorder.Code, recorder.Body.String())
	}
	var body struct {
		Outcome string                 `json:"outcome"`
		Entries []map[string]any       `json:"entries"`
		Page    struct{ Total *int64 } `json:"page"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if body.Outcome != "STALLED_ACCEPTANCES_LISTED" || len(body.Entries) != 2 || body.Page.Total == nil || *body.Page.Total != 2 {
		t.Fatalf("body = %s", recorder.Body.String())
	}
	first, second := body.Entries[0], body.Entries[1]
	if first["shipmentRequestId"] != "SYN-REQ-SILENT" || first["waitingSince"] != viewSubmittedAt.Format(time.RFC3339Nano) {
		t.Fatalf("first = %v", first)
	}
	for _, absent := range []string{"lastAttemptReason", "lastAttemptedAt", "rerunRequestedAt", "rerunReason"} {
		if _, present := first[absent]; present {
			t.Fatalf("没有处理记录、没请求过的格要缺席：%s 在 %v", absent, first)
		}
	}
	if second["lastAttemptReason"] != "FINANCIAL_CONTROL_UNAVAILABLE" || second["lastAttemptSettlementReason"] != "SETTLEMENT_SCOPE_UNREADABLE" ||
		second["rerunRequestedBy"] != "OPERATOR/SYN-OPERATOR-01" || second["rerunReason"] != "结算账户已登记" {
		t.Fatalf("second = %v", second)
	}

	failing := shipmenthttp.NewQueryStalledAcceptanceQueueEndpoint(&viewsIntakeDouble{scope: viewsScope(t)},
		stalledReaderDouble{err: errors.New("db down")})
	broken := httptest.NewRecorder()
	failing.ServeHTTP(broken, httptest.NewRequest(http.MethodGet, "/stalled-acceptance-queue", nil))
	if broken.Code != http.StatusInternalServerError {
		t.Fatalf("读不动要答 500，实得 %d", broken.Code)
	}
}

func TestAcceptanceRerunIsAddressedServerSideUnderTheReviewGrant(t *testing.T) {
	var asked []shipmenthttp.OperatorDecision
	intake := decisionIntake(t, decisionAuthenticator{asked: &asked}, decisionTargets{})
	command, err := intake.IntakeAcceptanceRerun(context.Background(),
		decisionRequest("t", `{"shipmentRequestId": "SYN-REQ-01", "submissionVersionId": "SYN-VERSION-01", "reason": " 网络定义已补登 "}`))
	if err != nil {
		t.Fatalf("intake: %v", err)
	}
	if len(asked) != 1 || asked[0] != shipmenthttp.OperatorDecisionManualReviewCompletion {
		t.Fatalf("要按复核完成那一种授予认证：%v", asked)
	}
	if command.Identity.CustomerAccountID().String() != "SYN-ACCOUNT-01" || command.ShipmentRequestID.String() != "SYN-REQ-01" ||
		command.SubmissionVersion.String() != "SYN-VERSION-01" || command.Reason != "网络定义已补登" ||
		command.RequestedBy != "OPERATOR/"+decisionOperator {
		t.Fatalf("command = %+v", command)
	}
	for _, body := range []string{
		`{"shipmentRequestId": "SYN-REQ-01", "submissionVersionId": "SYN-VERSION-01", "reason": "  "}`,
		`{"shipmentRequestId": "SYN-REQ-01", "reason": "补登了"}`,
		`{"shipmentRequestId": "SYN-REQ-01", "submissionVersionId": "SYN-VERSION-01", "reason": "补登了", "requestedBy": "x"}`,
	} {
		if _, err := intake.IntakeAcceptanceRerun(context.Background(), decisionRequest("t", body)); !errors.Is(err, shipmenthttp.ErrMalformedRequest) {
			t.Fatalf("%s: err = %v, want malformed", body, err)
		}
	}
	hidden := decisionIntake(t, decisionAuthenticator{sees: []string{}}, decisionTargets{})
	if _, err := hidden.IntakeAcceptanceRerun(context.Background(),
		decisionRequest("t", `{"shipmentRequestId": "SYN-REQ-01", "submissionVersionId": "SYN-VERSION-01", "reason": "补登了"}`)); !errors.Is(err, shipmenthttp.ErrShipmentRequestNotVisible) {
		t.Fatalf("看不见的客户要答不可见：%v", err)
	}
}

type rerunIntakeStub struct{}

func (rerunIntakeStub) IntakeAcceptanceRerun(context.Context, *http.Request) (application.RequestAcceptanceRerunCommand, error) {
	return application.RequestAcceptanceRerunCommand{Reason: "补登了"}, nil
}

type rerunHandlerStub struct {
	result application.RequestAcceptanceRerunResult
	err    error
}

func (stub rerunHandlerStub) Handle(context.Context, application.RequestAcceptanceRerunCommand) (application.RequestAcceptanceRerunResult, error) {
	return stub.result, stub.err
}

func TestAcceptanceRerunAnswersEachOutcome(t *testing.T) {
	cases := []struct {
		name    string
		handler rerunHandlerStub
		status  int
		outcome string
	}{
		{name: "记下", handler: rerunHandlerStub{result: application.RequestAcceptanceRerunResult{
			Outcome: application.AcceptanceRerunRequested, State: domain.ShipmentRequestSubmitted}}, status: http.StatusAccepted, outcome: "ACCEPTANCE_RERUN_REQUESTED"},
		{name: "已不停在这里", handler: rerunHandlerStub{result: application.RequestAcceptanceRerunResult{
			Outcome: application.AcceptanceRerunNotStalled, State: domain.ShipmentRequestSubmitted, WaitingOn: domain.ResumeByOperatorRegistration}},
			status: http.StatusOK, outcome: "NOT_STALLED"},
		{name: "读不回委托", handler: rerunHandlerStub{err: application.ErrAcceptanceRerunTargetNotFound}, status: http.StatusNotFound},
		{name: "依赖读不动", handler: rerunHandlerStub{err: errors.New("db down")}, status: http.StatusInternalServerError},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			recorder := httptest.NewRecorder()
			shipmenthttp.NewRequestAcceptanceRerunEndpoint(rerunIntakeStub{}, tc.handler).ServeHTTP(recorder,
				httptest.NewRequest(http.MethodPost, "/shipment-requests/acceptance-reruns", strings.NewReader(`{}`)))
			if recorder.Code != tc.status {
				t.Fatalf("status = %d, want %d, body %s", recorder.Code, tc.status, recorder.Body.String())
			}
			if tc.outcome != "" && !strings.Contains(recorder.Body.String(), `"outcome":"`+tc.outcome+`"`) {
				t.Fatalf("body = %s", recorder.Body.String())
			}
		})
	}
	recorder := httptest.NewRecorder()
	shipmenthttp.NewRequestAcceptanceRerunEndpoint(rerunIntakeStub{}, rerunHandlerStub{}).ServeHTTP(recorder,
		httptest.NewRequest(http.MethodGet, "/shipment-requests/acceptance-reruns", nil))
	if recorder.Code != http.StatusMethodNotAllowed {
		t.Fatalf("GET 要答 405，实得 %d", recorder.Code)
	}
}
