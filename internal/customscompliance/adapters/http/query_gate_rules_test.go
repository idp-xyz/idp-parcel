package customshttp_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	customshttp "go.idp.xyz/idp-parcel/internal/customscompliance/adapters/http"
	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/customscompliance/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// stubGateRules 是三本规则册读口的替身：交回预置的行或故障。
type stubGateRules struct {
	duty   []ports.DutyPaymentGateRuleEntry
	weight []ports.WeightDiscrepancyGateRuleEntry
	payer  []ports.PayerRequirementEntry
	err    error
}

func (stub *stubGateRules) ListDutyPaymentGateRules(
	context.Context, domain.TenantID, int, cataloguepage.Query,
) (cataloguepage.Result[ports.DutyPaymentGateRuleEntry], error) {
	return cataloguepage.Result[ports.DutyPaymentGateRuleEntry]{Rows: stub.duty, Total: int64(len(stub.duty))}, stub.err
}

func (stub *stubGateRules) ListWeightDiscrepancyGateRules(
	context.Context, domain.TenantID, int, cataloguepage.Query,
) (cataloguepage.Result[ports.WeightDiscrepancyGateRuleEntry], error) {
	return cataloguepage.Result[ports.WeightDiscrepancyGateRuleEntry]{Rows: stub.weight, Total: int64(len(stub.weight))}, stub.err
}

func (stub *stubGateRules) ListPayerRequirements(
	context.Context, domain.TenantID, int, cataloguepage.Query,
) (cataloguepage.Result[ports.PayerRequirementEntry], error) {
	return cataloguepage.Result[ports.PayerRequirementEntry]{Rows: stub.payer, Total: int64(len(stub.payer))}, stub.err
}

func serveGateRules(t *testing.T, stub *stubGateRules, query string) *httptest.ResponseRecorder {
	t.Helper()
	response := httptest.NewRecorder()
	customshttp.NewQueryGateRulesEndpoint(grantedCatalogueIntake{tenant: "TENANT-1", limit: 25}, stub).
		ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/customs-gate-rules"+query, nil))
	return response
}

func synRuleKey(t *testing.T, scope string) (domain.DecisionScopeReference, domain.CustomsProcedureReference) {
	t.Helper()
	return endpointValue(t, domain.NewDecisionScopeReference, scope),
		endpointValue(t, domain.NewCustomsProcedureReference, "SYN-PROC-IMPORT")
}

