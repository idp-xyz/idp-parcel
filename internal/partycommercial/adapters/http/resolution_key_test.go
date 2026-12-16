package commercialhttp_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	commercialhttp "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/http"
	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

type resolutionKeyRegistrarDouble struct {
	outcome string
	err     error
	got     *commercialhttp.ResolutionKeyRegistration
}

func (double resolutionKeyRegistrarDouble) RegisterResolutionKey(_ context.Context, registration commercialhttp.ResolutionKeyRegistration) (string, error) {
	if double.got != nil {
		*double.got = registration
	}
	return double.outcome, double.err
}

// keyRegistrant 认证出固定的一位操作者，用来看登记人从哪里来。
type keyRegistrant struct{ operator domain.OperatorSubject }

func (registrant keyRegistrant) AuthenticateRegistryWrite(_ context.Context, token string) (commercialhttp.OperatorIdentity, error) {
	if token == "" {
		return commercialhttp.OperatorIdentity{}, commercialhttp.ErrOperatorCredentialRejected
	}
	tenant, err := domain.NewTenantID(operatorAuthenticatedTenant)
	return commercialhttp.OperatorIdentity{Tenant: tenant, Operator: registrant.operator}, err
}

type resolutionKeyReaderDouble struct {
	records []commercialhttp.ResolutionKeyRecord
}

func (double resolutionKeyReaderDouble) ListResolutionKeys(context.Context, domain.TenantID) ([]commercialhttp.ResolutionKeyRecord, error) {
	return double.records, nil
}

const resolutionKeyBody = `{"customerAccountId": "SYN-ACCT-01", "scope": "SYN-SCOPE", "legalEntity": "SYN-LE-01",
	"requiredBases": ["CUSTOMER_CONTRACT", "SETTLEMENT_POLICY"],
	"settlement": {"counterparty": "SYN-PARTY-01", "chargeScope": "SYN-CHARGE", "currency": "CNY"}}`

// 登记口吃受控 CLI 那一份去掉 tenantId，租户与登记人取认证结果；给了结算节却缺一维、未知依据种类、自报租户或登记人都答请求
// 畸形。改版带在哪一版上改与起用时刻，不带就是给账户登第一版。
func TestResolutionKeyRegistrationTakesTheCLIShapeWithTheAuthenticatedTenant(t *testing.T) {
	operator, err := domain.NewOperatorSubject(catValue(t, domain.NewOperatorSubjectReference, "SYN-ISSUER#SYN-OPERATOR-01"), nil)
	if err != nil {
		t.Fatal(err)
	}
	intake, err := commercialhttp.NewOperatorRegistryIntake(keyRegistrant{operator: operator})
	if err != nil {
		t.Fatal(err)
	}
	registration, err := intake.IntakeResolutionKeyRegistration(context.Background(), operatorRequest("t", resolutionKeyBody))
	if err != nil {
		t.Fatalf("intake: %v", err)
	}
	if registration.Tenant.String() != operatorAuthenticatedTenant || registration.CustomerAccountID.String() != "SYN-ACCT-01" ||
		len(registration.RequiredBases) != 2 || registration.RequiredBases[1] != domain.SettlementPolicyObject ||
		registration.SettlementCurrency.String() != "CNY" || registration.RegisteredBy.String() != "SYN-ISSUER#SYN-OPERATOR-01" ||
		registration.BaseVersion != 0 || !registration.EffectiveFrom.IsZero() {
		t.Fatalf("registration = %+v", registration)
	}
	revised, err := intake.IntakeResolutionKeyRegistration(context.Background(), operatorRequest("t",
		strings.Replace(resolutionKeyBody, "{", `{"baseVersion": 2, "effectiveFrom": "2026-08-01T00:00:00+08:00", `, 1)))
	if err != nil || revised.BaseVersion != 2 || !revised.EffectiveFrom.Equal(time.Date(2026, 7, 31, 16, 0, 0, 0, time.UTC)) {
		t.Fatalf("revised = %+v err = %v", revised, err)
	}
	for name, body := range map[string]string{
		"self-reported tenant":           strings.Replace(resolutionKeyBody, "{", `{"tenantId": "SYN-TENANT-01", `, 1),
		"unknown kind":                   strings.Replace(resolutionKeyBody, "SETTLEMENT_POLICY", "NOT_A_KIND", 1),
		"settlement missing a dimension": strings.Replace(resolutionKeyBody, `"currency": "CNY"`, `"currency": ""`, 1),
		"self-reported registrant":       strings.Replace(resolutionKeyBody, "{", `{"registeredBy": "x", `, 1),
		"anchor no longer registered":    strings.Replace(resolutionKeyBody, "{", `{"anchorAt": "2026-01-03T16:00:00Z", `, 1),
		"unknown field":                  strings.Replace(resolutionKeyBody, "{", `{"contract": "x", `, 1),
	} {
		if _, err := intake.IntakeResolutionKeyRegistration(context.Background(), operatorRequest("t", body)); !errors.Is(err, commercialhttp.ErrMalformedRequest) {
			t.Fatalf("%s: err = %v, want ErrMalformedRequest", name, err)
		}
	}
}

