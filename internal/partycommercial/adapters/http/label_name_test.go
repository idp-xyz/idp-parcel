package commercialhttp_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	commercialhttp "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/http"
	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
)

type labelNameDouble struct {
	scopes   map[string]string
	displays map[string]string
}

func (double *labelNameDouble) SaveScopeName(_ context.Context, tenant domain.TenantID, scope, name, registrant string) (ports.LabelSaveOutcome, error) {
	key := tenant.String() + "/" + scope
	if existing, ok := double.scopes[key]; ok {
		if existing == name {
			return ports.LabelAlreadyRegistered, nil
		}
		return ports.LabelContentConflict, nil
	}
	double.scopes[key] = name
	return ports.LabelSaved, nil
}

func (double *labelNameDouble) SaveDisplayName(_ context.Context, tenant domain.TenantID, objectID, version, name string) (ports.LabelSaveOutcome, error) {
	if objectID != "SYN-PROD-01" {
		return ports.LabelNotFound, nil
	}
	double.displays[tenant.String()+"/"+objectID+"/"+version] = name
	return ports.LabelSaved, nil
}

// Covers: 两个名册登记口挂操作者渠道的登记册 Intake——租户取认证结果，载荷带 tenantId 即拒，无令牌在解载荷前就拒；
// 三格去首尾空白后留空答请求畸形；同内容再登答已登记、换叫法答内容冲突，产品不存在答 NOT_FOUND，都是 200 带 outcome。
func TestLabelNameRegistrationsTakeTheTenantFromTheOperatorAndRefuseBlankFields(t *testing.T) {
	double := &labelNameDouble{scopes: map[string]string{}, displays: map[string]string{}}
	scope := commercialhttp.NewRegisterScopeNameEndpoint(operatorIntake(t), double)
	display := commercialhttp.NewRegisterDisplayNameEndpoint(operatorIntake(t), double)

	outcome := func(t *testing.T, handler http.Handler, token, body string) (int, string) {
		t.Helper()
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, operatorRequest(token, body))
		var answer struct {
			Outcome string `json:"outcome"`
			Error   struct {
				Code string `json:"code"`
			} `json:"error"`
		}
		if err := json.Unmarshal(response.Body.Bytes(), &answer); err != nil {
			t.Fatalf("decode %q: %v", response.Body.String(), err)
		}
		if answer.Outcome != "" {
			return response.Code, answer.Outcome
		}
		return response.Code, answer.Error.Code
	}

	if status, got := outcome(t, scope, "", `{"scope":"SCOPE-1","name":"华南"}`); status != http.StatusUnauthorized || got != "OPERATOR_CREDENTIAL_REJECTED" {
		t.Fatalf("无令牌 = %d %s", status, got)
	}
	if status, got := outcome(t, scope, "token", `{"tenantId":"SYN-TENANT-02","scope":"SCOPE-1","name":"华南"}`); status != http.StatusBadRequest || got != "MALFORMED_REQUEST" {
		t.Fatalf("自报租户 = %d %s", status, got)
	}
	if status, got := outcome(t, scope, "token", `{"scope":"SCOPE-1","name":"  "}`); status != http.StatusBadRequest || got != "MALFORMED_REQUEST" {
		t.Fatalf("叫法留空 = %d %s", status, got)
	}
	if status, got := outcome(t, scope, "token", `{"scope":" SCOPE-1 ","name":" 华南 "}`); status != http.StatusOK || got != "SAVED" {
		t.Fatalf("首登 = %d %s", status, got)
	}
	if double.scopes[operatorAuthenticatedTenant+"/SCOPE-1"] != "华南" {
		t.Fatalf("租户或去空白没按认证结果落：%v", double.scopes)
	}
	if _, got := outcome(t, scope, "token", `{"scope":"SCOPE-1","name":"华南"}`); got != "ALREADY_REGISTERED" {
		t.Fatalf("同内容再登 = %s", got)
	}
	if _, got := outcome(t, scope, "token", `{"scope":"SCOPE-1","name":"华东"}`); got != "CONTENT_CONFLICT" {
		t.Fatalf("换叫法 = %s", got)
	}

	if status, got := outcome(t, display, "token", `{"objectId":"SYN-PROD-01","version":"","name":"标快"}`); status != http.StatusBadRequest || got != "MALFORMED_REQUEST" {
		t.Fatalf("版本留空 = %d %s", status, got)
	}
	if status, got := outcome(t, display, "token", `{"objectId":"SYN-PROD-09","version":"v1","name":"标快"}`); status != http.StatusOK || got != "NOT_FOUND" {
		t.Fatalf("产品不存在 = %d %s", status, got)
	}
	if status, got := outcome(t, display, "token", `{"objectId":"SYN-PROD-01","version":"v1","name":"标快"}`); status != http.StatusOK || got != "SAVED" {
		t.Fatalf("登产品名称 = %d %s", status, got)
	}
}

type failingLabelNames struct{}

func (failingLabelNames) SaveScopeName(context.Context, domain.TenantID, string, string, string) (ports.LabelSaveOutcome, error) {
	return "", errors.New("down")
}

func (failingLabelNames) SaveDisplayName(context.Context, domain.TenantID, string, string, string) (ports.LabelSaveOutcome, error) {
	return "", errors.New("down")
}

func TestLabelNameRegistrationsAnswerNoAnswerFormedWhenTheStoreFails(t *testing.T) {
	handler := commercialhttp.NewRegisterScopeNameEndpoint(operatorIntake(t), failingLabelNames{})
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, operatorRequest("token", `{"scope":"SCOPE-1","name":"华南"}`))
	if response.Code != http.StatusInternalServerError {
		t.Fatalf("存储故障 = %d %s", response.Code, response.Body.String())
	}
}
