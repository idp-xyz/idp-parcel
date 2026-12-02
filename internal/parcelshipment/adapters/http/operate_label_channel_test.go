package shipmenthttp_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	shipmenthttp "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/http"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// labelChannelRecorder 记下到达编排的命令。三只编排交回零值结果（`未命名`）或预置的错误——这些用例只看 Intake 译出了什么、
// 拒在了哪一格、错误映到哪个码；登记交回带修订号的那一条。
type labelChannelRecorder struct {
	dispatches    []application.DispatchLabelToChannelCommand
	settlements   []application.SettleLabelSubmissionCommand
	voids         []application.VoidLabelAtChannelCommand
	registrations []shipmenthttp.LabelChannelEndpointRegistrationCommand
	err           error
}

func (recorder *labelChannelRecorder) Dispatch(_ context.Context, command application.DispatchLabelToChannelCommand) (application.LabelDispatchResult, error) {
	recorder.dispatches = append(recorder.dispatches, command)
	return application.LabelDispatchResult{}, recorder.err
}

func (recorder *labelChannelRecorder) Settle(_ context.Context, command application.SettleLabelSubmissionCommand) (application.LabelSettlementResult, error) {
	recorder.settlements = append(recorder.settlements, command)
	return application.LabelSettlementResult{}, recorder.err
}

func (recorder *labelChannelRecorder) Void(_ context.Context, command application.VoidLabelAtChannelCommand) (application.LabelVoidResult, error) {
	recorder.voids = append(recorder.voids, command)
	return application.LabelVoidResult{}, recorder.err
}

func (recorder *labelChannelRecorder) RegisterEndpoint(_ context.Context, command shipmenthttp.LabelChannelEndpointRegistrationCommand) (ports.LabelChannelEndpointRecord, error) {
	recorder.registrations = append(recorder.registrations, command)
	return ports.LabelChannelEndpointRecord{
		Endpoint: command.Endpoint, Revision: 3, RegisteredAt: time.Date(2026, 12, 2, 9, 0, 0, 0, time.UTC), RegisteredBy: command.RegisteredBy,
	}, nil
}