// 新登答 201，重放与内容冲突答 200 并照名交回；登记处判不过的拒绝答 400 并带理由，依赖故障只答没形成答案。
func TestResolutionKeyRegistrationAnswersByOutcome(t *testing.T) {
	serve := func(registrar commercialhttp.ResolutionKeyRegistrar) *httptest.ResponseRecorder {
		endpoint := commercialhttp.NewRegisterResolutionKeyEndpoint(operatorIntake(t), registrar)
		recorder := httptest.NewRecorder()
		endpoint.ServeHTTP(recorder, operatorRequest("t", resolutionKeyBody))
		return recorder
	}
	var got commercialhttp.ResolutionKeyRegistration
	if recorder := serve(resolutionKeyRegistrarDouble{outcome: "SAVED", got: &got}); recorder.Code != http.StatusCreated ||
		!strings.Contains(recorder.Body.String(), `"SAVED"`) || got.LegalEntity.String() != "SYN-LE-01" {
		t.Fatalf("SAVED = %d %s", recorder.Code, recorder.Body.String())
	}
	if recorder := serve(resolutionKeyRegistrarDouble{outcome: "CONTENT_CONFLICT"}); recorder.Code != http.StatusOK ||
		!strings.Contains(recorder.Body.String(), `"CONTENT_CONFLICT"`) {
		t.Fatalf("CONTENT_CONFLICT = %d %s", recorder.Code, recorder.Body.String())
	}
	refused := serve(resolutionKeyRegistrarDouble{err: fmt.Errorf("%w: 要结算依据就必须一并要客户合同", commercialhttp.ErrMalformedRequest)})
	var problem struct {
		Error struct{ Code, Detail string } `json:"error"`
	}
	if err := json.Unmarshal(refused.Body.Bytes(), &problem); err != nil || refused.Code != http.StatusBadRequest ||
		problem.Error.Code != "MALFORMED_REQUEST" || problem.Error.Detail != "要结算依据就必须一并要客户合同" {
		t.Fatalf("refused = %d %s", refused.Code, refused.Body.String())
	}
	if broken := serve(resolutionKeyRegistrarDouble{err: errors.New("db down")}); broken.Code != http.StatusInternalServerError ||
		strings.Contains(broken.Body.String(), "db down") {
		t.Fatalf("broken = %d %s", broken.Code, broken.Body.String())
	}
}

// 列表一个账户一条，各版新的在前、带现行版本号；第一版不带起用时刻，没登结算与信用的版不带那两节，没有登记人的不带那一格。
func TestResolutionKeyListShowsEveryVersionOfAnAccount(t *testing.T) {
	registeredAt := time.Date(2026, 1, 3, 16, 0, 0, 0, time.UTC)
	start := time.Date(2026, 8, 1, 0, 0, 0, 0, time.UTC)
	endpoint := commercialhttp.NewQueryResolutionKeysEndpoint(intakeDouble{query: catalogueQuery(t)}, resolutionKeyReaderDouble{records: []commercialhttp.ResolutionKeyRecord{
		{CustomerAccountID: "SYN-ACCT-01", CurrentVersion: 1, Versions: []commercialhttp.ResolutionKeyVersionRecord{
			{Version: 2, EffectiveFrom: start, RegisteredAt: registeredAt, RegisteredBy: "SYN-ISSUER#SYN-OPERATOR-01",
				Scope: "SYN-SCOPE", LegalEntity: "SYN-LE-02", RequiredBases: []string{"CUSTOMER_CONTRACT", "SETTLEMENT_POLICY"},
				SettlementCounterparty: "SYN-PARTY-01", SettlementChargeScope: "SYN-CHARGE", SettlementCurrency: "CNY"},
			{Version: 1, RegisteredAt: registeredAt, Scope: "SYN-SCOPE", LegalEntity: "SYN-LE-01", RequiredBases: []string{"SERVICE_PRODUCT"}},
		}},
	}})
	recorder := httptest.NewRecorder()
	endpoint.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/commercial-resolution-keys", nil))
	var body struct {
		Outcome string `json:"outcome"`
		Keys    []struct {
			CustomerAccountID string           `json:"customerAccountId"`
			CurrentVersion    int              `json:"currentVersion"`
			Versions          []map[string]any `json:"versions"`
		} `json:"keys"`
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil || recorder.Code != http.StatusOK ||
		body.Outcome != "RESOLUTION_KEYS_LISTED" || len(body.Keys) != 1 || len(body.Keys[0].Versions) != 2 {
		t.Fatalf("list = %d %s", recorder.Code, recorder.Body.String())
	}
	if body.Keys[0].CustomerAccountID != "SYN-ACCT-01" || body.Keys[0].CurrentVersion != 1 {
		t.Fatalf("account = %+v", body.Keys[0])
	}
	second, first := body.Keys[0].Versions[0], body.Keys[0].Versions[1]
	settlement, _ := second["settlement"].(map[string]any)
	if settlement["currency"] != "CNY" || second["effectiveFrom"] != "2026-08-01T00:00:00Z" ||
		second["registeredBy"] != "SYN-ISSUER#SYN-OPERATOR-01" || second["legalEntity"] != "SYN-LE-02" {
		t.Fatalf("second version = %v", second)
	}
	for _, absent := range []string{"settlement", "credit", "effectiveFrom", "registeredBy"} {
		if _, present := first[absent]; present {
			t.Fatalf("第一版带了没登的 %s：%v", absent, first)
		}
	}
	post := httptest.NewRecorder()
	endpoint.ServeHTTP(post, httptest.NewRequest(http.MethodPost, "/commercial-resolution-keys", nil))
	if post.Code != http.StatusMethodNotAllowed {
		t.Fatalf("POST = %d", post.Code)
	}
}
