package customerscope_test

import (
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

func seed(t *testing.T, pool *pgxpool.Pool, statement string, args ...any) {
	t.Helper()
	if _, err := pool.Exec(t.Context(), statement, args...); err != nil {
		t.Fatalf("播种：%v\n%s", err, statement)
	}
}

// Covers: 包裹看归属，箱件看收寄时关联到的包裹，合包看装进过的每一件（移出的也算）；一只合包里有两家的，只看得见一家的人看不见；
// 认不出归谁的只有看得见全部客户的人看得见；另一个租户的同名归属不算数。
func TestObjectsAreVisibleOnlyThroughTheirOwnersAgainstARealDatabase(t *testing.T) {
	pool := pgtest.Pool(t)
	request := func(tenant, account, id string, parcels ...string) {
		seed(t, pool, `INSERT INTO parcel_shipment.shipment_request
			(tenant_id, customer_account_id, source, source_request_key, shipment_request_id, revision, state, snapshot, submitted_at,
			 current_submission_version_id, declared_parcel_ids, task_waiting_on)
			VALUES ($1, $2, 'SYN-SOURCE', $3, $3, 1, 2, '{}', now(), 'SYN-V1', $4, 0)`, tenant, account, id, parcels)
	}
	intake := func(source, unit, parcel string) {
		seed(t, pool, `INSERT INTO node_operations.reception
			(tenant_id, source_id, content_digest, kind, intake, control, candidates, identity_conflict, service_markers, recorded_at)
			VALUES ('SYN-T1', $1, 'SYN-D', 'INTAKE_FORMED', jsonb_build_object('unit', $2::text, 'association', $3::text), '{}', '[]', false, '[]', now())`,
			source, unit, parcel)
	}
	load := func(source, unit, member, action string) {
		seed(t, pool, `INSERT INTO node_operations.consolidation_fact
			(tenant_id, source_id, content_digest, action, unit_id, member_id, performed_by, evidence, occurred_at, recorded_at)
			VALUES ('SYN-T1', $1, 'SYN-D', $4, $2, $3, 'SYN-P', 'SYN-E', now(), now())`, source, unit, member, action)
	}
	request("SYN-T1", "SYN-ACC-1", "SYN-R1", "P1", "P2")
	request("SYN-T1", "SYN-ACC-2", "SYN-R2", "P3")
	request("SYN-T2", "SYN-ACC-1", "SYN-R3", "P9")
	intake("SYN-S1", "HU1", "P1")
	intake("SYN-S2", "HU3", "P3")
	for _, unit := range []string{"CU-OWN", "CU-MIXED", "CU-REMOVED", "CU-UNKNOWN"} {
		seed(t, pool, `INSERT INTO node_operations.consolidation_unit (tenant_id, unit_id, asset_ref, phase, opened_source, members, snapshots)
			VALUES ('SYN-T1', $1, 'SYN-A', 'OPEN', '{"sourceId":"SYN","performedBy":"SYN","evidence":"SYN","occurredAt":"2026-01-01T00:00:00Z"}', '[]', '[]')`, unit)
	}
	load("L1", "CU-OWN", "HU1", "ADD_MEMBER")
	load("L2", "CU-OWN", "P2", "ADD_MEMBER")
	load("L3", "CU-MIXED", "HU1", "ADD_MEMBER")
	load("L4", "CU-MIXED", "HU3", "ADD_MEMBER")
	load("L5", "CU-REMOVED", "HU1", "ADD_MEMBER")
	load("L6", "CU-REMOVED", "HU3", "ADD_MEMBER")
	load("L7", "CU-REMOVED", "HU3", "REMOVE_MEMBER")
	load("L8", "CU-UNKNOWN", "HU-NOBODY", "ADD_MEMBER")

	sees := func(customers customerscope.Visibility, condition string, value any) bool {
		t.Helper()
		where, args := customers.Condition([]any{"SYN-T1", value}, condition)
		var visible bool
		if err := pool.QueryRow(t.Context(), "SELECT "+where+" WHERE $1::text IS NOT NULL AND $2::text IS NOT NULL", args...).Scan(&visible); err != nil {
			t.Fatalf("判 %v：%v", value, err)
		}
		return visible
	}
	first, both := customerscope.New(false, []string{"SYN-ACC-1"}), customerscope.New(false, []string{"SYN-ACC-1", "SYN-ACC-2"})
	for object, want := range map[string][2]bool{ // 只看得见头一家、两家都看得见
		"P1": {true, true}, "P3": {false, true}, "P9": {false, false}, "NOBODY": {false, false},
		"HU1": {true, true}, "HU3": {false, true},
		"CU-OWN": {true, true}, "CU-MIXED": {false, true}, "CU-REMOVED": {false, true}, "CU-UNKNOWN": {false, false},
	} {
		got := [2]bool{sees(first, customerscope.Object("$2::text"), object), sees(both, customerscope.Object("$2::text"), object)}
		if got != want {
			t.Errorf("%s 看得见 = %v，应为 %v", object, got, want)
		}
		if !sees(customerscope.All(), customerscope.Object("$2::text"), object) {
			t.Errorf("看得见全部客户的看不见 %s", object)
		}
		if sees(customerscope.Visibility{}, customerscope.Object("$2::text"), object) {
			t.Errorf("什么客户都没授的看见了 %s", object)
		}
	}
	each := customerscope.EachObject("string_to_array($2::text, ',')")
	for objects, want := range map[string]bool{"P1,HU1": true, "P1,P3": false, "": false} {
		if got := sees(first, each, objects); got != want {
			t.Errorf("一组 %q 看得见 = %v，应为 %v", objects, got, want)
		}
	}
	accounts := customerscope.Accounts("string_to_array($2::text, ',')")
	for claimed, want := range map[string]bool{"SYN-ACC-1": true, "SYN-ACC-1,SYN-ACC-2": false, "": false} {
		if got := sees(first, accounts, claimed); got != want {
			t.Errorf("认领 %q 看得见 = %v，应为 %v", claimed, got, want)
		}
	}
}