// Covers: 发往渠道、收口不确定、在渠道上作废三口都按经办这一种决定认证，租户取信封；作废口指名交易里的一件并必带原因；
// 渠道调用没进行到处置答 502 `LABEL_CHANNEL_CALL_FAILED`，编排没形成答案答 500。
func TestLabelChannelStepsAuthenticateAsTransactionOperationAndMapTheCallFailure(t *testing.T) {
	var asked []shipmenthttp.OperatorDecision
	recorder := &labelChannelRecorder{}
	intake := decisionIntake(t, decisionAuthenticator{asked: &asked}, decisionTargets{})
	dispatch := shipmenthttp.NewDispatchLabelToChannelEndpoint(intake, recorder)
	settle := shipmenthttp.NewSettleLabelSubmissionEndpoint(intake, recorder)
	void := shipmenthttp.NewVoidLabelAtChannelEndpoint(intake, recorder)

	for name, endpoint := range map[string]http.Handler{"dispatch": dispatch, "settle": settle} {
		if status, code := labelPost(t, endpoint, "token", `{"transaction":"SYN-LT-1"}`); status != http.StatusInternalServerError || code != "UNNAMED_OUTCOME" {
			t.Fatalf("%s: %d %s，want 零值结果答 500 UNNAMED_OUTCOME", name, status, code)
		}
	}
	if status, code := labelPost(t, void, "token", `{"transaction":"SYN-LT-1","parcel":"SYN-PARCEL-2","reason":"SYN-REASON-VOID"}`); status != http.StatusInternalServerError || code != "UNNAMED_OUTCOME" {
		t.Fatalf("void: %d %s", status, code)
	}
	if len(asked) != 3 {
		t.Fatalf("asked = %v", asked)
	}
	for _, decision := range asked {
		if decision != shipmenthttp.OperatorDecisionLabelTransactionOperation {
			t.Fatalf("asked = %v，want 三口都问经办", asked)
		}
	}
	if len(recorder.dispatches) != 1 || recorder.dispatches[0].Tenant.String() != decisionTenant || recorder.dispatches[0].TransactionID.String() != "SYN-LT-1" ||
		len(recorder.settlements) != 1 || recorder.settlements[0].TransactionID.String() != "SYN-LT-1" {
		t.Fatalf("dispatches = %+v settlements = %+v", recorder.dispatches, recorder.settlements)
	}
	if len(recorder.voids) != 1 || recorder.voids[0].Tenant.String() != decisionTenant || recorder.voids[0].Parcel.String() != "SYN-PARCEL-2" || recorder.voids[0].Reason.String() != "SYN-REASON-VOID" {
		t.Fatalf("voids = %+v", recorder.voids)
	}

	for name, body := range map[string]string{
		"no reason":        `{"transaction":"SYN-LT-1","parcel":"SYN-PARCEL-2"}`,
		"no parcel":        `{"transaction":"SYN-LT-1","reason":"SYN-REASON-VOID"}`,
		"identity in body": `{"tenant":"SYN-TENANT-02","transaction":"SYN-LT-1","parcel":"SYN-PARCEL-2","reason":"SYN-REASON-VOID"}`,
	} {
		if status, code := labelPost(t, void, "token", body); status != http.StatusBadRequest || code != "MALFORMED_REQUEST" {
			t.Fatalf("void %s: %d %s，want 400 MALFORMED_REQUEST", name, status, code)
		}
	}
	if status, code := labelPost(t, dispatch, "", `{"transaction":"SYN-LT-1"}`); status != http.StatusUnauthorized || code != "OPERATOR_CREDENTIAL_REJECTED" {
		t.Fatalf("无令牌 = %d %s", status, code)
	}
	if len(recorder.voids) != 1 || len(recorder.dispatches) != 1 {
		t.Fatal("坏报文或无令牌到达了编排")
	}

	recorder.err = fmt.Errorf("%w: synthetic", application.ErrLabelChannelCallFailed)
	for name, call := range map[string]func() (int, string){
		"dispatch": func() (int, string) { return labelPost(t, dispatch, "token", `{"transaction":"SYN-LT-1"}`) },
		"settle":   func() (int, string) { return labelPost(t, settle, "token", `{"transaction":"SYN-LT-1"}`) },
		"void": func() (int, string) {
			return labelPost(t, void, "token", `{"transaction":"SYN-LT-1","parcel":"SYN-PARCEL-2","reason":"SYN-REASON-VOID"}`)
		},
	} {
		if status, code := call(); status != http.StatusBadGateway || code != "LABEL_CHANNEL_CALL_FAILED" {
			t.Fatalf("%s: %d %s，want 502 LABEL_CHANNEL_CALL_FAILED", name, status, code)
		}
	}
}

