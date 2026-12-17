package tfhttp_test

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	tfhttp "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/http"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/application"
)

// 人工登记运输事实三口（dox/decisions.md「产品形态」）：认证换成一种运营决定，录入人取出示的操作者而不取载荷，所凭原件必填；
// 其余格照设备口的线格式原样译。

const manualHandoverBody = `{"objects":["SYN-PARCEL-01"," SYN-UNIT-01 "],"scope":"SYN-SCOPE-01","releasedBy":"SYN-NODE-SHA-HUB","receivedBy":"SYN-CARRIER-01",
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

// 一张交接单写一遍表头、列一串货：每件货各得一条命令，表头各格、录入人与所凭原件都一样。
func TestAManualHandoverSheetCarriesTheOperatorAndTheOriginalToEveryItem(t *testing.T) {
	var asked []tfhttp.OperatorDecision
	manual := tfhttp.NewManualControlFactIntake(operatorIntake(t, authenticatorFake{asked: &asked}))

	commands, err := manual.IntakeManualHandoverSheet(context.Background(), manualRequest("token", manualHandoverBody))
	if err != nil {
		t.Fatalf("intake: %v", err)
	}
	if len(commands) != 2 || commands[1].Object != "SYN-UNIT-01" {
		t.Fatalf("commands = %+v, want one per listed item", commands)
	}
	command := commands[0]
	if second := commands[1]; second.Scope != command.Scope || second.Version != command.Version || second.Segment != command.Segment ||
		second.EnteredBy != command.EnteredBy || second.Original != command.Original || !second.JudgedAt.Equal(command.JudgedAt) {
		t.Fatalf("the second item = %+v, want the same sheet header as %+v", second, command)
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

// 单的形状不对就整张不收，一件都不登。
func TestAManualHandoverSheetThatCannotBeReadWholeIsMalformed(t *testing.T) {
	const listed = `"objects":["SYN-PARCEL-01"," SYN-UNIT-01 "]`
	many := make([]string, tfhttp.ManualHandoverObjectLimit+1)
	for index := range many {
		many[index] = fmt.Sprintf("%q", fmt.Sprintf("SYN-PARCEL-%03d", index))
	}
	for name, goods := range map[string]string{
		"没列货":       `"objects":[]`,
		"有空着的":      `"objects":["SYN-PARCEL-01","  "]`,
		"同一件列了两次":   `"objects":["SYN-PARCEL-01"," SYN-PARCEL-01"]`,
		"超过一次的上限":   `"objects":[` + strings.Join(many, ",") + `]`,
		"还照单件口写一件货": `"object":"SYN-PARCEL-01"`,
	} {
		manual := tfhttp.NewManualControlFactIntake(operatorIntake(t, authenticatorFake{}))
		body := strings.Replace(manualHandoverBody, listed, goods, 1)
		if body == manualHandoverBody {
			t.Fatalf("%s：夹具没换上", name)
		}
		if _, err := manual.IntakeManualHandoverSheet(context.Background(), manualRequest("token", body)); !errors.Is(err, tfhttp.ErrMalformedRequest) {
			t.Errorf("%s：err = %v, want ErrMalformedRequest", name, err)
		}
	}
}

// 各件各自登、各自答：一件没形成答案不拖累别的件；一件都没形成就答没形成，不冒充处理过了。
func TestEachItemOfAManualHandoverSheetIsAnsweredOnItsOwn(t *testing.T) {
	serve := func(failing ...string) *httptest.ResponseRecorder {
		t.Helper()
		endpoint := tfhttp.NewManualHandoverSheetEndpoint(
			tfhttp.NewManualControlFactIntake(operatorIntake(t, authenticatorFake{})), faultyForHandoverHandler{failing: failing})
		response := httptest.NewRecorder()
		endpoint.ServeHTTP(response, manualRequest("token", manualHandoverBody))
		return response
	}
	response := serve("SYN-PARCEL-01")
	want := `{"outcome":"ENTRIES_PROCESSED","counts":{"ANSWER_NOT_FORMED":1,"SOURCE_NOT_ACCEPTED":1},"entries":[` +
		`{"index":0,"outcome":"ANSWER_NOT_FORMED","object":"SYN-PARCEL-01","answerNotFormed":true},` +
		`{"index":1,"outcome":"SOURCE_NOT_ACCEPTED","object":"SYN-UNIT-01"}]}`
	if got := strings.TrimSpace(response.Body.String()); response.Code != http.StatusOK || got != want {
		t.Fatalf("status = %d body = %s\nwant 200 %s", response.Code, got, want)
	}
	if none := serve("SYN-PARCEL-01", "SYN-UNIT-01"); none.Code < http.StatusInternalServerError || strings.Contains(none.Body.String(), "ENTRIES_PROCESSED") {
		t.Fatalf("一件都没形成 = %d %s", none.Code, none.Body.String())
	}
}

// faultyForHandoverHandler 对点名的货交回故障，其余的缺了所凭原件，照真编排答未受理。
type faultyForHandoverHandler struct{ failing []string }

func (handler faultyForHandoverHandler) Register(ctx context.Context, command application.RegisterTransportHandoverCommand) (application.RegisterTransportHandoverResult, error) {
	if slices.Contains(handler.failing, command.Object) {
		return application.RegisterTransportHandoverResult{}, errors.New("database gone")
	}
	command.Original = ""
	return application.NewRegisterTransportHandoverHandler(application.RegisterTransportHandoverDeps{}).Register(ctx, command)
}

func (faultyForHandoverHandler) Correct(context.Context, application.CorrectTransportHandoverCommand) (application.RegisterTransportHandoverResult, error) {
	return application.RegisterTransportHandoverResult{}, errors.New("not exercised")
}

func TestAManualEntryWithoutTheOriginalIsMalformed(t *testing.T) {
	manual := tfhttp.NewManualControlFactIntake(operatorIntake(t, authenticatorFake{}))
	body := strings.Replace(manualHandoverBody, `"originalDocument":"SYN-HANDOVER-NOTE-01"`, `"originalDocument":"  "`, 1)
	if _, err := manual.IntakeManualHandoverSheet(context.Background(), manualRequest("token", body)); !errors.Is(err, tfhttp.ErrMalformedRequest) {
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
			endpoint := tfhttp.NewManualHandoverSheetEndpoint(
				tfhttp.NewManualControlFactIntake(operatorIntake(t, authenticatorFake{err: err})), unreachableHandoverHandler{t: t})
			response := httptest.NewRecorder()
			endpoint.ServeHTTP(response, manualRequest("token", manualHandoverBody))
			if response.Code != http.StatusForbidden || !strings.Contains(response.Body.String(), name) {
				t.Fatalf("status = %d body = %s, want 403 %s", response.Code, response.Body.String(), name)
			}
		})
	}
}
