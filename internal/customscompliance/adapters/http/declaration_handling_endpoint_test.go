package customshttp_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	customshttp "go.idp.xyz/idp-parcel/internal/customscompliance/adapters/http"
	"go.idp.xyz/idp-parcel/internal/customscompliance/application"
)

type capturingHandlingStater struct {
	command application.StateDeclarationHandlingCommand
	calls   int
}

func (fake *capturingHandlingStater) Handle(_ context.Context, command application.StateDeclarationHandlingCommand) (application.StateDeclarationHandlingResult, error) {
	fake.command = command
	fake.calls++
	return application.StateDeclarationHandlingResult{}, nil
}

// Covers: dox/contexts/customs-compliance.md「报关费」——由谁报关按申报提交那一种决定认证，租户与写的人取认证结果；载荷是封闭的，
// 带写的人或报关费的答复即坏报文，编排一次也不被调到；编排答出没名字的结果按 500 响亮报错，不编一格。
func TestStatingWhoHandlesADeclarationTakesIdentityFromTheEnvelope(t *testing.T) {
	var asked []customshttp.OperatorDecision
	intake, err := customshttp.NewOperatorDecisionIntake(decisionAuthenticator{asked: &asked})
	if err != nil {
		t.Fatal(err)
	}
	stater := &capturingHandlingStater{}
	endpoint := customshttp.NewStateDeclarationHandlingEndpoint(intake, stater)
	response := httptest.NewRecorder()
	endpoint.ServeHTTP(response, post("/customs-declaration-handlings",
		`{"unitId":"SYN-DU-1","handling":"ENTRUSTED","agreement":"SYN-BROKER","reason":"SYN-REASON"}`))
	if len(asked) != 1 || asked[0] != customshttp.OperatorDecisionDeclarationSubmission {
		t.Fatalf("按哪一种决定认证 = %v", asked)
	}
	got := stater.command
	if got.TenantID.String() != "SYN-TENANT-01" || got.StatedBy != "https://issuer#alice" || got.UnitID != "SYN-DU-1" ||
		got.Kind != "ENTRUSTED" || got.Agreement != "SYN-BROKER" || got.Reason != "SYN-REASON" {
		t.Fatalf("命令 = %+v", got)
	}
	if response.Code != http.StatusInternalServerError || !json.Valid(response.Body.Bytes()) {
		t.Fatalf("没名字的结果 = %d %s", response.Code, response.Body)
	}
	for name, body := range map[string]string{
		"带写的人":   `{"unitId":"SYN-DU-1","handling":"OWN","statedBy":"bob"}`,
		"带报关费答复": `{"unitId":"SYN-DU-1","handling":"OWN","charge":{"standing":"CHARGE_FORMED"}}`,
		"多余内容":   `{"unitId":"SYN-DU-1","handling":"OWN"} {}`,
	} {
		response := httptest.NewRecorder()
		endpoint.ServeHTTP(response, post("/customs-declaration-handlings", body))
		if response.Code != http.StatusBadRequest {
			t.Fatalf("%s = %d %s", name, response.Code, response.Body)
		}
	}
	if stater.calls != 1 {
		t.Fatalf("坏报文也调到了编排：%d 次", stater.calls)
	}
}
