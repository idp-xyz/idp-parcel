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

type resolutionKeyReaderDouble struct {
	records []commercialhttp.ResolutionKeyRecord
}

func (double resolutionKeyReaderDouble) ListResolutionKeys(context.Context, domain.TenantID) ([]commercialhttp.ResolutionKeyRecord, error) {
	return double.records, nil
}

const resolutionKeyBody = `{"customerAccountId": "SYN-ACCT-01", "scope": "SYN-SCOPE", "legalEntity": "SYN-LE-01",
	"anchorPolicyVersion": "SYN-ANCHOR-01", "anchorAt": "2026-01-03T16:00:00Z",
	"requiredBases": ["CUSTOMER_CONTRACT", "SETTLEMENT_POLICY"],
	"settlement": {"counterparty": "SYN-PARTY-01", "chargeScope": "SYN-CHARGE", "currency": "CNY"}}`

// 登记口吃受控 CLI 那一份去掉 tenantId，租户取认证结果；给了结算节却缺一维、未知依据种类、自报租户都答请求畸形。
func TestResolutionKeyRegistrationTakesTheCLIShapeWithTheAuthenticatedTenant(t *testing.T) {
	intake := operatorIntake(t)
	registration, err := intake.IntakeResolutionKeyRegistration(context.Background(), operatorRequest("t", resolutionKeyBody))
	if err != nil {
		t.Fatalf("intake: %v", err)
	}
	if registration.Tenant.String() != operatorAuthenticatedTenant || registration.CustomerAccountID.String() != "SYN-ACCT-01" ||
		len(registration.RequiredBases) != 2 || registration.RequiredBases[1] != domain.SettlementPolicyObject ||
		registration.SettlementCurrency.String() != "CNY" || !registration.AnchorAt.Equal(time.Date(2026, 1, 3, 16, 0, 0, 0, time.UTC)) {
		t.Fatalf("registration = %+v", registration)
	}
	for name, body := range map[string]string{
		"self-reported tenant":           strings.Replace(resolutionKeyBody, "{", `{"tenantId": "SYN-TENANT-01", `, 1),
		"unknown kind":                   strings.Replace(resolutionKeyBody, "SETTLEMENT_POLICY", "NOT_A_KIND", 1),
		"settlement missing a dimension": strings.Replace(resolutionKeyBody, `"currency": "CNY"`, `"currency": ""`, 1),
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

// 列表照登记值交回；没登结算与信用的行不带那两节。
func TestResolutionKeyListShowsTheRegisteredDimensions(t *testing.T) {
	anchor := time.Date(2026, 1, 3, 16, 0, 0, 0, time.UTC)
	endpoint := commercialhttp.NewQueryResolutionKeysEndpoint(intakeDouble{query: catalogueQuery(t)}, resolutionKeyReaderDouble{records: []commercialhttp.ResolutionKeyRecord{
		{CustomerAccountID: "SYN-ACCT-01", Scope: "SYN-SCOPE", LegalEntity: "SYN-LE-01", AnchorPolicy: "SYN-ANCHOR-01", AnchorAt: anchor,
			RequiredBases: []string{"SERVICE_PRODUCT"}, RegisteredAt: anchor},
		{CustomerAccountID: "SYN-ACCT-02", Scope: "SYN-SCOPE", LegalEntity: "SYN-LE-01", AnchorPolicy: "SYN-ANCHOR-01", AnchorAt: anchor,
			RequiredBases: []string{"CUSTOMER_CONTRACT", "SETTLEMENT_POLICY"}, SettlementCounterparty: "SYN-PARTY-02",
			SettlementChargeScope: "SYN-CHARGE", SettlementCurrency: "CNY", RegisteredAt: anchor},
	}})
	recorder := httptest.NewRecorder()
	endpoint.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/commercial-resolution-keys", nil))
	var body struct {
		Outcome string `json:"outcome"`
		Keys    []map[string]any
	}
	if err := json.Unmarshal(recorder.Body.Bytes(), &body); err != nil || recorder.Code != http.StatusOK ||
		body.Outcome != "RESOLUTION_KEYS_LISTED" || len(body.Keys) != 2 {
		t.Fatalf("list = %d %s", recorder.Code, recorder.Body.String())
	}
	if _, present := body.Keys[0]["settlement"]; present {
		t.Fatalf("没登结算却带了结算节：%v", body.Keys[0])
	}
	settlement, _ := body.Keys[1]["settlement"].(map[string]any)
	if settlement["currency"] != "CNY" || body.Keys[1]["anchorAt"] != "2026-01-03T16:00:00Z" {
		t.Fatalf("second = %v", body.Keys[1])
	}
	post := httptest.NewRecorder()
	endpoint.ServeHTTP(post, httptest.NewRequest(http.MethodPost, "/commercial-resolution-keys", nil))
	if post.Code != http.StatusMethodNotAllowed {
		t.Fatalf("POST = %d", post.Code)
	}
}
