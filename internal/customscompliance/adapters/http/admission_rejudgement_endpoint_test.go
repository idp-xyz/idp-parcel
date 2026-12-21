package customshttp_test

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	customshttp "go.idp.xyz/idp-parcel/internal/customscompliance/adapters/http"
	"go.idp.xyz/idp-parcel/internal/customscompliance/application"
)

type capturingRejudger struct {
	command application.RejudgeActionAdmissionCommand
	calls   int
	err     error
}

func (fake *capturingRejudger) Handle(
	_ context.Context, command application.RejudgeActionAdmissionCommand,
) (application.RejudgeActionAdmissionResult, error) {
	fake.command = command
	fake.calls++
	return application.RejudgeActionAdmissionResult{}, fake.err
}

// 重新检查口按放行门禁核对这一种决定认证；租户取认证结果，载荷只有判断标识一格——对象、动作与时点一概不收，收了就能把没人问过
// 的动作记进册。没有令牌 401，坏报文 400，编排都不被调到；编排报错答 500，不答空结论。
func TestTheRejudgementFaceTakesOnlyTheJudgementFromTheCaller(t *testing.T) {
	const path = "/customs-action-admission-rejudgements"
	var asked []customshttp.OperatorDecision
	intake, err := customshttp.NewOperatorDecisionIntake(decisionAuthenticator{asked: &asked})
	if err != nil {
		t.Fatal(err)
	}
	rejudger := &capturingRejudger{err: errors.New("dependency down")}
	endpoint := customshttp.NewRejudgeActionAdmissionEndpoint(intake, rejudger)
	response := httptest.NewRecorder()
	endpoint.ServeHTTP(response, post(path, `{"judgement":" SYN-JUDGEMENT-01 "}`))
	if len(asked) != 1 || asked[0] != customshttp.OperatorDecisionReleaseGateVerification {
		t.Fatalf("asked = %v", asked)
	}
	if rejudger.command.TenantID.String() != "SYN-TENANT-01" || rejudger.command.JudgementID != "SYN-JUDGEMENT-01" {
		t.Fatalf("command = %+v", rejudger.command)
	}
	if response.Code != http.StatusInternalServerError {
		t.Fatalf("编排报错 = %d", response.Code)
	}

	for name, body := range map[string]string{
		"带租户":  `{"judgement":"J","tenantId":"T"}`,
		"带对象":  `{"judgement":"J","object":"SYN-PCL-01"}`,
		"多余内容": `{"judgement":"J"} {}`,
	} {
		refused := httptest.NewRecorder()
		endpoint.ServeHTTP(refused, post(path, body))
		if refused.Code != http.StatusBadRequest {
			t.Errorf("%s: %d，要 400", name, refused.Code)
		}
	}
	anonymous := httptest.NewRecorder()
	endpoint.ServeHTTP(anonymous, httptest.NewRequest(http.MethodPost, path, nil))
	if anonymous.Code != http.StatusUnauthorized {
		t.Errorf("没有令牌 = %d", anonymous.Code)
	}
	if rejudger.calls != 1 {
		t.Fatalf("坏报文与没令牌把编排也调了：共 %d 次", rejudger.calls)
	}
}
