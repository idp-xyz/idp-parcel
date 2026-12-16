package postgres_test

import (
	"context"
	"fmt"
	"reflect"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	adapter "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// 本文件证不跟着运输走的供应商金额怎么进一件包裹的直接成本选料：报关收费发生项与运输收费发生项同一条路；人工登记的几件共担按共享
// 金额交出；报关费还没说清的一批要点得出名；同一批既有人工登记的一笔、又有按协议算的几条，只认一边。

const (
	declaredUnit = "SYN-DU-FACTS"
	declaredOne  = "SYN-PARCEL-DF-1"
	declaredTwo  = "SYN-PARCEL-DF-2"
)

var declaredAt = time.Date(2026, 11, 20, 2, 0, 0, 0, time.UTC)

// seedDeclaredUnit 播一个两件成员的申报单元与它的一份放行。
func seedDeclaredUnit(t *testing.T, pool *pgxpool.Pool, tenant string) {
	t.Helper()
	ctx := t.Context()
	mustExec(t, pool, ctx, `INSERT INTO customs_compliance.customs_case
		(tenant_id, jurisdiction_ref, direction, procedure_ref, obligation_ref, case_id, parcels, roles, established_at)
		VALUES ($1, 'CN', 'EXPORT', 'SYN-PROCEDURE', 'SYN-OBLIGATION', 'SYN-CASE',
		        '[{"parcel":"SYN-PARCEL-DF-1","customer":"SYN-CUSTOMER","sourceRef":"SYN-SOURCE"}]', '[]', $2)`, tenant, declaredAt)
	mustExec(t, pool, ctx, `INSERT INTO customs_compliance.declaration_unit (tenant_id, unit_id, case_id, procedure_ref, members, formed_at)
		VALUES ($1, $2, 'SYN-CASE', 'SYN-PROCEDURE', jsonb_build_array($3::text, $4::text), $5)`, tenant, declaredUnit, declaredOne, declaredTwo, declaredAt)
	mustExec(t, pool, ctx, `INSERT INTO customs_compliance.external_result
		(tenant_id, source_id, content_digest, unattributable, layer_conflict, result, submission_version, recorded_at)
		VALUES ($1, 'SYN-REL', 'dg', false, false, '{"layer":"RELEASE_RESULT"}', 'SUBV-1', $2)`, tenant, declaredAt)
	mustExec(t, pool, ctx, `INSERT INTO customs_compliance.release_outcome (tenant_id, source_id, kind, authority_ref, scope_ref, received_at)
		VALUES ($1, 'SYN-REL', 'FULL', 'CUSTOMS', $2, $3)`, tenant, declaredUnit, declaredAt)
}

// judgeDeclaredUnit 落最近一次判断；released 说那时放行了没有。
func judgeDeclaredUnit(t *testing.T, pool *pgxpool.Pool, tenant, standing string, released bool) {
	t.Helper()
	mustExec(t, pool, t.Context(), `INSERT INTO customs_compliance.customs_charge_judgement (tenant_id, unit_id, standing, release_ref, judged_at)
		VALUES ($1, $2, $3, CASE WHEN $4 THEN 'SYN-REL' END, now())
		ON CONFLICT (tenant_id, unit_id) DO UPDATE SET standing = EXCLUDED.standing, release_ref = EXCLUDED.release_ref`,
		tenant, declaredUnit, standing, released)
}

// seedCustomsCost 落一条按报关批次的报关收费发生项，连同它形成的预期成本。
func seedCustomsCost(t *testing.T, pool *pgxpool.Pool, tenant string, amount int64) {
	t.Helper()
	ctx := t.Context()
	mustExec(t, pool, ctx, `INSERT INTO customs_compliance.customs_charge_occurrence
		(tenant_id, occurrence_ref, validity_version, scope_ref, fact_basis, occurred_at, reason, quantity_form, legal_entity_ref, provider_ref, agreement_ref, recorded_at)
		VALUES ($1, 'SYN-CC-1', 'V1', $2, 'SYN-REL', $3, 'CUSTOMS_CLEARANCE', 'PER_DECLARATION', 'SYN-LE', 'SYN-PARTY-BROKER', 'SYN-BROKER/v1', $3)`,
		tenant, declaredUnit, declaredAt)
	mustExec(t, pool, ctx, `INSERT INTO customs_compliance.customs_charge_occurrence_member (tenant_id, occurrence_ref, validity_version, object_ref)
		VALUES ($1, 'SYN-CC-1', 'V1', $2), ($1, 'SYN-CC-1', 'V1', $3)`, tenant, declaredOne, declaredTwo)
	mustExec(t, pool, ctx, `INSERT INTO settlement_accounting.supplier_expected_cost
		(tenant_id, version, occurrence_id, occurrence_reason, occurrence_version, occurred_at, fee_item, purchase_rule_version, agreement_ref,
		 evaluation_ref, original_currency, original_minor, settlement_currency, settlement_minor, recorded_at)
		VALUES ($1, 'SYN-COST-CC', 'SYN-CC-1', 'CUSTOMS_CLEARANCE', 'V1', $2, 'customs', 'rule-v1', 'SYN-BROKER/v1', 'eval-buy', 'CNY', $3, 'CNY', $3, $2)`,
		tenant, declaredAt, amount)
}

func seedManualCost(t *testing.T, pool *pgxpool.Pool, tenant, version, kind, declaration string, parcels []string, amount int64) {
	t.Helper()
	mustExec(t, pool, t.Context(), `INSERT INTO settlement_accounting.supplier_cost_adjustment
		(tenant_id, version, supplier_ref, parcel_ids, declaration_ref, incurred_at, fee_item, kind, basis, currency, amount_minor, original, entered_by, registered_at)
		VALUES ($1, $2, 'SYN-PARTY-WAREHOUSE', $3, nullif($4, ''), $5, 'handling', $6, 'SYN 2 pallets x 10', 'CNY', $7, 'SYN-STATEMENT', 'OPERATOR/SYN-CLERK', now())`,
		tenant, version, parcels, declaration, declaredAt, kind, amount)
}

func loadDirectFacts(t *testing.T, reader *adapter.ParcelDirectFacts, tenant, parcel string) ports.ParcelDirectFacts {
	t.Helper()
	facts, err := reader.LoadParcelDirectFacts(t.Context(), directTenantID(t, tenant), directRef(t, parcel))
	if err != nil {
		t.Fatal(err)
	}
	return facts
}

// Covers: dox/contexts/settlement-accounting.md「供应商成本」——已放行而报关费没说清的一批，载着的包裹点得出是哪一批、写没写过由谁报关；
// 自己报、写明不收费、还没放行的都不算没说清；人工登了一笔报关费就说清了，撤下又不清；同一批的查验费不算。
func TestAReleasedDeclarationWithoutASettledCustomsFeeIsNamed(t *testing.T) {
	db, pool, _, _ := directOperatingStack(t)
	reader, err := adapter.NewParcelDirectFacts(db)
	if err != nil {
		t.Fatal(err)
	}
	const tenant = "SYN-DIRECT-CUSTOMS-GAP"
	seedDeclaredUnit(t, pool, tenant)
	named := func() []string {
		t.Helper()
		units := []string{}
		for _, gap := range loadDirectFacts(t, reader, tenant, declaredTwo).UnsettledCustomsCharges {
			units = append(units, fmt.Sprintf("%s|%t", gap.Declaration, gap.HandlerStated))
		}
		return units
	}
	for _, step := range []struct {
		standing string
		released bool
		want     []string
	}{
		{"HANDLER_NOT_STATED", false, []string{}},
		{"HANDLER_NOT_STATED", true, []string{declaredUnit + "|false"}},
		{"AWAITING_RELEASE", false, []string{}},
		{"CHARGE_NOT_DECLARED", true, []string{declaredUnit + "|true"}},
		{"AGREEMENT_NOT_IN_FORCE", true, []string{declaredUnit + "|true"}},
		{"NOT_CHARGED", true, []string{}},
		{"OWN_HANDLED", true, []string{}},
		{"CHARGE_FORMED", true, []string{}},
	} {
		judgeDeclaredUnit(t, pool, tenant, step.standing, step.released)
		if got := named(); !reflect.DeepEqual(got, step.want) {
			t.Fatalf("%s（放行 %v）= %v，want %v", step.standing, step.released, got, step.want)
		}
	}
	judgeDeclaredUnit(t, pool, tenant, "HANDLER_NOT_STATED", true)
	seedManualCost(t, pool, tenant, "ADJ/SYN-INSPECTION", "SERVICE_FEE", declaredUnit, []string{declaredOne, declaredTwo}, 300)
	if got := named(); len(got) != 1 {
		t.Fatalf("登了查验费不代表报关费说清了：%v", got)
	}
	seedManualCost(t, pool, tenant, "ADJ/SYN-CUSTOMS", "CUSTOMS_FEE", declaredUnit, []string{declaredOne, declaredTwo}, 1200)
	if got := named(); len(got) != 0 {
		t.Fatalf("人工登了报关费还答没说清：%v", got)
	}
	store, err := adapter.NewSupplierCostAdjustments(db)
	if err != nil {
		t.Fatal(err)
	}
	for _, asked := range []struct {
		declarations []string
		want         int
	}{{nil, 2}, {[]string{"SYN-DU-ELSE", declaredUnit}, 2}, {[]string{"SYN-DU-ELSE"}, 0}} {
		found, err := store.ListSupplierCostAdjustments(t.Context(), directTenantID(t, tenant), ports.SupplierCostAdjustmentFilter{Declarations: asked.declarations}, 10)
		if err != nil || len(found) != asked.want {
			t.Fatalf("按报关批次 %v 查 = %d 笔 %v，want %d", asked.declarations, len(found), err, asked.want)
		}
	}
	mustExec(t, pool, t.Context(), `UPDATE settlement_accounting.supplier_cost_adjustment
		SET withdrawn_at = now(), withdrawn_by = 'OPERATOR/SYN-CLERK', withdrawal_reason = 'SYN-WRONG' WHERE tenant_id = $1 AND version = 'ADJ/SYN-CUSTOMS'`, tenant)
	if got := named(); len(got) != 1 {
		t.Fatalf("撤下之后应又答没说清：%v", got)
	}
}

// Covers: dox/contexts/settlement-accounting.md「供应商成本」——按协议算出的一笔报关费由那一批的成员共担；同一批又有人凭原件登了一笔，
// 只认登的那一笔，不减两次；按协议算的那一笔已经有审核应付依着它时照算。
func TestAManualCustomsFeeReplacesTheEvaluatedOneUnlessItWasPaid(t *testing.T) {
	db, pool, _, _ := directOperatingStack(t)
	reader, err := adapter.NewParcelDirectFacts(db)
	if err != nil {
		t.Fatal(err)
	}
	const tenant = "SYN-DIRECT-CUSTOMS-TWICE"
	seedDeclaredUnit(t, pool, tenant)
	seedCustomsCost(t, pool, tenant, 1000)
	shared := func() []string {
		t.Helper()
		sources := []string{}
		for _, amount := range loadDirectFacts(t, reader, tenant, declaredOne).Shared {
			if amount.Side != ports.SharedExpectedCost {
				continue
			}
			if !reflect.DeepEqual(amount.Members, []string{declaredOne, declaredTwo}) {
				t.Fatalf("共担的几件 = %v", amount.Members)
			}
			sources = append(sources, amount.Source)
		}
		return sources
	}
	if got := shared(); !reflect.DeepEqual(got, []string{"SYN-COST-CC"}) {
		t.Fatalf("按协议算的报关费 = %v", got)
	}
	seedManualCost(t, pool, tenant, "ADJ/SYN-CUSTOMS", "CUSTOMS_FEE", declaredUnit, []string{declaredOne, declaredTwo}, 1200)
	if got := shared(); !reflect.DeepEqual(got, []string{"ADJ/SYN-CUSTOMS"}) {
		t.Fatalf("登了一笔之后 = %v，want 只剩登的那一笔", got)
	}
	seedPayable(t, pool, tenant, "claim-customs", "2026-11-20", "SYN-COST-CC", "pay-customs", 1000)
	if got := shared(); !reflect.DeepEqual(got, []string{"SYN-COST-CC", "ADJ/SYN-CUSTOMS"}) {
		t.Fatalf("按协议那一笔已有应付 = %v，want 两笔都在", got)
	}
}

// Covers: dox/contexts/settlement-accounting.md「供应商成本」——人工登记落在几件上的按费用项目的分法各担一份；依它形成的应付也分；
// 还没审出应付时这几件答「还有成本没审」；不落在包裹上的整月费用不进任何一件。
func TestAServiceFeeAcrossParcelsIsSharedAndItsPayableToo(t *testing.T) {
	ctx := t.Context()
	db, pool, handler, catalogue := directOperatingStack(t)
	const tenant = "SYN-DIRECT-SERVICE"
	for index, parcel := range []string{declaredOne, declaredTwo} {
		suffix := string(rune('A' + index))
		seedServiceForm(t, pool, tenant, parcel, "SYN-PRODUCT-"+suffix, "LABEL_CHANNEL_SERVICE")
		seedCustomerCharge(t, pool, tenant, parcel, "SYN-CHG-"+suffix, "2026-11-20", true)
		seedExpectedCost(t, pool, tenant, parcel, "occ-"+suffix, "occ-v1", "cost-"+suffix, "", 4000)
		seedPayable(t, pool, tenant, "claim-"+suffix, "2026-11-20", "cost-"+suffix, "pay-"+suffix, 4000)
	}
	seedManualCost(t, pool, tenant, "ADJ/SYN-PALLETS", "SERVICE_FEE", "", []string{declaredOne, declaredTwo}, 600)
	seedManualCost(t, pool, tenant, "ADJ/SYN-RENT", "SERVICE_FEE", "", []string{}, 90000)
	adoptBoth(t, db, tenant)
	registerSharedRule(t, db, tenant, "handling", "SYN-RULE-HANDLING/v1", domain.AllocationByPiece)

	reader, err := adapter.NewParcelDirectFacts(db)
	if err != nil {
		t.Fatal(err)
	}
	if facts := loadDirectFacts(t, reader, tenant, declaredOne); !facts.UnauditedSupplierCost || len(facts.Shared) != 1 {
		t.Fatalf("还没审出应付的服务费 = %+v", facts)
	}
	seedPayable(t, pool, tenant, "claim-handling", "2026-11-20", "ADJ/SYN-PALLETS", "pay-handling", 500)
	if facts := loadDirectFacts(t, reader, tenant, declaredOne); facts.UnauditedSupplierCost || len(facts.Shared) != 2 {
		t.Fatalf("审出应付之后 = %+v", facts)
	}
	payable, err := domain.NewPayableID("pay-handling")
	if err != nil {
		t.Fatal(err)
	}
	saWithin(t, db.Transactor(), ctx, func(txCtx context.Context) error {
		return handler.AfterPayable(txCtx, directTenantID(t, tenant), payable)
	})
	margins := map[string]int64{}
	for _, row := range listDirectResults(t, catalogue, directTenantID(t, tenant)) {
		margins[row.Scope+"/"+row.Basis] = row.MarginMinor
	}
	want := map[string]int64{
		declaredOne + "/ESTIMATED": 10000 - 4000 - 300, declaredTwo + "/ESTIMATED": 10000 - 4000 - 300,
		declaredOne + "/CONFIRMED": 10000 - 4000 - 250, declaredTwo + "/CONFIRMED": 10000 - 4000 - 250,
	}
	if !reflect.DeepEqual(margins, want) {
		t.Fatalf("毛利 = %v\nwant %v", margins, want)
	}
}
