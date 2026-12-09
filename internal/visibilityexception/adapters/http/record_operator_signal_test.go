package visibilityhttp_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"testing"

	visibilityhttp "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/http"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/application"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
)

// trackedParcelStub 是登记异常端点测试里的追踪记录：记下被问的租户，答认不认得这件包裹。
type trackedParcelStub struct {
	tracked bool
	err     error
	tenants []string
}

func (stub *trackedParcelStub) ParcelTracked(_ context.Context, tenant domain.TenantID, _ domain.TrackedParcelReference) (bool, error) {
	stub.tenants = append(stub.tenants, tenant.String())
	return stub.tracked, stub.err
}

// refusingSignalRaiser 是不该被走到的信号编排：这几格都在进编排之前答完。
type refusingSignalRaiser struct{ t *testing.T }

func (raiser refusingSignalRaiser) Handle(context.Context, application.RaiseSignalCommand) (application.RaiseSignalResult, error) {
	raiser.t.Fatal("没进编排的几格却进了信号编排")
	return application.RaiseSignalResult{}, nil
}

// Covers: 手工登记异常的运营决定口——按它自己那一种决定认证，租户取认证结果；没令牌 401；载荷多带一格（自报登记人）或包裹
// 立不起来 400；认不出包裹与经过空着各是 200 的业务答案；追踪记录读不动答 5xx。开期、建案那几格由组合根的真库用例钉。
func TestTheOperatorSignalFaceRecordsUnderItsOwnDecisionKind(t *testing.T) {
	parcels := &trackedParcelStub{}
	handler, err := application.NewRecordOperatorSignalHandler(application.RecordOperatorSignalDeps{
		Parcels: parcels, Signals: refusingSignalRaiser{t: t}, Clock: caseClock{},
	})
	if err != nil {
		t.Fatal(err)
	}
	var asked []visibilityhttp.OperatorDecision
	intake, err := visibilityhttp.NewOperatorDecisionIntake(caseDecisionAuthenticator{asked: &asked})
	if err != nil {
		t.Fatal(err)
	}
	endpoint := visibilityhttp.NewRecordOperatorSignalEndpoint(intake, handler)
	payload := func(parcel, account string) string {
		raw, _ := json.Marshal(map[string]string{
			"parcel": parcel, "signalKind": "DELIVERY_FAILED", "confidence": "CARRIER_CONFIRMED", "original": "SYN-NOTICE-1", "account": account,
		})
		return string(raw)
	}
	outcomeOf := func(raw []byte) string {
		t.Helper()
		var body struct {
			Outcome string `json:"outcome"`
		}
		if err := json.Unmarshal(raw, &body); err != nil {
			t.Fatalf("响应不是 JSON：%v（%s）", err, raw)
		}
		return body.Outcome
	}

	if status, _ := serveRaw(t, endpoint, "", payload("SYN-PARCEL-1", "来电")); status != http.StatusUnauthorized {
		t.Fatalf("没令牌 = %d, want 401", status)
	}
	if status, _ := serveRaw(t, endpoint, "token", `{"parcel":"SYN-PARCEL-1","signalKind":"DELIVERY_FAILED","confidence":"CARRIER_CONFIRMED","original":"SYN-NOTICE-1","account":"x","operator":"mallory"}`); status != http.StatusBadRequest {
		t.Fatalf("自报登记人 = %d, want 400", status)
	}
	if status, _ := serveRaw(t, endpoint, "token", payload(" ", "来电")); status != http.StatusBadRequest {
		t.Fatalf("包裹立不起来 = %d, want 400", status)
	}

	status, raw := serveRaw(t, endpoint, "token", payload("SYN-PARCEL-TYPO", "来电"))
	if status != http.StatusOK || outcomeOf(raw) != "PARCEL_NOT_TRACKED" {
		t.Fatalf("认不出包裹 = %d %s, want 200 PARCEL_NOT_TRACKED", status, raw)
	}
	if len(parcels.tenants) != 1 || parcels.tenants[0] != "SYN-TENANT-01" {
		t.Fatalf("问追踪记录的租户 = %v, want 认证出的租户", parcels.tenants)
	}
	parcels.tracked = true
	status, raw = serveRaw(t, endpoint, "token", payload("SYN-PARCEL-1", "  "))
	if status != http.StatusOK || outcomeOf(raw) != "NOT_ACCEPTED" {
		t.Fatalf("经过空着 = %d %s, want 200 NOT_ACCEPTED", status, raw)
	}
	parcels.err = errors.New("down")
	if status, _ := serveRaw(t, endpoint, "token", payload("SYN-PARCEL-1", "来电")); status != http.StatusInternalServerError {
		t.Fatalf("追踪记录读不动 = %d, want 5xx", status)
	}
	for _, decision := range asked {
		if decision != visibilityhttp.OperatorDecisionExceptionSignalRecord {
			t.Fatalf("按 %s 认证了登记异常", decision)
		}
	}
}
