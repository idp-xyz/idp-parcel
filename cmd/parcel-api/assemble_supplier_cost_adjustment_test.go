package main

import (
	"context"
	"net/http"
	"strings"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	aipg "go.idp.xyz/idp-parcel/internal/accessidentity/adapters/postgres"
	sapostgres "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// 本文件对真实 PostgreSQL 证承运商调整成本的生产装配：登记口与撤下口按特性登记处挂上，登下的那一笔进的是账单接收编排取
// 预期成本的同一问，审核照原样只放行已匹配金额。夹具是供应商账单那一份，另授一位只持调整成本登记的人。证据只记 `S`。

const (
	adjustmentClerk = "SYN-ADJ-CLERK-01"

	costAdjustmentRegistrationFace = "/settlement-supplier-cost-adjustment-registrations"
	costAdjustmentWithdrawalFace   = "/settlement-supplier-cost-adjustment-withdrawals"
)

func newCostAdjustmentFixture(t *testing.T) *settlementDecisionsFixture {
	t.Helper()
	fixture := newSupplierBillFixture(t)
	seedSupplierBillRegisters(t, fixture, billAuditor)
	operators, err := aipg.NewOperatorRegistry(fixture.db)
	if err != nil {
		t.Fatal(err)
	}
	interval, err := accessidentity.NewEffectiveInterval(time.Now().Add(-time.Hour), time.Time{})
	if err != nil {
		t.Fatal(err)
	}
	registerOperatorIn(t, fixture.db, operators, decisionsTenant, adjustmentClerk, interval, accessidentity.DecisionSupplierCostAdjustmentRegistration)
	catalogueAdjustmentFeeItem(t, fixture)
	for _, pattern := range []string{costAdjustmentRegistrationFace, costAdjustmentWithdrawalFace} {
		if fixture.endpoints[pattern] == nil {
			t.Fatalf("%s 没按登记处挂上", pattern)
		}
	}
	return fixture
}

// catalogueAdjustmentFeeItem 把调整成本记的那个费用项目登进目录：人工登记的成本只收目录里有的编码。名称是合成的。
func catalogueAdjustmentFeeItem(t *testing.T, fixture *settlementDecisionsFixture) {
	t.Helper()
	items, err := sapostgres.NewFeeItems(fixture.db)
	if err != nil {
		t.Fatal(err)
	}
	tenant, err := sadomain.NewTenantID(decisionsTenant)
	if err != nil {
		t.Fatal(err)
	}
	code, err := sadomain.NewFeeItemReference("SYN-FEE-ITEM-RESIDENTIAL-01")
	if err != nil {
		t.Fatal(err)
	}
	name, err := sadomain.NewFeeItemName("住宅派送附加费")
	if err != nil {
		t.Fatal(err)
	}
	registration, err := sadomain.NewFeeItemRegistration(code, name)
	if err != nil {
		t.Fatal(err)
	}
	if err := fixture.db.Transactor().WithinTransaction(t.Context(), func(ctx context.Context) error {
		_, err := items.SaveFeeItem(ctx, tenant, registration, time.Now().UTC())
		return err
	}); err != nil {
		t.Fatal(err)
	}
}

func costAdjustmentBody(adjustment, supplier, amount string) string {
	return `{"adjustment":"` + adjustment + `","supplier":"` + supplier + `","parcels":["SYN-PARCEL-ADJ-1"],"feeItem":"SYN-FEE-ITEM-RESIDENTIAL-01",` +
		`"kind":"SURCHARGE","basis":"residential delivery surcharge","currency":"CNY","amountMinor":"` + amount + `","original":"SYN-CARRIER-NOTICE-1"}`
}

// surchargeBill 是只带一行附加费的账单：directive 是那一行的匹配裁决，由各用例给。
func surchargeBill(claim, directive string) string {
	return `{"claim":"` + claim + `","version":"v1","supplier":"SYN-PARTY-CARRIER-TRUNK-01","legalEntity":"SYN-LE-01",` +
		`"period":"SYN-PERIOD-2026-11","currency":"CNY","lines":[{"line":"L1","feeItem":"SYN-FEE-ITEM-RESIDENTIAL-01","claimed":"550"}],` +
		`"receivedAt":"2026-11-28T02:00:00Z","directives":[` + directive + `]}`
}

// Covers: dox/contexts/settlement-accounting.md「供应商成本」——承运商事后加的一行附加费没有预期成本撑着时审核通过不了；
// 持调整成本登记授予的人凭原件登一笔，账单行点名它就按已匹配接收，审核形成的应付依着这一版；第二张账单再点名它，审核答
// 预期成本已用尽；应付形成之后这笔调整成本撤不下。能收账单、能审核的人登不了它；同一标识同内容再投读回原样，改了金额答冲突。
func TestACarrierSurchargeBecomesPayableThroughARegisteredCostAdjustment(t *testing.T) {
	fixture := newCostAdjustmentFixture(t)

	unmatched := surchargeBill("SYN-BILL-ADJ-0", `{"line":"L1","classification":"NO_MATCHING_OCCURRENCE","basis":"SYN-BASIS-NO-COST"}`)
	if status, answer := fixture.post(t, supplierBillReceptionFace, billClerk, unmatched); status != http.StatusCreated {
		t.Fatalf("接收没有成本撑着的那一行 = %d %v", status, answer)
	}
	if status, answer := fixture.post(t, supplierBillAuditFace, billAuditor,
		`{"claim":"SYN-BILL-ADJ-0","version":"v1","line":"L1","payable":"SYN-PAYABLE-ADJ-0"}`); status != http.StatusOK || answer["outcome"] != "LINE_NOT_AUDITABLE" {
		t.Fatalf("没有成本撑着的那一行审核 = %d %v，want LINE_NOT_AUDITABLE", status, answer)
	}

	body := costAdjustmentBody("SYN-ADJ-1", "SYN-PARTY-CARRIER-TRUNK-01", "550")
	for _, subject := range []string{billClerk, billAuditor} {
		if status, answer := fixture.post(t, costAdjustmentRegistrationFace, subject, body); status != http.StatusForbidden {
			t.Fatalf("%s 登调整成本 = %d %v，want 403", subject, status, answer)
		}
	}
	status, answer := fixture.post(t, costAdjustmentRegistrationFace, adjustmentClerk, body)
	registered, _ := answer["adjustment"].(map[string]any)
	if status != http.StatusCreated || answer["outcome"] != "ADJUSTMENT_REGISTERED" || registered["version"] != "ADJ/SYN-ADJ-1" ||
		registered["enteredBy"] != operatorEvidenceOf(adjustmentClerk) {
		t.Fatalf("登记 = %d %v", status, answer)
	}
	if status, answer := fixture.post(t, costAdjustmentRegistrationFace, adjustmentClerk, body); status != http.StatusOK || answer["outcome"] != "ALREADY_REGISTERED" {
		t.Fatalf("同内容再投 = %d %v", status, answer)
	}
	if status, answer := fixture.post(t, costAdjustmentRegistrationFace, adjustmentClerk,
		costAdjustmentBody("SYN-ADJ-1", "SYN-PARTY-CARRIER-TRUNK-01", "900")); status != http.StatusOK || answer["outcome"] != "CONTENT_CONFLICT" {
		t.Fatalf("改了金额再投 = %d %v", status, answer)
	}
	if status, answer := fixture.post(t, costAdjustmentRegistrationFace, adjustmentClerk,
		strings.Replace(body, `"amountMinor":"550"`, `"amountMinor":"0"`, 1)); status != http.StatusOK || answer["outcome"] != "INPUT_NOT_ACCEPTED" {
		t.Fatalf("金额为零 = %d %v", status, answer)
	}

	matched := surchargeBill("SYN-BILL-ADJ-1", `{"line":"L1","classification":"MATCHED","expectedVersion":"ADJ/SYN-ADJ-1"}`)
	if status, answer := fixture.post(t, supplierBillReceptionFace, billClerk, matched); status != http.StatusCreated || answer["outcome"] != "BILL_RECEIVED" {
		t.Fatalf("点名调整成本接收 = %d %v", status, answer)
	}
	status, answer = fixture.post(t, supplierBillAuditFace, billAuditor,
		`{"claim":"SYN-BILL-ADJ-1","version":"v1","line":"L1","payable":"SYN-PAYABLE-ADJ-1"}`)
	if status != http.StatusCreated || answer["outcome"] != "PAYABLE_FORMED" || answer["amount"] != "550" || answer["currency"] != "CNY" {
		t.Fatalf("审核 = %d %v", status, answer)
	}
	if expected := fixture.text(t, `SELECT expected_version FROM settlement_accounting.audited_payable
		 WHERE tenant_id = $1 AND payable_id = 'SYN-PAYABLE-ADJ-1'`, decisionsTenant); expected != "ADJ/SYN-ADJ-1" {
		t.Fatalf("应付依着的预期成本 = %q", expected)
	}

	// 承运商把同一笔附加费又开在下一张账单上：那一行照样能按已匹配接收，但这笔调整成本已经通过满额，审核不再放行。
	again := surchargeBill("SYN-BILL-ADJ-2", `{"line":"L1","classification":"MATCHED","expectedVersion":"ADJ/SYN-ADJ-1"}`)
	if status, answer := fixture.post(t, supplierBillReceptionFace, billClerk, again); status != http.StatusCreated {
		t.Fatalf("同一笔调整成本被第二张账单点名，接收 = %d %v", status, answer)
	}
	status, answer = fixture.post(t, supplierBillAuditFace, billAuditor,
		`{"claim":"SYN-BILL-ADJ-2","version":"v1","line":"L1","payable":"SYN-PAYABLE-ADJ-2"}`)
	if status != http.StatusOK || answer["outcome"] != "EXPECTED_COST_EXCEEDED" || answer["expectedAmount"] != "550" || answer["expectedPassedAmount"] != "550" {
		t.Fatalf("第二张账单凭同一笔调整成本审核 = %d %v，want EXPECTED_COST_EXCEEDED", status, answer)
	}
	if payables := fixture.text(t, `SELECT count(*)::text FROM settlement_accounting.audited_payable
		 WHERE tenant_id = $1 AND expected_version = 'ADJ/SYN-ADJ-1'`, decisionsTenant); payables != "1" {
		t.Fatalf("依着这笔调整成本的应付 = %s 笔，want 1", payables)
	}

	status, answer = fixture.post(t, costAdjustmentWithdrawalFace, adjustmentClerk, `{"adjustment":"SYN-ADJ-1","reason":"SYN-WRONG-AMOUNT"}`)
	if status != http.StatusOK || answer["outcome"] != "PAYABLE_ALREADY_FORMED" {
		t.Fatalf("应付形成之后撤下 = %d %v", status, answer)
	}
	if withdrawn := fixture.text(t, `SELECT withdrawn_at::text FROM settlement_accounting.supplier_cost_adjustment
		 WHERE tenant_id = $1 AND version = 'ADJ/SYN-ADJ-1'`, decisionsTenant); withdrawn != "" {
		t.Fatalf("应付依着的调整成本被撤下了：%s", withdrawn)
	}
}

// Covers: 账单行凭一笔调整成本接收之后、审核之前那笔调整成本被撤下：通过不了、不形成应付，那一行仍可拒绝。
func TestALineMatchedToAnAdjustmentWithdrawnBeforeAuditCannotPass(t *testing.T) {
	fixture := newCostAdjustmentFixture(t)
	if status, answer := fixture.post(t, costAdjustmentRegistrationFace, adjustmentClerk,
		costAdjustmentBody("SYN-ADJ-1", "SYN-PARTY-CARRIER-TRUNK-01", "550")); status != http.StatusCreated {
		t.Fatalf("登记 = %d %v", status, answer)
	}
	bill := surchargeBill("SYN-BILL-ADJ-1", `{"line":"L1","classification":"MATCHED","expectedVersion":"ADJ/SYN-ADJ-1"}`)
	if status, answer := fixture.post(t, supplierBillReceptionFace, billClerk, bill); status != http.StatusCreated {
		t.Fatalf("接收 = %d %v", status, answer)
	}
	if status, answer := fixture.post(t, costAdjustmentWithdrawalFace, adjustmentClerk,
		`{"adjustment":"SYN-ADJ-1","reason":"SYN-WRONG-PARCEL"}`); status != http.StatusCreated || answer["outcome"] != "ADJUSTMENT_WITHDRAWN" {
		t.Fatalf("接收之后撤下 = %d %v", status, answer)
	}
	if status, answer := fixture.post(t, supplierBillAuditFace, billAuditor,
		`{"claim":"SYN-BILL-ADJ-1","version":"v1","line":"L1","payable":"SYN-PAYABLE-ADJ-1"}`); status != http.StatusOK || answer["outcome"] != "LINE_NOT_AUDITABLE" {
		t.Fatalf("撤下之后审核通过 = %d %v，want LINE_NOT_AUDITABLE", status, answer)
	}
	if payables := fixture.text(t, `SELECT count(*)::text FROM settlement_accounting.audited_payable
		 WHERE tenant_id = $1 AND expected_version = 'ADJ/SYN-ADJ-1'`, decisionsTenant); payables != "0" {
		t.Fatalf("依着已撤下调整成本的应付 = %s 笔", payables)
	}
	if status, answer := fixture.post(t, supplierBillAuditFace, billAuditor,
		`{"claim":"SYN-BILL-ADJ-1","version":"v1","line":"L1","decision":"SYN-DECISION-ADJ-1","verdict":"REJECTED","rangeFrom":"0","rangeTo":"550","basis":"SYN-ADJUSTMENT-WITHDRAWN"}`); status != http.StatusCreated || answer["outcome"] != "REJECTION_RECORDED" {
		t.Fatalf("拒绝那一行 = %d %v", status, answer)
	}
}

// Covers: 撤下的调整成本账单行再点名它答「不是当前版本」、不落账单；登给另一家供应商的调整成本，账单行点名它答供应商不符；
// 册上没有的调整成本标识照「没有这一版」答，不落账单。
func TestAWithdrawnOrForeignCostAdjustmentDoesNotMatchABillLine(t *testing.T) {
	fixture := newCostAdjustmentFixture(t)
	for _, body := range []string{
		costAdjustmentBody("SYN-ADJ-GONE", "SYN-PARTY-CARRIER-TRUNK-01", "550"),
		costAdjustmentBody("SYN-ADJ-FOREIGN", "SYN-PARTY-CARRIER-OTHER-01", "550"),
	} {
		if status, answer := fixture.post(t, costAdjustmentRegistrationFace, adjustmentClerk, body); status != http.StatusCreated {
			t.Fatalf("登记 = %d %v", status, answer)
		}
	}
	if status, answer := fixture.post(t, costAdjustmentWithdrawalFace, billClerk, `{"adjustment":"SYN-ADJ-GONE","reason":"SYN-WRONG-PARCEL"}`); status != http.StatusForbidden {
		t.Fatalf("持接收授予的人撤下 = %d %v，want 403", status, answer)
	}
	status, answer := fixture.post(t, costAdjustmentWithdrawalFace, adjustmentClerk, `{"adjustment":"SYN-ADJ-GONE","reason":"SYN-WRONG-PARCEL"}`)
	withdrawn, _ := answer["adjustment"].(map[string]any)
	if status != http.StatusCreated || answer["outcome"] != "ADJUSTMENT_WITHDRAWN" || withdrawn["withdrawalReason"] != "SYN-WRONG-PARCEL" ||
		withdrawn["withdrawnBy"] != operatorEvidenceOf(adjustmentClerk) {
		t.Fatalf("撤下 = %d %v", status, answer)
	}
	if status, answer := fixture.post(t, costAdjustmentWithdrawalFace, adjustmentClerk, `{"adjustment":"SYN-ADJ-GONE","reason":"SYN-AGAIN"}`); status != http.StatusOK ||
		answer["outcome"] != "ALREADY_WITHDRAWN" {
		t.Fatalf("再撤 = %d %v", status, answer)
	}
	if status, answer := fixture.post(t, costAdjustmentWithdrawalFace, adjustmentClerk, `{"adjustment":"SYN-ADJ-MISSING","reason":"SYN-WRONG-PARCEL"}`); status != http.StatusOK ||
		answer["outcome"] != "ADJUSTMENT_NOT_FOUND" {
		t.Fatalf("撤没有的那一笔 = %d %v", status, answer)
	}

	for claim, want := range map[string][2]string{
		"SYN-BILL-ADJ-GONE":    {"ADJ/SYN-ADJ-GONE", "EXPECTED_COST_NOT_CURRENT"},
		"SYN-BILL-ADJ-FOREIGN": {"ADJ/SYN-ADJ-FOREIGN", "EXPECTED_COST_SUPPLIER_MISMATCH"},
	} {
		bill := surchargeBill(claim, `{"line":"L1","classification":"MATCHED","expectedVersion":"`+want[0]+`"}`)
		if status, answer := fixture.post(t, supplierBillReceptionFace, billClerk, bill); status == http.StatusCreated || answer["outcome"] != want[1] {
			t.Fatalf("%s 点名 %s = %d %v，want %s", claim, want[0], status, answer, want[1])
		}
	}
	missing := surchargeBill("SYN-BILL-ADJ-MISSING", `{"line":"L1","classification":"MATCHED","expectedVersion":"ADJ/SYN-ADJ-MISSING"}`)
	if status, answer := fixture.post(t, supplierBillReceptionFace, billClerk, missing); status == http.StatusCreated || answer["outcome"] == "BILL_RECEIVED" {
		t.Fatalf("点名册上没有的调整成本 = %d %v", status, answer)
	}
	if received := fixture.text(t, `SELECT count(*)::text FROM settlement_accounting.supplier_bill_reception
		 WHERE tenant_id = $1 AND claim_id LIKE 'SYN-BILL-ADJ-%'`, decisionsTenant); received != "0" {
		t.Fatalf("没匹配上的账单落了 %s 份", received)
	}
}
