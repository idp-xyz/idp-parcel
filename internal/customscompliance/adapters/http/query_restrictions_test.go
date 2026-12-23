package customshttp_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	customshttp "go.idp.xyz/idp-parcel/internal/customscompliance/adapters/http"
	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
)

// stubRestrictions 是两本限制册读口的替身：交回预置的行或故障。
type stubRestrictions struct {
	regulatory []domain.RegulatoryRestriction
	internal   []domain.InternalRestriction
	err        error
}

func (stub *stubRestrictions) ListRegulatoryRestrictions(
	context.Context, domain.TenantID, customerscope.Visibility, int, cataloguepage.Query,
) (cataloguepage.Result[domain.RegulatoryRestriction], error) {
	return cataloguepage.Result[domain.RegulatoryRestriction]{Rows: stub.regulatory, Total: int64(len(stub.regulatory))}, stub.err
}

func (stub *stubRestrictions) ListInternalRestrictions(
	context.Context, domain.TenantID, customerscope.Visibility, int, cataloguepage.Query,
) (cataloguepage.Result[domain.InternalRestriction], error) {
	return cataloguepage.Result[domain.InternalRestriction]{Rows: stub.internal, Total: int64(len(stub.internal))}, stub.err
}

func serveRestrictions(t *testing.T, stub *stubRestrictions, query string) (*httptest.ResponseRecorder, map[string]any) {
	t.Helper()
	response := httptest.NewRecorder()
	customshttp.NewQueryRestrictionsEndpoint(grantedCatalogueIntake{tenant: "TENANT-1", limit: 25}, stub).
		ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/customs-restrictions"+query, nil))
	body := map[string]any{}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode %s: %v", response.Body.Bytes(), err)
	}
	return response, body
}

func rowsIn(t *testing.T, body map[string]any, outcome string, count int) []map[string]any {
	t.Helper()
	listed, _ := body["restrictions"].([]any)
	if body["outcome"] != outcome || len(listed) != count {
		t.Fatalf("响应走样：%v", body)
	}
	rows := make([]map[string]any, 0, count)
	for _, row := range listed {
		rows = append(rows, row.(map[string]any))
	}
	return rows
}

// Covers: 监管限制逐格转写：依据的那份决定、范围、拦哪几步、从何时起；还扣着的两格解除都缺席，解除过的写明凭哪份结果、何时。
func TestRegulatoryRestrictionsAreListedWithTheirReleaseWhenReleased(t *testing.T) {
	held := func(id string) domain.RegulatoryRestriction {
		restriction, err := domain.EstablishRestriction(domain.RegulatoryRestrictionSpec{
			ID:          endpointValue(t, domain.NewRestrictionID, id),
			Decision:    endpointValue(t, domain.NewRegulatoryDecisionID, "SYN-RESULT-HOLD"),
			Scope:       endpointValue(t, domain.NewDecisionScopeReference, "SYN-UNIT-01"),
			Constrains:  []domain.GuardedAction{domain.OutboundRelease, domain.CrossCustomsMovement},
			EffectiveAt: catalogueBaseAt,
		})
		if err != nil {
			t.Fatalf("构造监管限制：%v", err)
		}
		return restriction
	}
	released, err := held("SYN-HOLD-02").ReleaseByRegulatoryOutcome(
		endpointValue(t, domain.NewRegulatoryReleaseReference, "SYN-RESULT-FREE"), catalogueBaseAt.Add(time.Hour))
	if err != nil {
		t.Fatalf("解除：%v", err)
	}
	_, body := serveRestrictions(t, &stubRestrictions{regulatory: []domain.RegulatoryRestriction{held("SYN-HOLD-01"), released}}, "?registry=regulatory")
	rows := rowsIn(t, body, "REGULATORY_RESTRICTIONS_LISTED", 2)
	if rows[0]["restriction"] != "SYN-HOLD-01" || rows[0]["decision"] != "SYN-RESULT-HOLD" || rows[0]["scope"] != "SYN-UNIT-01" ||
		len(rows[0]["constrains"].([]any)) != 2 || rows[0]["effectiveAt"] == "" {
		t.Fatalf("还扣着的一行走样：%v", rows[0])
	}
	if _, present := rows[0]["releasedAt"]; present {
		t.Fatalf("还扣着的不该带解除：%v", rows[0])
	}
	if rows[1]["releasedBy"] != "SYN-RESULT-FREE" || rows[1]["releasedAt"] == nil {
		t.Fatalf("解除过的一行走样：%v", rows[1])
	}
}

// Covers: 内部合规限制逐项转写——覆盖项各带开始时的适用性，决定各带管哪几项；一份限制没有总状态。
func TestInternalRestrictionsListEveryCoveredItemAndDecision(t *testing.T) {
	restriction, err := domain.EstablishInternalRestriction(domain.InternalRestrictionSpec{
		ID:        endpointValue(t, domain.NewInternalRestrictionID, "SYN-OWN-01"),
		Source:    endpointValue(t, domain.NewRestrictionSource, "SYN-TRADE-COMPLIANCE"),
		Basis:     endpointValue(t, domain.NewRestrictionBasis, "SYN-RULE-DUAL-USE@v3"),
		Mode:      domain.ManualDecision,
		DecidedBy: endpointValue(t, domain.NewRestrictionDecider, "SYN-REVIEWER"),
		Condition: endpointValue(t, domain.NewRestrictionReleaseCondition, "SYN-LICENCE"),
		StartedAt: catalogueBaseAt,
		Coverage: []domain.CoverageSpec{
			{Scope: endpointValue(t, domain.NewDecisionScopeReference, "SYN-PCL-01"), Action: domain.OutboundRelease, Standing: domain.CoverageInForce},
			{Scope: endpointValue(t, domain.NewDecisionScopeReference, "SYN-PCL-01"), Action: domain.FinalDelivery, Standing: domain.CoverageUnconfirmed},
		},
	})
	if err != nil {
		t.Fatalf("构造内部合规限制：%v", err)
	}
	_, body := serveRestrictions(t, &stubRestrictions{internal: []domain.InternalRestriction{restriction}}, "?registry=internal")
	row := rowsIn(t, body, "INTERNAL_RESTRICTIONS_LISTED", 1)[0]
	coverage := row["coverage"].([]any)
	standings := map[any]any{}
	for _, item := range coverage {
		covered := item.(map[string]any)
		standings[covered["action"]] = covered["standing"]
	}
	if row["source"] != "SYN-TRADE-COMPLIANCE" || row["condition"] != "SYN-LICENCE" || row["mode"] != "MANUAL" || len(coverage) != 2 ||
		standings["OUTBOUND_RELEASE"] != "IN_FORCE" || standings["FINAL_DELIVERY"] != "UNCONFIRMED" || len(row["decisions"].([]any)) != 0 {
		t.Fatalf("内部合规限制走样：%v", row)
	}
}

// Covers: registry 缺席或集外答坏请求；读不回是答案未形成，不是没有扣货。
func TestRestrictionQueryRejectsUnknownRegistriesAndFailedReads(t *testing.T) {
	for _, query := range []string{"", "?registry=anything"} {
		if response, _ := serveRestrictions(t, &stubRestrictions{}, query); response.Code != http.StatusBadRequest {
			t.Fatalf("registry %q status = %d", query, response.Code)
		}
	}
	for _, registry := range []string{"regulatory", "internal"} {
		if response, _ := serveRestrictions(t, &stubRestrictions{err: errors.New("down")}, "?registry="+registry); response.Code != http.StatusInternalServerError {
			t.Fatalf("%s 读不回 status = %d", registry, response.Code)
		}
	}
}
