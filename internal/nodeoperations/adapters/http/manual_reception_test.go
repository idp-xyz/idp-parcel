package nodeopshttp_test

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	nodeopshttp "go.idp.xyz/idp-parcel/internal/nodeoperations/adapters/http"
	"go.idp.xyz/idp-parcel/internal/nodeoperations/application"
	"go.idp.xyz/idp-parcel/internal/nodeoperations/domain"
)

// 本文件证手工登记收寄口：认证的是「手工登记收寄」这一种决定，录入人取认证出的操作者、原件必填，节点取载荷；搭配门与作业端
// 同一份。编排是替身，只记下译出的命令。夹具全为合成（S 级）。

type receptionDecisionAuthenticator struct {
	err error
}

func (authenticator receptionDecisionAuthenticator) AuthenticateOperatorDecision(
	_ context.Context, _ string, decision nodeopshttp.OperatorDecision,
) (nodeopshttp.OperatorIdentity, error) {
	if authenticator.err != nil {
		return nodeopshttp.OperatorIdentity{}, authenticator.err
	}
	if decision != nodeopshttp.OperatorDecisionManualReceptionEntry {
		return nodeopshttp.OperatorIdentity{}, errors.New("wrong decision kind")
	}
	tenant, err := domain.NewTenantID("SYN-TENANT-01")
	return nodeopshttp.OperatorIdentity{Tenant: tenant, Operator: "https://id.syn.example#SYN-CLERK"}, err
}

type recordingReceptions struct {
	received []application.ReceiveDeliveredUnitCommand
}

func (handler *recordingReceptions) Handle(_ context.Context, command application.ReceiveDeliveredUnitCommand) (application.ReceiveDeliveredUnitResult, error) {
	handler.received = append(handler.received, command)
	return application.ReceiveDeliveredUnitResult{}, nil
}

const validManualReception = `{"sourceId":"MANUAL-RCV-1","node":"SYN-NODE-SHA-HUB","deliveredBy":"SYN-DRIVER-01",` +
	`"handlingUnit":"SYN-HU-1","mark":"SYN-BARCODE-1","claim":"RECEIVED","evidenceRef":"SYN-SIGN-1",` +
	`"occurredAt":"2026-12-08T10:00:00+08:00","originalDocument":"SYN-COUNTER-SLIP-1"}`

// Covers: 手工登记收寄的命令——租户与录入人取自认证，节点与原件取自载荷；接收观察的搭配门与作业端同一份。
func TestAManualReceptionCarriesTheOperatorAndTheOriginal(t *testing.T) {
	intake, err := nodeopshttp.NewOperatorDecisionIntake(receptionDecisionAuthenticator{})
	if err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(validManualReception))
	command, err := intake.IntakeManualReception(request.Context(), request)
	if err != nil {
		t.Fatal(err)
	}
	if command.TenantID.String() != "SYN-TENANT-01" || command.Node.String() != "SYN-NODE-SHA-HUB" ||
		command.EnteredBy != "https://id.syn.example#SYN-CLERK" || command.OriginalDocument != "SYN-COUNTER-SLIP-1" ||
		command.Claim != application.ExplicitReception || command.Mark.Mark != "SYN-BARCODE-1" {
		t.Fatalf("命令 = %+v", command)
	}

	for name, body := range map[string]string{
		"缺原件":    strings.Replace(validManualReception, `,"originalDocument":"SYN-COUNTER-SLIP-1"`, ``, 1),
		"原件只有空白": strings.Replace(validManualReception, `"SYN-COUNTER-SLIP-1"`, `"  "`, 1),
		"缺节点":    strings.Replace(validManualReception, `"node":"SYN-NODE-SHA-HUB",`, ``, 1),
		"接收不带证据": strings.Replace(validManualReception, `"evidenceRef":"SYN-SIGN-1",`, ``, 1),
		"自报录入人":  strings.Replace(validManualReception, `"sourceId"`, `"enteredBy":"someone","sourceId"`, 1),
		"自报租户":   strings.Replace(validManualReception, `"sourceId"`, `"tenantId":"SYN-TENANT-02","sourceId"`, 1),
	} {
		request := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(body))
		if _, err := intake.IntakeManualReception(request.Context(), request); !errors.Is(err, nodeopshttp.ErrMalformedRequest) {
			t.Fatalf("%s：err = %v，want 坏请求", name, err)
		}
	}
}

// Covers: 没有这一种决定、或这一种写入不在本租户的准入范围里，口上分别答 403 的两个码，载荷不读、到不了编排。
func TestAManualReceptionWithoutTheDecisionNeverReachesTheOrchestration(t *testing.T) {
	for name, testCase := range map[string]struct {
		err  error
		code string
	}{
		"没有授予":   {nodeopshttp.ErrOperatorNotGranted, "OPERATOR_NOT_GRANTED"},
		"准入范围之外": {nodeopshttp.ErrOutsideAdmissionScope, "OUTSIDE_ADMISSION_SCOPE"},
	} {
		intake, err := nodeopshttp.NewOperatorDecisionIntake(receptionDecisionAuthenticator{err: testCase.err})
		if err != nil {
			t.Fatal(err)
		}
		handler := &recordingReceptions{}
		response := httptest.NewRecorder()
		nodeopshttp.NewReceiveManuallyEnteredUnitEndpoint(intake, handler).
			ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/", strings.NewReader(validManualReception)))
		if response.Code != http.StatusForbidden || !strings.Contains(response.Body.String(), testCase.code) || len(handler.received) != 0 {
			t.Fatalf("%s：status = %d body = %s，到编排 %d 次", name, response.Code, response.Body.String(), len(handler.received))
		}
	}
}
