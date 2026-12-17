package postgres_test

import (
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	adapter "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// seedSupplierService 登一次运输收费发生项，载着 parcels。corrects 非空即它更正前一版；revision 是更正还是作废。
func seedSupplierService(t *testing.T, pool *pgxpool.Pool, tenant, occurrence, version, supplier, agreement string, at time.Time, corrects, revision string, parcels ...string) {
	t.Helper()
	var correctsArg, revisionArg, basisArg, revisedArg any
	if corrects != "" {
		correctsArg, revisionArg, basisArg, revisedArg = corrects, revision, "SYN-REVISED", at
	}
	mustExec(t, pool, t.Context(), `
		INSERT INTO transport_fulfillment.transport_charge_occurrence
			(tenant_id, occurrence_ref, validity_version, journey_ref, legal_entity_ref, provider_ref, agreement_ref,
			 reason, fact_basis, scope_ref, quantity, unit_ref, occurred_at, recorded_at, condition_basis, registered_by,
			 corrects_version, revision_kind, revision_basis, revised_at)
		VALUES ($1, $2, $3, 'journey', 'SYN-LE', $4, $5, 'ACTUAL_FULFILLMENT', 'fact', $2 || '-scope',
		        1, 'piece', $6, $6, 'AGREEMENT_DECLARED', 'registrar', $7, $8, $9, $10)`,
		tenant, occurrence, version, supplier, agreement, at, correctsArg, revisionArg, basisArg, revisedArg)
	for _, parcel := range parcels {
		mustExec(t, pool, t.Context(), `
			INSERT INTO transport_fulfillment.transport_charge_occurrence_member (tenant_id, occurrence_ref, validity_version, object_ref)
			VALUES ($1, $2, $3, $4)`, tenant, occurrence, version, parcel)
	}
}

func seedSupplierCost(t *testing.T, pool *pgxpool.Pool, tenant, cost, occurrence, version, agreement string, amount int64) {
	t.Helper()
	mustExec(t, pool, t.Context(), `
		INSERT INTO settlement_accounting.supplier_expected_cost
			(tenant_id, version, occurrence_id, occurrence_reason, occurrence_version, occurred_at, fee_item,
			 purchase_rule_version, agreement_ref, evaluation_ref, original_currency, original_minor,
			 settlement_currency, settlement_minor, recorded_at)
		VALUES ($1, $2, $3, 'ACTUAL_FULFILLMENT', $4, now(), 'freight', 'rule-v1', $5, 'eval-buy', 'CNY', $6, 'CNY', $6, now())`,
		tenant, cost, occurrence, version, agreement, amount)
}

// Covers: dox/contexts/visibility-exception.md 追偿「向谁追」——经手一件包裹的各家由收费发生项认出来，同一家前后用过两版协议就是两行；
// 更正过的只认最后一版，作废的不算；报关的代理与运输的承运商同在一张单上；另一件包裹、另一个租户的不混进来。
func TestTheSuppliersOfAParcelAreThoseChargedForServingIt(t *testing.T) {
	db, pool, _, _ := directOperatingStack(t)
	reader, err := adapter.NewParcelDirectFacts(db)
	if err != nil {
		t.Fatal(err)
	}
	const tenant = "SYN-RECOVERY-SUPPLIERS"
	day := func(number int) time.Time { return time.Date(2026, 11, number, 2, 0, 0, 0, time.UTC) }
	seedDeclaredUnit(t, pool, tenant)
	seedCustomsCost(t, pool, tenant, 2400)
	seedSupplierService(t, pool, tenant, "SYN-OCC-1", "V1", "SYN-HAIYU", "SYN-HAIYU-AGREEMENT/v1", day(1), "", "", declaredOne)
	seedSupplierService(t, pool, tenant, "SYN-OCC-2", "V1", "SYN-HAIYU", "SYN-HAIYU-AGREEMENT/v1", day(3), "", "", declaredOne, declaredTwo)
	seedSupplierService(t, pool, tenant, "SYN-OCC-2", "V2", "SYN-HAIYU", "SYN-HAIYU-AGREEMENT/v2", day(3), "V1", "SUPERSEDED", declaredOne, declaredTwo)
	seedSupplierService(t, pool, tenant, "SYN-OCC-3", "V1", "SYN-SHICHENG", "SYN-SHICHENG-AGREEMENT/v1", day(4), "", "", declaredOne)
	seedSupplierService(t, pool, tenant, "SYN-OCC-3", "V2", "SYN-SHICHENG", "SYN-SHICHENG-AGREEMENT/v1", day(4), "V1", "INVALIDATED", declaredOne)
	seedSupplierService(t, pool, tenant, "SYN-OCC-4", "V1", "SYN-QIONGHANG", "SYN-QIONGHANG-AGREEMENT/v1", day(5), "", "", declaredTwo)
	seedSupplierService(t, pool, "SYN-OTHER-TENANT", "SYN-OCC-5", "V1", "SYN-ELSEWHERE", "SYN-ELSEWHERE/v1", day(5), "", "", declaredOne)
	seedSupplierCost(t, pool, tenant, "SYN-COST-1", "SYN-OCC-1", "V1", "SYN-HAIYU-AGREEMENT/v1", 1500)
	seedSupplierCost(t, pool, tenant, "SYN-COST-2", "SYN-OCC-2", "V2", "SYN-HAIYU-AGREEMENT/v2", 3000)

	found, err := reader.SuppliersOfParcel(t.Context(), directTenantID(t, tenant), directRef(t, declaredOne))
	if err != nil {
		t.Fatal(err)
	}
	served := map[string]ports.ParcelSupplier{}
	for _, supplier := range found {
		served[supplier.Supplier+"|"+supplier.Agreement] = supplier
	}
	if len(found) != 3 {
		t.Fatalf("经手的 = %+v", found)
	}
	first := served["SYN-HAIYU|SYN-HAIYU-AGREEMENT/v1"]
	if len(first.Services) != 1 || first.Services[0].Scope != "SYN-OCC-1-scope" || !first.Services[0].At.Equal(day(1)) || first.LegalEntity != "SYN-LE" ||
		len(first.Costs) != 1 || first.Costs[0].AmountMinor != 1500 || first.Costs[0].Parcels != 1 || first.Costs[0].FeeItem != "freight" {
		t.Errorf("海屿前一版协议 = %+v", first)
	}
	if second := served["SYN-HAIYU|SYN-HAIYU-AGREEMENT/v2"]; len(second.Services) != 1 || len(second.Costs) != 1 ||
		second.Costs[0].AmountMinor != 3000 || second.Costs[0].Parcels != 2 {
		t.Errorf("海屿更正后的协议 = %+v", second)
	}
	if broker := served["SYN-PARTY-BROKER|SYN-BROKER/v1"]; len(broker.Services) != 1 || broker.Services[0].Reason != "CUSTOMS_CLEARANCE" ||
		len(broker.Costs) != 1 || broker.Costs[0].Parcels != 2 {
		t.Errorf("报关代理 = %+v", broker)
	}

	// 凭原件登的费用只说是哪一家的：记在它最近用的那一版名下，不重复记；登在没经手的一家名下的不凭空多出一家；撤下的不算。
	mustExec(t, pool, t.Context(), `INSERT INTO settlement_accounting.supplier_cost_adjustment
		(tenant_id, version, supplier_ref, parcel_ids, incurred_at, fee_item, kind, basis, currency, amount_minor, original, entered_by, registered_at)
		VALUES ($1, 'ADJ/SYN-KEPT', 'SYN-HAIYU', $2, $3, 'surcharge', 'SERVICE_FEE', '超长', 'CNY', 700, 'SYN-BILL', 'OPERATOR/SYN-CLERK', now())`,
		tenant, []string{declaredOne}, day(6))
	seedManualCost(t, pool, tenant, "ADJ/SYN-WAREHOUSE", "SERVICE_FEE", "", []string{declaredOne}, 900)
	count := func() (costs int, suppliers int) {
		t.Helper()
		again, err := reader.SuppliersOfParcel(t.Context(), directTenantID(t, tenant), directRef(t, declaredOne))
		if err != nil {
			t.Fatal(err)
		}
		for _, supplier := range again {
			for _, cost := range supplier.Costs {
				if cost.Source == "ADJ/SYN-KEPT" {
					costs++
					if supplier.Agreement != "SYN-HAIYU-AGREEMENT/v2" {
						t.Errorf("登的费用记在了 %s 名下", supplier.Agreement)
					}
				}
			}
		}
		return costs, len(again)
	}
	if costs, suppliers := count(); costs != 1 || suppliers != 3 {
		t.Fatalf("登的费用记了 %d 次，经手的 %d 家", costs, suppliers)
	}
	mustExec(t, pool, t.Context(), `UPDATE settlement_accounting.supplier_cost_adjustment
		SET withdrawn_at = now(), withdrawn_by = 'OPERATOR/SYN-CLERK', withdrawal_reason = 'SYN-WRONG' WHERE tenant_id = $1 AND version = 'ADJ/SYN-KEPT'`, tenant)
	if costs, _ := count(); costs != 0 {
		t.Fatal("撤下的费用还记着")
	}
	if none, err := reader.SuppliersOfParcel(t.Context(), directTenantID(t, tenant), directRef(t, "SYN-PARCEL-NOWHERE")); err != nil || len(none) != 0 {
		t.Fatalf("没人经手的包裹 = %+v %v", none, err)
	}
}
