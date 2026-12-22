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
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// registryAuthenticator 缺省看得见全部客户；narrowed 为真时只看得见 oneCustomer。
type registryAuthenticator struct{ narrowed bool }

func (fake registryAuthenticator) AuthenticateRegistryWrite(_ context.Context, bearerToken string) (domain.TenantID, domain.CustomerVisibility, error) {
	if bearerToken == "" {
		return domain.TenantID{}, domain.CustomerVisibility{}, settlementhttp.ErrOperatorCredentialRejected
	}
	visible := everyCustomer
	if fake.narrowed {
		visible = oneCustomer
	}
	tenant, err := domain.NewTenantID(clientTenant)
	return tenant, visible, err
}

// parameterRegistrarDouble 记下交给它的那一笔登记，交回预设的答案。
type parameterRegistrarDouble struct {
	got    *settlementhttp.ParameterRegistration
	answer settlementhttp.ParameterAnswer
	err    error
}

func (double parameterRegistrarDouble) RegisterParameter(_ context.Context, registration settlementhttp.ParameterRegistration) (settlementhttp.ParameterAnswer, error) {
	*double.got = registration
	return double.answer, double.err
}

func postParameter(t *testing.T, registrar settlementhttp.ParameterRegistrar, token, body string) *httptest.ResponseRecorder {
	t.Helper()
	intake, err := settlementhttp.NewOperatorRegistryIntake(registryAuthenticator{})
	if err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequest(http.MethodPost, "/settlement-parameter-registrations", strings.NewReader(body))
	if token != "" {
		request.Header.Set("Authorization", "Bearer "+token)
	}
	recorder := httptest.NewRecorder()
	settlementhttp.NewRegisterParameterEndpoint(intake, registrar).ServeHTTP(recorder, request)
	return recorder
}

func TestParameterRegistrationInjectsTheAuthenticatedTenant(t *testing.T) {
	var got settlementhttp.ParameterRegistration
	registrar := parameterRegistrarDouble{got: &got, answer: settlementhttp.ParameterAnswer{Outcome: settlementhttp.ParameterRegistered, Subject: "SYN-SA-01"}}
	recorder := postParameter(t, registrar, "token",
		`{"kind":"settlement-moment","document":{"moment":"CONFIRM"}}`)
	if recorder.Code != http.StatusCreated {
		t.Fatalf("status = %d, body %s", recorder.Code, recorder.Body)
	}
	if got.Kind != "settlement-moment" || got.Tenant.String() != clientTenant {
		t.Fatalf("registration = %+v", got)
	}
	var document map[string]string
	if err := json.Unmarshal(got.Document, &document); err != nil {
		t.Fatal(err)
	}
	if document["tenantId"] != clientTenant || document["moment"] != "CONFIRM" {
		t.Fatalf("document = %v", document)
	}
	if !strings.Contains(recorder.Body.String(), `"outcome":"REGISTERED"`) {
		t.Fatalf("body = %s", recorder.Body)
	}
}

func TestParameterRegistrationRefusesASelfDeclaredTenantInAnyCase(t *testing.T) {
	for _, key := range []string{"tenantId", "TENANTID", "tenantid"} {
		var got settlementhttp.ParameterRegistration
		recorder := postParameter(t, parameterRegistrarDouble{got: &got}, "token",
			`{"kind":"settlement-moment","document":{"`+key+`":"SYN-OTHER","moment":"CONFIRM"}}`)
		if recorder.Code != http.StatusBadRequest || got.Kind != "" {
			t.Fatalf("%s: status = %d, registrar got %+v", key, recorder.Code, got)
		}
		if !strings.Contains(recorder.Body.String(), "租户取登录身份") {
			t.Fatalf("%s: body = %s", key, recorder.Body)
		}
	}
}

func TestParameterRegistrationAuthenticatesBeforeReadingTheBody(t *testing.T) {
	var got settlementhttp.ParameterRegistration
	recorder := postParameter(t, parameterRegistrarDouble{got: &got}, "", `not json`)
	if recorder.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d", recorder.Code)
	}
}

func TestParameterRegistrationAnswersRejectedInputWithItsDetail(t *testing.T) {
	var got settlementhttp.ParameterRegistration
	registrar := parameterRegistrarDouble{got: &got, err: settlementhttp.RejectedInput{Detail: "moment：不认得 SOMETIME"}}
	recorder := postParameter(t, registrar, "token", `{"kind":"settlement-moment","document":{"moment":"SOMETIME"}}`)
	if recorder.Code != http.StatusBadRequest || !strings.Contains(recorder.Body.String(), "不认得 SOMETIME") {
		t.Fatalf("status = %d, body = %s", recorder.Code, recorder.Body)
	}
}

func TestParameterRegistrationAnswersBusinessOutcomesWithOK(t *testing.T) {
	var got settlementhttp.ParameterRegistration
	registrar := parameterRegistrarDouble{got: &got, answer: settlementhttp.ParameterAnswer{Outcome: settlementhttp.ParameterTargetMissing, Detail: "先登记账户"}}
	recorder := postParameter(t, registrar, "token", `{"kind":"statement-cycle","document":{"accountId":"SYN-SA-01"}}`)
	if recorder.Code != http.StatusOK || !strings.Contains(recorder.Body.String(), `"outcome":"TARGET_MISSING"`) {
		t.Fatalf("status = %d, body = %s", recorder.Code, recorder.Body)
	}
}

// 未受理是 200 的业务答案，带原因与不成立的那一格：管理台照那一格的中文名示出来。
func TestParameterRegistrationNamesTheFieldThatIsNotAccepted(t *testing.T) {
	var got settlementhttp.ParameterRegistration
	registrar := parameterRegistrarDouble{got: &got, answer: settlementhttp.ParameterAnswer{
		Outcome: settlementhttp.ParameterInputNotAccepted, Detail: "币种与结算政策 SYN-SP-01（v1）上写的不同", Field: "currency",
	}}
	recorder := postParameter(t, registrar, "token", `{"kind":"settlement-account","document":{"accountId":"SYN-SA-01"}}`)
	body := recorder.Body.String()
	if recorder.Code != http.StatusOK || !strings.Contains(body, `"outcome":"INPUT_NOT_ACCEPTED"`) ||
		!strings.Contains(body, `"field":"currency"`) || !strings.Contains(body, `"cause":"币种与结算政策 SYN-SP-01（v1）上写的不同"`) {
		t.Fatalf("status = %d, body = %s", recorder.Code, body)
	}
}

func TestParameterRegistrationWithoutAnAnswerIsNotACallerFault(t *testing.T) {
	var got settlementhttp.ParameterRegistration
	registrar := parameterRegistrarDouble{got: &got, err: errors.New("connection reset")}
	recorder := postParameter(t, registrar, "token", `{"kind":"settlement-moment","document":{"moment":"CONFIRM"}}`)
	if recorder.Code != http.StatusInternalServerError {
		t.Fatalf("status = %d", recorder.Code)
	}
}
