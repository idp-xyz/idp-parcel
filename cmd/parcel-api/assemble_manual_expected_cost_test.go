package main

import (
	"context"
	"net/http"
	"reflect"
	"testing"
)

// 本文件证人工登记的预期成本里服务费那两种的生产装配：落在一个报关批次上的照那一批的成员抄下，一批只有一笔报关费；不落在包裹上的
// 整月费用照样撑得起账单行。夹具与授予同 assemble_supplier_cost_adjustment_test.go。证据只记 `S`。

func serviceCostBody(adjustment, kind, scope, amount string) string {
	return `{"adjustment":"` + adjustment + `","supplier":"SYN-PARTY-CARRIER-TRUNK-01",` + scope +
		`"incurredAt":"2026-11-20T08:00:00Z","feeItem":"SYN-FEE-ITEM-RESIDENTIAL-01","kind":"` + kind +
		`","basis":"SYN 40 pallets x 12.50","currency":"CNY","amountMinor":"` + amount + `","original":"SYN-SUPPLIER-STATEMENT-1"}`
}

// Covers: dox/contexts/settlement-accounting.md「供应商成本」——报关费指一个报关批次，落在那一批的每一件上；同一批再登一笔报关费
// 不受理，先撤下那一笔才行；同一批的查验、仓储按服务费登，不受这一条管；指了批次又列包裹、没有的批次、服务费没写发生时刻，都不受理。
func TestAManualCustomsFeeLandsOnItsDeclarationOnce(t *testing.T) {
	fixture := newCostAdjustmentFixture(t)
	for _, statement := range []string{
		`INSERT INTO customs_compliance.customs_case
			(tenant_id, jurisdiction_ref, direction, procedure_ref, obligation_ref, case_id, parcels, roles, established_at)
		 VALUES ($1, 'CN', 'EXPORT', 'SYN-PROCEDURE', 'SYN-OBLIGATION', 'SYN-CASE-MC',
		         '[{"parcel":"SYN-PARCEL-MC-1","customer":"SYN-CUSTOMER","sourceRef":"SYN-SOURCE"}]', '[]', now())`,
		`INSERT INTO customs_compliance.declaration_unit (tenant_id, unit_id, case_id, procedure_ref, members, formed_at)
		 VALUES ($1, 'SYN-DU-MC', 'SYN-CASE-MC', 'SYN-PROCEDURE', '["SYN-PARCEL-MC-1","SYN-PARCEL-MC-2"]', now())`,
	} {
		if err := fixture.db.Transactor().WithinTransaction(t.Context(), func(txCtx context.Context) error {
			executor, err := fixture.db.RequireExecutor(txCtx)
			if err != nil {
				return err
			}
			_, err = executor.Exec(txCtx, statement, decisionsTenant)
			return err
		}); err != nil {
			t.Fatalf("播申报单元：%v", err)
		}
	}
	register := func(body string) (int, map[string]any) {
		t.Helper()
		return fixture.post(t, costAdjustmentRegistrationFace, adjustmentClerk, body)
	}
	const onDeclaration = `"declaration":"SYN-DU-MC",`
	status, answer := register(serviceCostBody("SYN-CF-1", "CUSTOMS_FEE", onDeclaration, "12000"))
	registered, _ := answer["adjustment"].(map[string]any)
	if status != http.StatusCreated || !reflect.DeepEqual(registered["parcels"], []any{"SYN-PARCEL-MC-1", "SYN-PARCEL-MC-2"}) ||
		registered["declaration"] != "SYN-DU-MC" || registered["incurredAt"] != "2026-11-20T08:00:00Z" {
		t.Fatalf("登报关费 = %d %v", status, answer)
	}
	if status, answer := register(serviceCostBody("SYN-CF-1", "CUSTOMS_FEE", onDeclaration, "12000")); status != http.StatusOK || answer["outcome"] != "ALREADY_REGISTERED" {
		t.Fatalf("同内容再投 = %d %v", status, answer)
	}
	if status, answer := register(serviceCostBody("SYN-INSPECTION-1", "SERVICE_FEE", onDeclaration, "3000")); status != http.StatusCreated {
		t.Fatalf("同一批的查验费 = %d %v", status, answer)
	}
	for name, body := range map[string]string{
		"同一批再登一笔报关费": serviceCostBody("SYN-CF-2", "CUSTOMS_FEE", onDeclaration, "9000"),
		"指了批次又列包裹":   serviceCostBody("SYN-CF-3", "SERVICE_FEE", onDeclaration+`"parcels":["SYN-PARCEL-MC-1"],`, "9000"),
		"没有的批次":      serviceCostBody("SYN-CF-4", "CUSTOMS_FEE", `"declaration":"SYN-DU-MISSING",`, "9000"),
		"报关费不指批次":    serviceCostBody("SYN-CF-5", "CUSTOMS_FEE", `"parcels":["SYN-PARCEL-MC-1"],`, "9000"),
		"承运商调整指着批次":  serviceCostBody("SYN-CF-6", "SURCHARGE", onDeclaration, "9000"),
	} {
		if status, answer := register(body); status != http.StatusOK || answer["outcome"] != "INPUT_NOT_ACCEPTED" || answer["refusal"] == "" {
			t.Fatalf("%s = %d %v，want INPUT_NOT_ACCEPTED", name, status, answer)
		}
	}
	if status, answer := fixture.post(t, costAdjustmentWithdrawalFace, adjustmentClerk, `{"adjustment":"SYN-CF-1","reason":"SYN-WRONG-AMOUNT"}`); status != http.StatusCreated {
		t.Fatalf("撤下 = %d %v", status, answer)
	}
	if status, answer := register(serviceCostBody("SYN-CF-2", "CUSTOMS_FEE", onDeclaration, "9000")); status != http.StatusCreated {
		t.Fatalf("撤下之后另登 = %d %v", status, answer)
	}
}

// Covers: dox/contexts/settlement-accounting.md「供应商成本」——整月仓租不落在包裹上，供应商账单那一行照样点名它、审得出应付。
func TestAMonthlyServiceFeeWithoutParcelsStillBacksABillLine(t *testing.T) {
	fixture := newCostAdjustmentFixture(t)
	if status, answer := fixture.post(t, costAdjustmentRegistrationFace, adjustmentClerk,
		serviceCostBody("SYN-RENT-11", "SERVICE_FEE", "", "550")); status != http.StatusCreated {
		t.Fatalf("登整月仓租 = %d %v", status, answer)
	}
	bill := surchargeBill("SYN-BILL-RENT", `{"line":"L1","classification":"MATCHED","expectedVersion":"ADJ/SYN-RENT-11"}`)
	if status, answer := fixture.post(t, supplierBillReceptionFace, billClerk, bill); status != http.StatusCreated {
		t.Fatalf("接收 = %d %v", status, answer)
	}
	status, answer := fixture.post(t, supplierBillAuditFace, billAuditor, `{"claim":"SYN-BILL-RENT","version":"v1","line":"L1","payable":"SYN-PAYABLE-RENT"}`)
	if status != http.StatusCreated || answer["outcome"] != "PAYABLE_FORMED" || answer["amount"] != "550" {
		t.Fatalf("审核 = %d %v", status, answer)
	}
}