// Covers: 登记渠道端点按它自己那一种决定认证（与经办分开）；租户与登记人取信封；kind 归成大写、超时按毫秒、固定取值原样；
// 回执带落成的修订号；地址只收 https（回环上的 http 除外）、凭据变量名必带前缀与信封那个租户的租户段、超时必给——不成立的
// 都是坏报文、到不了登记册。
func TestLabelChannelEndpointRegistrationTranslatesTheEndpointAndRefusesUnsafeOnes(t *testing.T) {
	var asked []shipmenthttp.OperatorDecision
	recorder := &labelChannelRecorder{}
	intake := decisionIntake(t, decisionAuthenticator{asked: &asked}, decisionTargets{})
	endpoint := shipmenthttp.NewRegisterLabelChannelEndpointEndpoint(intake, recorder)

	good := `{"channelAccount":"SYN-ACCT-USPS","kind":"usps","endpoint":"https://apis-tem.syn.example","credentialVar":"IDP_PARCEL_LABEL_SYN_TENANT_01__USPS","timeoutMs":8000,"settings":{"mailClass":"USPS_GROUND_ADVANTAGE"}}`
	request := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(good))
	request.Header.Set("Authorization", "Bearer token")
	response := httptest.NewRecorder()
	endpoint.ServeHTTP(response, request)
	var answer struct {
		Outcome  string `json:"outcome"`
		Endpoint struct {
			ChannelAccount string            `json:"channelAccount"`
			Kind           string            `json:"kind"`
			CredentialVar  string            `json:"credentialVar"`
			TimeoutMs      int64             `json:"timeoutMs"`
			Settings       map[string]string `json:"settings"`
			Revision       int64             `json:"revision"`
			RegisteredAt   string            `json:"registeredAt"`
			RegisteredBy   string            `json:"registeredBy"`
		} `json:"endpoint"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &answer); err != nil {
		t.Fatalf("译响应：%v（%s）", err, response.Body.String())
	}
	if response.Code != http.StatusCreated || answer.Outcome != "REGISTERED" || answer.Endpoint.Kind != "USPS" || answer.Endpoint.Revision != 3 ||
		answer.Endpoint.TimeoutMs != 8000 || answer.Endpoint.Settings["mailClass"] != "USPS_GROUND_ADVANTAGE" ||
		answer.Endpoint.RegisteredAt != "2026-12-02T09:00:00Z" || answer.Endpoint.RegisteredBy != "OPERATOR/"+decisionOperator {
		t.Fatalf("答 %d %s", response.Code, response.Body.String())
	}
	if len(asked) != 1 || asked[0] != shipmenthttp.OperatorDecisionLabelChannelEndpointRegistration {
		t.Fatalf("asked = %v", asked)
	}
	if len(recorder.registrations) != 1 {
		t.Fatalf("到达登记 %d 次", len(recorder.registrations))
	}
	command := recorder.registrations[0]
	if command.Endpoint.Tenant().String() != decisionTenant || command.Endpoint.ChannelAccount().String() != "SYN-ACCT-USPS" ||
		command.Endpoint.Endpoint() != "https://apis-tem.syn.example" || command.Endpoint.Timeout() != 8*time.Second ||
		command.RegisteredBy != "OPERATOR/"+decisionOperator {
		t.Fatalf("command = %+v", command)
	}

	for name, body := range map[string]string{
		"plain http off loopback":     strings.Replace(good, "https://apis-tem.syn.example", "http://apis-tem.syn.example", 1),
		"userinfo in endpoint":        strings.Replace(good, "https://apis-tem.syn.example", "https://user:pw@apis-tem.syn.example", 1),
		"unprefixed credential":       strings.Replace(good, "IDP_PARCEL_LABEL_SYN_TENANT_01__USPS", "DATABASE_URL", 1),
		"another tenant's credential": strings.Replace(good, "IDP_PARCEL_LABEL_SYN_TENANT_01__USPS", "IDP_PARCEL_LABEL_SYN_TENANT_02__USPS", 1),
		"no timeout":                  strings.Replace(good, `"timeoutMs":8000,`, "", 1),
		"no kind":                     strings.Replace(good, `"kind":"usps",`, "", 1),
		"no account":                  strings.Replace(good, `"channelAccount":"SYN-ACCT-USPS",`, "", 1),
		"identity in body":            strings.Replace(good, `{"channelAccount"`, `{"tenant":"SYN-TENANT-02","channelAccount"`, 1),
	} {
		if status, code := labelPost(t, endpoint, "token", body); status != http.StatusBadRequest || code != "MALFORMED_REQUEST" {
			t.Fatalf("%s: %d %s，want 400 MALFORMED_REQUEST", name, status, code)
		}
	}
	if len(recorder.registrations) != 1 {
		t.Fatal("坏报文到达了登记")
	}
	if status, code := labelPost(t, endpoint, "token", strings.Replace(good, "https://apis-tem.syn.example", "http://127.0.0.1:8089", 1)); status != http.StatusCreated || code != "" {
		t.Fatalf("回环上的 http = %d %s，want 201（本机沙箱替身用）", status, code)
	}
}
