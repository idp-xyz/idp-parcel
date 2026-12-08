package tfhttp_test

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	tfhttp "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/http"
)

// 人工登记运输事实三口（dox/decisions.md「产品形态」）：认证换成一种运营决定，录入人取出示的操作者而不取载荷，所凭原件必填；
// 其余格照设备口的线格式原样译。

const manualHandoverBody = `{"object":"SYN-PARCEL-01","scope":"SYN-SCOPE-01","releasedBy":"SYN-NODE-SHA-HUB","receivedBy":"SYN-CARRIER-01",
"verdict":"HANDED_OVER","releasingEvidence":"SYN-SLIP-01","receivingEvidence":"SYN-SLIP-01","rule":"SYN-RULE-01","basis":"SYN-BASIS-01",
"version":"SYN-HOV-01","judgedAt":"2026-12-08T10:00:00Z","segment":"SYN-SEG-01","segmentServiceAction":"LINEHAUL",
"releasingNode":"SYN-NODE-SHA-HUB","originalDocument":"SYN-HANDOVER-NOTE-01"}`

func manualRequest(token, body string) *http.Request {
	request := httptest.NewRequest(http.MethodPost, "/transport-fulfillment-handover-manual-entries", strings.NewReader(body))
	if token != "" {
		request.Header.Set("Authorization", "Bearer "+token)
	}
	return request
}

func TestAManualHandoverCarriesTheOperatorAndTheOriginal(t *testing.T) {
	var asked []tfhttp.OperatorDecision
	manual := tfhttp.NewManualControlFactIntake(operatorIntake(t, authenticatorFake{asked: &asked}))

	command, err := manual.IntakeHandoverRegistration(context.Background(), manualRequest("token", manualHandoverBody))
	if err != nil {
		t.Fatalf("intake: %v", err)
	}
	if len(asked) != 1 || asked[0] != tfhttp.OperatorDecisionManualTransportFactEntry {
		t.Fatalf("asked = %v, want the manual transport fact entry decision", asked)
	}
	if command.EnteredBy != operatorSubject || command.Original != "SYN-HANDOVER-NOTE-01" {
		t.Fatalf("entry = %q / %q, want the presenting operator and the original", command.EnteredBy, command.Original)
	}
	if command.TenantID.String() != operatorTenant || command.Object != "SYN-PARCEL-01" || command.ReleasingNode != "SYN-NODE-SHA-HUB" ||
		command.SegmentServiceAction != "LINEHAUL" || command.Verdict.String() != "HANDED_OVER" {
		t.Fatalf("command = %+v, want the device payload translated as is", command)
	}
}

func TestAManualEntryWithoutTheOriginalIsMalformed(t *testing.T) {
	manual := tfhttp.NewManualControlFactIntake(operatorIntake(t, authenticatorFake{}))
	body := strings.Replace(manualHandoverBody, `"originalDocument":"SYN-HANDOVER-NOTE-01"`, `"originalDocument":"  "`, 1)
	if _, err := manual.IntakeHandoverRegistration(context.Background(), manualRequest("token", body)); !errors.Is(err, tfhttp.ErrMalformedRequest) {
		t.Fatalf("err = %v, want ErrMalformedRequest", err)
	}
	attempt := `{"task":"SYN-TASK-01","attempt":"SYN-ATT-01","executedBy":"SYN-CARRIER-02","place":"SYN-PLACE-01",
"plannedFrom":"2026-12-09T01:00:00Z","plannedTo":"2026-12-09T10:00:00Z","arrivedAt":"2026-12-09T03:00:00Z","evidence":"SYN-POD-01",
"objects":[{"object":"SYN-PARCEL-01","outcome":"DELIVERED","occurredAt":"2026-12-09T03:05:00Z"}]}`
	if _, err := manual.IntakeDeliveryAttempt(context.Background(), manualRequest("token", attempt)); !errors.Is(err, tfhttp.ErrMalformedRequest) {
		t.Fatalf("attempt without original: err = %v, want ErrMalformedRequest", err)
	}
	delivery := `{"attempt":"SYN-ATT-01","object":"SYN-PARCEL-01","method":"HAND_TO_RECIPIENT","recipient":"SYN-RECIPIENT","proof":"SYN-POD-01"}`
	if _, err := manual.IntakeRegistration(context.Background(), manualRequest("token", delivery)); !errors.Is(err, tfhttp.ErrMalformedRequest) {
		t.Fatalf("delivery without original: err = %v, want ErrMalformedRequest", err)
	}
}

func TestAManualDeliveryCarriesTheOperatorAndTheOriginal(t *testing.T) {
	manual := tfhttp.NewManualControlFactIntake(operatorIntake(t, authenticatorFake{}))
	body := `{"attempt":"SYN-ATT-01","object":"SYN-PARCEL-01","method":"HAND_TO_RECIPIENT","recipient":"SYN-RECIPIENT","proof":"SYN-POD-01",
"originalDocument":"SYN-SIGNED-SLIP-01"}`
	command, err := manual.IntakeRegistration(context.Background(), manualRequest("token", body))
	if err != nil {
		t.Fatalf("intake: %v", err)
	}
	if command.EnteredBy != operatorSubject || command.Original != "SYN-SIGNED-SLIP-01" || command.Proof != "SYN-POD-01" {
		t.Fatalf("command = %+v", command)
	}
}

func TestAManualHandoverWithoutTheDecisionNeverReachesTheOrchestration(t *testing.T) {
	for name, err := range map[string]error{
		"OPERATOR_NOT_GRANTED":    tfhttp.ErrOperatorNotGranted,
		"OUTSIDE_ADMISSION_SCOPE": tfhttp.ErrOutsideAdmissionScope,
	} {
		t.Run(name, func(t *testing.T) {
			endpoint := tfhttp.NewRegisterTransportHandoverEndpoint(
				tfhttp.NewManualControlFactIntake(operatorIntake(t, authenticatorFake{err: err})), unreachableHandoverHandler{t: t})
			response := httptest.NewRecorder()
			endpoint.ServeHTTP(response, manualRequest("token", manualHandoverBody))
			if response.Code != http.StatusForbidden || !strings.Contains(response.Body.String(), name) {
				t.Fatalf("status = %d body = %s, want 403 %s", response.Code, response.Body.String(), name)
			}
		})
	}
}
