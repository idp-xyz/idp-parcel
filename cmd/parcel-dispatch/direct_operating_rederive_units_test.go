package main

import (
	"context"
	"slices"
	"testing"
	"time"

	sapostgres "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// Covers: dox/contexts/settlement-accounting.md「调整、分摊与经营结果」——整户重算按发生项找包裹时，挂在集运单元上的发生项按单元
// 那一刻装着的包裹展开。单元不是一票包裹，不该得一份经营答案；生产装配的旁拍要与派生用同一只认得单元的读口。
func TestAWholeTenantRederiveExpandsAUnitOnAnOccurrenceIntoTheParcelsInside(t *testing.T) {
	ctx := t.Context()
	beat, db, _ := wiredBeat(t)
	beside, has := beat.(besideDispatch)
	if !has {
		t.Fatal("生产装配交回的那一拍没有带旁拍")
	}
	rederive, found := beside.SideBeats()["direct operating rederive"]
	if !found {
		t.Fatal("旁拍里没有直接成本毛利的分批重算")
	}
	const (
		tenant = "SYN-TENANT-RDU"
		unit   = "SYN-CU-RDU-01"
		parcel = "SYN-PARCEL-RDU-01"
	)
	occurred := time.Date(2026, 11, 20, 2, 0, 0, 0, time.UTC)
	packed := occurred.Add(-time.Hour)
	exec := func(sql string, args ...any) {
		t.Helper()
		if err := db.Transactor().WithinTransaction(ctx, func(txCtx context.Context) error {
			executor, err := db.RequireExecutor(txCtx)
			if err != nil {
				return err
			}
			_, err = executor.Exec(txCtx, sql, args...)
			return err
		}); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO settlement_accounting.operating_basis_adoption (tenant_id, adopt_estimated, adopt_confirmed, recorded_at)
	      VALUES ($1, true, true, now())`, tenant)
	// 单元在发生之前装进一件作业实物，那件实物的收寄记录关联到包裹。
	exec(`INSERT INTO node_operations.consolidation_unit (tenant_id, unit_id, asset_ref, phase, members, snapshots, opened_source)
	      VALUES ($1, $2, 'SYN-ASSET', 'OPEN', '[]'::jsonb, '[]'::jsonb,
	              jsonb_build_object('sourceId', 'open-' || $2, 'performedBy', 'SYN-PACKER', 'evidence', 'SYN-SCAN', 'occurredAt', $3::timestamptz))`,
		tenant, unit, packed.Add(-time.Hour))
	exec(`INSERT INTO node_operations.reception
	          (tenant_id, source_id, content_digest, kind, intake, control, candidates, identity_conflict,
	           service_markers, service_result_check, identity_check, source_document, recorded_at)
	      VALUES ($1, 'reception-SYN-HU-RDU-01', 'syn-digest', 'INTAKE_FORMED',
	              jsonb_build_object('unit', 'SYN-HU-RDU-01', 'node', 'SYN-NODE', 'deliveredBy', 'SYN-DRIVER', 'evidence', 'SYN-SIGN',
	                                 'version', 'INTAKEV-SYN-HU-RDU-01', 'association', $2::text, 'receivedAt', '2026-11-19T20:00:00Z'),
	              '{}'::jsonb, jsonb_build_array($2::text), false, '[]'::jsonb, 'CHECKED', NULL, '{"shape":"NRS-1"}'::jsonb, now())`,
		tenant, parcel)
	exec(`INSERT INTO node_operations.consolidation_fact
	          (tenant_id, source_id, content_digest, action, unit_id, member_id, performed_by, evidence, occurred_at, recorded_at)
	      VALUES ($1, 'add-SYN-HU-RDU-01', 'syn-digest', 'ADD_MEMBER', $2, 'SYN-HU-RDU-01', 'SYN-PACKER', 'SYN-SCAN', $3, $3)`,
		tenant, unit, packed)
	// 一次挂在单元上的干线发生项，与按它形成的供应商预期成本：整户重算的第二阶段从这里找包裹。
	exec(`INSERT INTO transport_fulfillment.transport_charge_occurrence
	          (tenant_id, occurrence_ref, validity_version, journey_ref, legal_entity_ref, provider_ref, agreement_ref, reason,
	           fact_basis, scope_ref, quantity, unit_ref, occurred_at, recorded_at, condition_basis, registered_by)
	      VALUES ($1, 'SYN-TCO-RDU-01', 'V1', 'JRN/SYN-CU-RDU-01', 'SYN-LE', 'SYN-CARRIER', 'SYN-AGREEMENT/v1', 'ACTUAL_FULFILLMENT',
	              'FULFILLMENT-SEGMENT/SYN-SEG-RDU', 'SYN-SEG-RDU', 1, 'PIECE', $2, $2, 'AGREEMENT_DECLARED', 'syn-registrant')`,
		tenant, occurred)
	exec(`INSERT INTO transport_fulfillment.transport_charge_occurrence_member (tenant_id, occurrence_ref, validity_version, object_ref)
	      VALUES ($1, 'SYN-TCO-RDU-01', 'V1', $2)`, tenant, unit)
	exec(`INSERT INTO settlement_accounting.supplier_expected_cost
	          (tenant_id, version, occurrence_id, occurrence_reason, occurrence_version, occurred_at, fee_item, purchase_rule_version,
	           agreement_ref, evaluation_ref, original_currency, original_minor, settlement_currency, settlement_minor, recorded_at)
	      VALUES ($1, 'SYN-SEC-RDU-01', 'SYN-TCO-RDU-01', 'ACTUAL_FULFILLMENT', 'V1', $2, 'SYN-FEE-FREIGHT', 'SYN-PLAN@v1',
	              'SYN-AGREEMENT/v1', 'SYN-EVAL-RDU-01', 'CNY', 3000, 'CNY', 3000, $2)`,
		tenant, occurred)

	requests, err := sapostgres.NewDirectOperatingRederives(db)
	if err != nil {
		t.Fatal(err)
	}
	tenantID, err := sadomain.NewTenantID(tenant)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Transactor().WithinTransaction(ctx, func(txCtx context.Context) error {
		return requests.RequestDirectOperatingRederive(txCtx, tenantID, time.Now().UTC())
	}); err != nil {
		t.Fatal(err)
	}
	for range 3 {
		if _, err := rederive.DispatchOnce(ctx); err != nil {
			t.Fatal(err)
		}
	}

	querier, err := db.ReadExecutor(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var state string
	if err := querier.QueryRow(ctx,
		`SELECT state FROM settlement_accounting.direct_operating_rederive_request WHERE tenant_id = $1`, tenant).Scan(&state); err != nil {
		t.Fatal(err)
	}
	if state != "DONE" {
		t.Fatalf("三拍之内应走完：%s", state)
	}
	rows, err := querier.Query(ctx,
		`SELECT scope_ref FROM settlement_accounting.direct_operating_disposition WHERE tenant_id = $1
		 UNION
		 SELECT scope_ref FROM settlement_accounting.operating_result WHERE tenant_id = $1
		 ORDER BY 1`, tenant)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var scopes []string
	for rows.Next() {
		var scope string
		if err := rows.Scan(&scope); err != nil {
			t.Fatal(err)
		}
		scopes = append(scopes, scope)
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(scopes, []string{parcel}) {
		t.Fatalf("经营答案应只落在单元里的那一票包裹上，不落在单元本身：%v", scopes)
	}
}
