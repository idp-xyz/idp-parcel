package postgres_test

import (
	"net/url"
	"reflect"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// Covers: 一笔客户费用走到哪、差什么（ports.CustomerChargeProgress）照确认编排与截单的判法现算：没登确认条件、等签收、没签收就结束而
// 没登计收比例、依据到了还没确认、已确认未出账、已出账、被替代，各是一格；作废的单不算出账，收回的依据不算到。分面数的是整册，
// 筛着哪一步都看得到别的步各有几笔；相对方在确认前读确认事实册。
func TestCustomerChargeProgressSaysWhatEachChargeIsWaitingFor(t *testing.T) {
	fixture := newCatalogueFixture(t)
	tenant := catalogueTenantID(t, catalogueTenant)
	charge := func(id, feeItem, stage string) {
		basis := ""
		if stage == "CONFIRMED" {
			basis = "SYN-CBASIS-01"
		}
		fixture.seedCustomerCharge(t, catalogueTenant, id, feeItem, stage, "SYN-CUR-01", 100, "SYN-CUR-01", 100, "", basis)
	}
	arrived := func(id, kind string, withdrawn bool) {
		var at any
		if withdrawn {
			at = catalogueBaseAt.Add(time.Hour)
		}
		fixture.seed(t, `INSERT INTO settlement_accounting.charge_confirmation_basis
			(tenant_id, charge_id, fee_item, basis_kind, basis_ref, recorded_at, withdrawn_at)
			VALUES ($1, $2, 'SYN-FEE-01', $3, 'SYN-BASIS-' || $2, $4, $5)`, catalogueTenant, id, kind, catalogueBaseAt, at)
	}
	fixture.seed(t, `INSERT INTO settlement_accounting.charge_confirmation_condition (tenant_id, fee_item, required_basis_kind, registered_at)
		VALUES ($1, 'SYN-FEE-01', 'EFFECTIVE_DELIVERY_FINALIZED', $2)`, catalogueTenant, catalogueBaseAt)
	fixture.seed(t, `INSERT INTO settlement_accounting.final_outcome_charge_rate (tenant_id, fee_item, outcome_kind, revision, rate_bps, basis, recorded_at)
		VALUES ($1, 'SYN-FEE-01', 'PARCEL_LOST', 1, 0, 'SYN-CONTRACT', $2)`, catalogueTenant, catalogueBaseAt)

	charge("SYN-CHG-1", "SYN-FEE-01", "ESTIMATED")
	charge("SYN-CHG-2", "SYN-FEE-01", "ESTIMATED")
	arrived("SYN-CHG-2", "EFFECTIVE_DELIVERY_FINALIZED", false)
	charge("SYN-CHG-3", "SYN-FEE-01", "ESTIMATED")
	arrived("SYN-CHG-3", "RETURN_COMPLETED", false)
	charge("SYN-CHG-4", "SYN-FEE-01", "PROVISIONAL")
	arrived("SYN-CHG-4", "PARCEL_LOST", false)
	charge("SYN-CHG-5", "SYN-FEE-02", "ESTIMATED")
	charge("SYN-CHG-6", "SYN-FEE-01", "CONFIRMED")
	charge("SYN-CHG-01", "SYN-FEE-01", "CONFIRMED")
	charge("SYN-CHG-7", "SYN-FEE-01", "ESTIMATED")
	arrived("SYN-CHG-7", "EFFECTIVE_DELIVERY_FINALIZED", true)
	charge("SYN-CHG-8", "SYN-FEE-01", "ESTIMATED")
	fixture.seed(t, `INSERT INTO settlement_accounting.customer_charge_supersession (tenant_id, charge_id, superseded_by_charge_id, recorded_at)
		VALUES ($1, 'SYN-CHG-8', 'SYN-CHG-1', $2)`, catalogueTenant, catalogueBaseAt)
	// 播种的单一律列着 SYN-CHG-01。先只有一张作废的：不算出账。
	fixture.seedStatement(t, catalogueTenant, "SYN-STMT-1", true)
	fixture.seedStatement(t, "SYN-TENANT-B", "SYN-STMT-9", false)

	list := func(query cataloguepage.Query) (cataloguepage.Result[ports.CustomerChargeCatalogueRow], error) {
		return fixture.charges.ListCustomerCharges(t.Context(), tenant, everyCustomer, 20, query)
	}
	progress := func() map[string]ports.CustomerChargeProgress {
		page, err := list(firstPage(t, ports.CustomerChargePages))
		if err != nil {
			t.Fatal(err)
		}
		found := map[string]ports.CustomerChargeProgress{}
		for _, row := range page.Rows {
			found[row.Charge] = row.Progress
		}
		return found
	}
	want := map[string]ports.CustomerChargeProgress{
		"SYN-CHG-1": ports.ChargeAwaitingBasis, "SYN-CHG-2": ports.ChargeReadyToConfirm, "SYN-CHG-3": ports.ChargeRateMissing,
		"SYN-CHG-4": ports.ChargeReadyToConfirm, "SYN-CHG-5": ports.ChargeConditionMissing, "SYN-CHG-6": ports.ChargeUnbilled,
		"SYN-CHG-01": ports.ChargeUnbilled, "SYN-CHG-7": ports.ChargeAwaitingBasis, "SYN-CHG-8": ports.ChargeProgressSuperseded,
	}
	if got := progress(); !reflect.DeepEqual(got, want) {
		t.Fatalf("走到哪：得 %v，应为 %v", got, want)
	}
	fixture.seedStatement(t, catalogueTenant, "SYN-STMT-2", false)
	want["SYN-CHG-01"] = ports.ChargeBilled
	if got := progress(); !reflect.DeepEqual(got, want) {
		t.Fatalf("出账之后：得 %v，应为 %v", got, want)
	}

	narrowed, err := list(pageQuery(t, ports.CustomerChargePages, url.Values{"progress": {"READY"}}))
	if err != nil {
		t.Fatal(err)
	}
	counts := map[string]int64{}
	for _, each := range narrowed.Facets["progress"] {
		counts[each.Value] = each.Count
	}
	if want := map[string]int64{"READY": 2, "RATE_MISSING": 1, "CONDITION_MISSING": 1, "AWAITING_BASIS": 2, "UNBILLED": 1, "BILLED": 1, "SUPERSEDED": 1}; !reflect.DeepEqual(counts, want) || narrowed.Total != 2 {
		t.Fatalf("各步各有几笔：得 %v / total %d，应为 %v / 2", counts, narrowed.Total, want)
	}

	fixture.seed(t, `INSERT INTO settlement_accounting.settlement_account
		(tenant_id, account_id, legal_entity_id, counterparty_id, direction, currency, settlement_policy_id, responsibility_basis, registered_at)
		VALUES ($1, 'SYN-ACCOUNT', 'SYN-LE-01', 'SYN-CUST-01', 'RECEIVABLE', 'SYN-CUR-01', 'SYN-POLICY', 'SYN-CONTRACT', $2)`, catalogueTenant, catalogueBaseAt)
	fixture.seed(t, `INSERT INTO settlement_accounting.charge_confirmation_fact
		(tenant_id, charge_id, responsible_entity, counterparty_ref, charge_direction, settlement_account_id, contract_basis, primary_charging_scope, source_fact_ref, registered_at)
		VALUES ($1, 'SYN-CHG-1', 'SYN-LE-01', 'SYN-CUST-01', 'RECEIVABLE', 'SYN-ACCOUNT', 'SYN-CONTRACT', 'SYN-SCOPE', 'SYN-FACT', $2)`, catalogueTenant, catalogueBaseAt)
	catalogueWalkCases(t, ports.CustomerChargePages, map[string]catalogueWalkCase{
		"几步一起":     {values: url.Values{"progress": {"RATE_MISSING", "CONDITION_MISSING"}}, want: [][]string{{"SYN-CHG-3", "SYN-CHG-5"}}, total: 2},
		"确认前的相对方":  {values: url.Values{"customer": {"SYN-CUST-01"}}, want: [][]string{{"SYN-CHG-1"}}, total: 1},
		"确认后的相对方":  {values: url.Values{"customer": {"COUNTERPARTY/SYN-01"}}, want: [][]string{{"SYN-CHG-01", "SYN-CHG-6"}}, total: 2},
		"费用项目":     {values: url.Values{"feeItem": {"SYN-FEE-02"}}, want: [][]string{{"SYN-CHG-5"}}, total: 1},
		"指名几笔":     {values: url.Values{"charge": {"SYN-CHG-2", "SYN-CHG-7"}}, want: [][]string{{"SYN-CHG-2", "SYN-CHG-7"}}, total: 2},
		"与进展为与":    {values: url.Values{"charge": {"SYN-CHG-2", "SYN-CHG-7"}, "progress": {"READY"}}, want: [][]string{{"SYN-CHG-2"}}, total: 1},
		"没见过的费用项目": {values: url.Values{"feeItem": {"SYN-FEE"}}, want: [][]string{{}}, total: 0},
	}, list, func(row ports.CustomerChargeCatalogueRow) string { return row.Charge })
}

// Covers: 预期成本册按供应商、发生原因、成员收窄；current 只列还作数的那一版——被后一版纠正的与失效纠错的那一版都不算；包裹与 q 取或。
func TestSupplierExpectedCostsNarrowBySupplierMemberAndStanding(t *testing.T) {
	fixture := newCatalogueFixture(t)
	tenant := catalogueTenantID(t, catalogueTenant)
	fixture.seed(t, `INSERT INTO transport_fulfillment.transport_charge_occurrence
		(tenant_id, occurrence_ref, validity_version, journey_ref, legal_entity_ref, provider_ref, agreement_ref,
		 reason, fact_basis, scope_ref, quantity, unit_ref, occurred_at, recorded_at, condition_basis, registered_by)
		VALUES ($1, 'SYN-OCC-1', 'V1', 'SYN-JOURNEY-01', 'SYN-LE-01', 'SYN-SUPPLIER-01', 'SYN-AGR-01', 'ACTUAL_FULFILLMENT',
		        'FULFILLMENT-SEGMENT/SYN-SEG-LH', 'SYN-SEG-LH', 1, 'piece', $2, $2, 'AGREEMENT_DECLARED', 'SYN-REGISTRAR')`, catalogueTenant, catalogueBaseAt)
	fixture.seed(t, `INSERT INTO transport_fulfillment.transport_charge_occurrence_member (tenant_id, occurrence_ref, validity_version, object_ref)
		VALUES ($1, 'SYN-OCC-1', 'V1', 'SYN-PARCEL-01')`, catalogueTenant)
	cost := func(version, occurrence, reason, supplier, prior string, withdrawn bool) {
		var priorRef, correction, party any
		if prior != "" {
			priorRef, correction = prior, "PRICING_CORRECTION"
		}
		if supplier != "" {
			party = supplier
		}
		fixture.seed(t, `INSERT INTO settlement_accounting.supplier_expected_cost
			(tenant_id, version, occurrence_id, occurrence_reason, occurrence_version, occurred_at, fee_item, purchase_rule_version, agreement_ref,
			 supplier_party_ref, evaluation_ref, original_currency, original_minor, settlement_currency, settlement_minor, prior_version, correction_reason, withdrawn, recorded_at)
			VALUES ($1, $2, $3, $4, 'V1', $5, 'SYN-FEE-01', 'SYN-RULE-01', 'SYN-AGR-01', $6, 'SYN-BUY-01', 'SYN-CUR-01', 1000, 'SYN-CUR-01', 1000, $7, $8, $9, $5)`,
			catalogueTenant, version, occurrence, reason, catalogueBaseAt, party, priorRef, correction, withdrawn)
	}
	cost("SYN-COST-1", "SYN-OCC-1", "ACTUAL_FULFILLMENT", "SYN-SUPPLIER-01", "", false)
	cost("SYN-COST-2", "SYN-OCC-1", "ACTUAL_FULFILLMENT", "SYN-SUPPLIER-01", "SYN-COST-1", false)
	cost("SYN-COST-3", "SYN-OCC-2", "CUSTOMS_CLEARANCE", "SYN-SUPPLIER-02", "", false)
	cost("SYN-COST-4", "SYN-OCC-3", "ACTUAL_FULFILLMENT", "", "", false)
	cost("SYN-COST-5", "SYN-OCC-3", "ACTUAL_FULFILLMENT", "", "SYN-COST-4", true)

	catalogueWalkCases(t, ports.SupplierExpectedCostPages, map[string]catalogueWalkCase{
		"供应商":      {values: url.Values{"supplier": {"SYN-SUPPLIER-01"}}, want: [][]string{{"SYN-COST-1", "SYN-COST-2"}}, total: 2},
		"发生原因":     {values: url.Values{"reason": {"CUSTOMS_CLEARANCE"}}, want: [][]string{{"SYN-COST-3"}}, total: 1},
		"成员":       {values: url.Values{"parcel": {"SYN-PARCEL-01"}}, want: [][]string{{"SYN-COST-1", "SYN-COST-2"}}, total: 2},
		"成员与 q 取或": {values: url.Values{"parcel": {"SYN-PARCEL-01"}, "q": {"SYN-OCC-2"}}, want: [][]string{{"SYN-COST-1", "SYN-COST-2", "SYN-COST-3"}}, total: 3},
		"还作数的":     {values: url.Values{"current": {"true"}}, want: [][]string{{"SYN-COST-2", "SYN-COST-3"}}, total: 2},
		"不作数的":     {values: url.Values{"current": {"false"}}, want: [][]string{{"SYN-COST-1", "SYN-COST-4", "SYN-COST-5"}}, total: 3},
	}, func(query cataloguepage.Query) (cataloguepage.Result[ports.SupplierExpectedCostCatalogueRow], error) {
		return fixture.charges.ListSupplierExpectedCosts(t.Context(), tenant, 20, query)
	}, func(row ports.SupplierExpectedCostCatalogueRow) string { return row.Version })
}