// Covers: 税费付款规则两形逐格转写——接受集合三轴各成数组；「不构成前置条件」三个集合以空数组在场，不缺席；登记人只在记了
// 的行上在场。
func TestDutyPaymentGateRuleListTranscribesBothShapes(t *testing.T) {
	accept, err := domain.AcceptDutyPaymentWhen(
		[]domain.DutyCoverage{domain.CoverageFull},
		[]domain.DutyDelta{domain.DeltaNone, domain.DeltaExcess},
		[]domain.DutyFactValidity{domain.FundsFactValid})
	if err != nil {
		t.Fatal(err)
	}
	wide, boundary := synRuleKey(t, "*")
	unit, _ := synRuleKey(t, "SYN-UNIT-01")
	stub := &stubGateRules{duty: []ports.DutyPaymentGateRuleEntry{
		{Scope: wide, Action: domain.OutboundRelease, Boundary: boundary, Rule: accept, RegisteredAt: catalogueBaseAt,
			RegisteredBy: "https://id.syn.example/dex#SYN-OPERATOR-01"},
		{Scope: unit, Action: domain.FinalDelivery, Boundary: boundary, Rule: domain.DutyPaymentNotAPrecondition(), RegisteredAt: catalogueBaseAt},
	}}
	response := serveGateRules(t, stub, "?registry=duty-payment")
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d body = %s", response.Code, response.Body.String())
	}
	var body struct {
		Outcome string                   `json:"outcome"`
		Rules   []map[string]interface{} `json:"rules"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode %s: %v", response.Body.Bytes(), err)
	}
	if body.Outcome != "DUTY_PAYMENT_GATE_RULES_LISTED" || len(body.Rules) != 2 {
		t.Fatalf("响应走样：%s", response.Body.String())
	}
	accepted, waived := body.Rules[0], body.Rules[1]
	if accepted["scope"] != "*" || accepted["action"] != "OUTBOUND_RELEASE" || accepted["boundary"] != "SYN-PROC-IMPORT" ||
		accepted["notAPrecondition"] != false || accepted["registeredBy"] != "https://id.syn.example/dex#SYN-OPERATOR-01" {
		t.Fatalf("接受集合那一形走样：%v", accepted)
	}
	if words, _ := json.Marshal(accepted["acceptDelta"]); string(words) != `["NO_DELTA","EXCESS"]` && string(words) != `["EXCESS","NO_DELTA"]` {
		t.Fatalf("差额集合走样：%s", words)
	}
	if waived["notAPrecondition"] != true {
		t.Fatalf("不构成前置条件那一形走样：%v", waived)
	}
	for _, axis := range []string{"acceptCoverage", "acceptDelta", "acceptValidity"} {
		if words, _ := json.Marshal(waived[axis]); string(words) != "[]" {
			t.Fatalf("不构成前置条件的 %s 该是空数组：%s", axis, words)
		}
	}
	if _, present := waived["registeredBy"]; present {
		t.Fatalf("没记登记人的行不该带这一格：%v", waived)
	}
}

// Covers: 毛重差异规则两形逐格转写——容差是领域规整过的写法（登 0.50 读回 0.5）、单位在场；「不比毛重」那一形容差与单位
// 都缺席。
func TestWeightDiscrepancyGateRuleListTranscribesBothShapes(t *testing.T) {
	tolerance, err := domain.AllowWeightDeltaUpTo("0.50", "KG")
	if err != nil {
		t.Fatal(err)
	}
	wide, boundary := synRuleKey(t, "*")
	stub := &stubGateRules{weight: []ports.WeightDiscrepancyGateRuleEntry{
		{Scope: wide, Action: domain.OutboundRelease, Boundary: boundary, Rule: tolerance, RegisteredAt: catalogueBaseAt},
		{Scope: wide, Action: domain.FinalDelivery, Boundary: boundary, Rule: domain.WeightDiscrepancyNotAPrecondition(), RegisteredAt: catalogueBaseAt},
	}}
	response := serveGateRules(t, stub, "?registry=weight-discrepancy")
	var body struct {
		Outcome string                   `json:"outcome"`
		Rules   []map[string]interface{} `json:"rules"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil || response.Code != http.StatusOK {
		t.Fatalf("status = %d body = %s err = %v", response.Code, response.Body.String(), err)
	}
	if body.Outcome != "WEIGHT_DISCREPANCY_GATE_RULES_LISTED" || len(body.Rules) != 2 {
		t.Fatalf("响应走样：%s", response.Body.String())
	}
	if body.Rules[0]["maxDelta"] != "0.5" || body.Rules[0]["unit"] != "KG" || body.Rules[0]["notAPrecondition"] != false {
		t.Fatalf("容差那一形走样：%v", body.Rules[0])
	}
	if _, present := body.Rules[1]["maxDelta"]; present || body.Rules[1]["notAPrecondition"] != true {
		t.Fatalf("不比毛重那一形不该带容差：%v", body.Rules[1])
	}
}

// Covers: 付款人要求逐程序转写——要与不要各写明布尔，没有第三种；没登的程序不在列表里，不列成「不要」。
func TestPayerRequirementListSaysWhetherEachProcedureAsksForThePayer(t *testing.T) {
	_, asks := synRuleKey(t, "*")
	stub := &stubGateRules{payer: []ports.PayerRequirementEntry{
		{Procedure: asks, Requirement: domain.PayerRequired, RegisteredAt: catalogueBaseAt},
		{Procedure: endpointValue(t, domain.NewCustomsProcedureReference, "SYN-PROC-TRANSIT"), Requirement: domain.PayerNotRequired, RegisteredAt: catalogueBaseAt},
	}}
	response := serveGateRules(t, stub, "?registry=payer-requirement")
	var body struct {
		Outcome string `json:"outcome"`
		Rules   []struct {
			Procedure     string `json:"procedure"`
			PayerRequired *bool  `json:"payerRequired"`
			RegisteredAt  string `json:"registeredAt"`
		} `json:"rules"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil || response.Code != http.StatusOK {
		t.Fatalf("status = %d body = %s err = %v", response.Code, response.Body.String(), err)
	}
	if body.Outcome != "PAYER_REQUIREMENTS_LISTED" || len(body.Rules) != 2 || body.Rules[0].Procedure != "SYN-PROC-IMPORT" ||
		body.Rules[0].PayerRequired == nil || !*body.Rules[0].PayerRequired || body.Rules[1].PayerRequired == nil || *body.Rules[1].PayerRequired ||
		body.Rules[0].RegisteredAt == "" {
		t.Fatalf("响应走样：%s", response.Body.String())
	}
}

// Covers: registry 缺席或集外答坏请求；读不回是答案未形成，不是空册。
func TestGateRuleQueryRejectsUnknownRegistriesAndFailedReads(t *testing.T) {
	for _, query := range []string{"", "?registry=gate-catalog"} {
		if response := serveGateRules(t, &stubGateRules{}, query); response.Code != http.StatusBadRequest {
			t.Fatalf("registry %q status = %d", query, response.Code)
		}
	}
	if response := serveGateRules(t, &stubGateRules{err: errors.New("down")}, "?registry=weight-discrepancy"); response.Code != http.StatusInternalServerError {
		t.Fatalf("读不回 status = %d", response.Code)
	}
}
