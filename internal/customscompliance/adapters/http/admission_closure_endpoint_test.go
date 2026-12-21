package customshttp_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	customshttp "go.idp.xyz/idp-parcel/internal/customscompliance/adapters/http"
	"go.idp.xyz/idp-parcel/internal/customscompliance/application"
	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
)

// closureBook 只记得一份没过门的判断，照真的编排答；接口测试要的是真结果走一遍响应形状。
type closureBook struct {
	closure domain.ActionAdmissionClosure
	closed  bool
}

func (book *closureBook) FindActionAdmissionAnswer(_ context.Context, _ domain.TenantID, id string) (domain.AdmissionAnswer, bool, error) {
	return domain.AdmissionBlocked, id == "SYN-JUDGEMENT-01", nil
}

func (book *closureBook) SaveActionAdmissionClosure(_ context.Context, _ domain.TenantID, _ string, closure domain.ActionAdmissionClosure) (bool, error) {
	if book.closed {
		return false, nil
	}
	book.closure, book.closed = closure, true
	return true, nil
}

func (book *closureBook) FindActionAdmissionClosure(context.Context, domain.TenantID, string) (domain.ActionAdmissionClosure, bool, error) {
	return book.closure, book.closed, nil
}

type closureEndpointClock struct{}

func (closureEndpointClock) Now() time.Time { return time.Date(2026, 12, 21, 8, 0, 0, 0, time.UTC) }

// 了结口按放行门禁核对这一种决定认证；了结的人取认证结果，载荷只有判断标识与原因。新记一条 201，先到者已在册 200 并交回那一条；
// 坏报文 400、没有令牌 401，都不写。
func TestTheClosureFaceRecordsTheAuthenticatedOperator(t *testing.T) {
	const path = "/customs-action-admission-closures"
	var asked []customshttp.OperatorDecision
	intake, err := customshttp.NewOperatorDecisionIntake(decisionAuthenticator{asked: &asked})
	if err != nil {
		t.Fatal(err)
	}
	book := &closureBook{}
	handler, err := application.NewCloseActionAdmissionHandler(book, closureEndpointClock{})
	if err != nil {
		t.Fatal(err)
	}
	endpoint := customshttp.NewCloseActionAdmissionEndpoint(intake, handler)
	send := func(request *http.Request) (int, struct {
		Outcome string `json:"outcome"`
		Closure *struct {
			Reason   string `json:"reason"`
			ClosedBy string `json:"closedBy"`
			ClosedAt string `json:"closedAt"`
		} `json:"closure"`
	}) {
		t.Helper()
		var body struct {
			Outcome string `json:"outcome"`
			Closure *struct {
				Reason   string `json:"reason"`
				ClosedBy string `json:"closedBy"`
				ClosedAt string `json:"closedAt"`
			} `json:"closure"`
		}
		response := httptest.NewRecorder()
		endpoint.ServeHTTP(response, request)
		if response.Code < 300 {
			if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
				t.Fatalf("答复体：%v", err)
			}
		}
		return response.Code, body
	}

	for name, body := range map[string]string{
		"带租户":  `{"judgement":"SYN-JUDGEMENT-01","reason":"货已送达","tenantId":"T"}`,
		"带了结人": `{"judgement":"SYN-JUDGEMENT-01","reason":"货已送达","closedBy":"别人"}`,
	} {
		if status, _ := send(post(path, body)); status != http.StatusBadRequest {
			t.Errorf("%s: %d，要 400", name, status)
		}
	}
	if status, _ := send(httptest.NewRequest(http.MethodPost, path, nil)); status != http.StatusUnauthorized {
		t.Errorf("没有令牌 = %d", status)
	}
	if book.closed {
		t.Fatal("坏报文与没令牌不该写下了结")
	}

	asked = nil
	status, first := send(post(path, `{"judgement":" SYN-JUDGEMENT-01 ","reason":"货已送达"}`))
	if len(asked) != 1 || asked[0] != customshttp.OperatorDecisionReleaseGateVerification {
		t.Fatalf("asked = %v", asked)
	}
	if status != http.StatusCreated || first.Outcome != "CLOSED" || first.Closure == nil || first.Closure.Reason != "货已送达" ||
		first.Closure.ClosedBy == "" || first.Closure.ClosedAt != "2026-12-21T08:00:00Z" {
		t.Fatalf("了结 = %d %+v", status, first)
	}
	status, again := send(post(path, `{"judgement":"SYN-JUDGEMENT-01","reason":"另一个原因"}`))
	if status != http.StatusOK || again.Outcome != "ALREADY_CLOSED" || again.Closure == nil || again.Closure.Reason != "货已送达" {
		t.Fatalf("再了结 = %d %+v", status, again)
	}
	if status, missing := send(post(path, `{"judgement":"SYN-OTHER","reason":"货已送达"}`)); status != http.StatusOK ||
		missing.Outcome != "JUDGEMENT_NOT_FOUND" || missing.Closure != nil {
		t.Fatalf("不在册 = %d %+v", status, missing)
	}
}
