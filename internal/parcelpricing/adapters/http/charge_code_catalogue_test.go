package pricinghttp_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	pricinghttp "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/http"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/application"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
)

// 本文件证计价费用代码目录的两个在线口：登记口取认证出的租户、自报租户按未知键拒、答案按登记族的判据给状态码；列出口逐格
// 转写，内置码没登过时没有版次与登记时刻。

type chargeCodeRegistrarDouble struct {
	result   application.RegisterChargeCodeResult
	commands []application.RegisterChargeCodeCommand
}

func (double *chargeCodeRegistrarDouble) Handle(_ context.Context, command application.RegisterChargeCodeCommand) (application.RegisterChargeCodeResult, error) {
	double.commands = append(double.commands, command)
	return double.result, nil
}

func TestTheChargeCodeRegistrationMouthTakesTheAuthenticatedTenant(t *testing.T) {
	intake, err := pricinghttp.NewOperatorRegistryIntake(registryAuthenticator{grants: []string{"REGISTRY_CONFIGURATION_WRITE"}})
	if err != nil {
		t.Fatal(err)
	}
	post := func(registrar *chargeCodeRegistrarDouble, body string) *httptest.ResponseRecorder {
		t.Helper()
		recorder := httptest.NewRecorder()
		pricinghttp.NewRegisterChargeCodeEndpoint(intake, registrar).ServeHTTP(recorder, closureRequest("t", "/pricing-charge-code-registrations", body))
		return recorder
	}
	recorded := &chargeCodeRegistrarDouble{result: application.RegisterChargeCodeResult{Outcome: application.ChargeCodeRecorded}}
	response := post(recorded, `{"chargeCode": "PEAK_SURCHARGE", "name": "旺季附加费"}`)
	if response.Code != http.StatusCreated || !strings.Contains(response.Body.String(), `"outcome":"REGISTERED"`) ||
		!strings.Contains(response.Body.String(), `"chargeCode":"PEAK_SURCHARGE"`) {
		t.Fatalf("登记 = %d %s", response.Code, response.Body)
	}
	if len(recorded.commands) != 1 || recorded.commands[0].Tenant.String() != "SYN-TENANT-01" || recorded.commands[0].Name != "旺季附加费" {
		t.Fatalf("命令 = %+v", recorded.commands)
	}
	if recorded.commands[0].SeenRevision != nil {
		t.Fatalf("没说照着哪一版 = %v", *recorded.commands[0].SeenRevision)
	}
	raced := &chargeCodeRegistrarDouble{result: application.RegisterChargeCodeResult{Outcome: application.ChargeCodeRevisedSince, Cause: "PEAK_SURCHARGE 刚有人登了；没有动它"}}
	if response := post(raced, `{"chargeCode": "PEAK_SURCHARGE", "name": "旺季附加费", "seenRevision": 0}`); response.Code != http.StatusOK ||
		!strings.Contains(response.Body.String(), `"outcome":"CONFLICT"`) || !strings.Contains(response.Body.String(), `"cause":"PEAK_SURCHARGE 刚有人登了；没有动它"`) ||
		raced.commands[0].SeenRevision == nil || *raced.commands[0].SeenRevision != 0 {
		t.Fatalf("别人刚登过 = %d %s", response.Code, response.Body)
	}
	refused := &chargeCodeRegistrarDouble{result: application.RegisterChargeCodeResult{Outcome: application.ChargeCodeNotAccepted, Field: "name"}}
	if response := post(refused, `{"chargeCode": "PEAK_SURCHARGE", "name": ""}`); response.Code != http.StatusOK ||
		!strings.Contains(response.Body.String(), `"field":"name"`) || strings.Contains(response.Body.String(), `"chargeCode"`) {
		t.Fatalf("未受理 = %d %s", response.Code, response.Body)
	}
	if _, err := intake.IntakeChargeCodeRegistration(t.Context(), closureRequest("t", "/pricing-charge-code-registrations",
		`{"tenant": "SYN-TENANT-02", "chargeCode": "PEAK_SURCHARGE", "name": "旺季附加费"}`)); !errors.Is(err, pricinghttp.ErrMalformedRequest) {
		t.Fatalf("自报租户：err = %v", err)
	}
}

type chargeCodeListDouble struct {
	listings []application.ChargeCodeListing
}

func (double chargeCodeListDouble) Handle(context.Context, domain.TenantID) ([]application.ChargeCodeListing, error) {
	return double.listings, nil
}

func TestTheChargeCodeListTranscribesEachCode(t *testing.T) {
	at := time.Date(2026, 12, 18, 2, 0, 0, 0, time.UTC)
	reader := chargeCodeListDouble{listings: []application.ChargeCodeListing{
		{Code: "BASE_FREIGHT", Name: "基础运费", Revision: 2, RegisteredAt: at, InUse: ports.ChargeCodeUsage{PriceCards: 3, SellPriceCards: 2, WarehousePlans: 1}},
		{Code: "MAXIMUM_CHARGE", Name: "最高收费", BuiltIn: true},
		{Code: "SYN_HANDLING", Revision: 1, RegisteredAt: at},
	}}
	recorder := httptest.NewRecorder()
	pricinghttp.NewQueryChargeCodesEndpoint(intakeDouble{query: catalogueQuery(t)}, reader).
		ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/pricing-charge-codes", nil))
	if recorder.Code != http.StatusOK {
		t.Fatalf("列出 = %d %s", recorder.Code, recorder.Body)
	}
	var body struct {
		Outcome string                       `json:"outcome"`
		Items   []map[string]json.RawMessage `json:"items"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Outcome != "CHARGE_CODES_LISTED" || len(body.Items) != 3 {
		t.Fatalf("答复 = %s", recorder.Body)
	}
	if string(body.Items[0]["registeredAt"]) != `"2026-12-18T02:00:00Z"` || string(body.Items[0]["revision"]) != "2" {
		t.Fatalf("登过的码 = %v", body.Items[0])
	}
	if string(body.Items[0]["priceCardsInUse"]) != "3" || string(body.Items[0]["sellPriceCardsInUse"]) != "2" || string(body.Items[0]["warehousePlansInUse"]) != "1" {
		t.Fatalf("在用数 = %v", body.Items[0])
	}
	if string(body.Items[2]["priceCardsInUse"]) != "0" || string(body.Items[2]["sellPriceCardsInUse"]) != "0" || string(body.Items[2]["warehousePlansInUse"]) != "0" {
		t.Fatalf("没在用的码也要照写零：%v", body.Items[2])
	}
	if _, has := body.Items[1]["revision"]; has || string(body.Items[1]["builtIn"]) != "true" {
		t.Fatalf("内置码 = %v", body.Items[1])
	}
	if _, has := body.Items[2]["name"]; has {
		t.Fatalf("没起名的码不该有 name 键：%v", body.Items[2])
	}
}
