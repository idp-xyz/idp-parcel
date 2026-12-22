package postgres_test

import (
	"slices"
	"testing"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	adapter "go.idp.xyz/idp-parcel/internal/nodeoperations/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/nodeoperations/domain"
	"go.idp.xyz/idp-parcel/internal/nodeoperations/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// Covers: 作业各册按客户收窄（ADR-0385）——合包装进过别家货的看不见，还没装东西的谁都找得到；交接单认领了别家的看不见；预报按自己
// 记的客户。其余各册在同一份收窄下答得出。
func TestNodeRegistersShowOnlyVisibleCustomersAgainstARealDatabase(t *testing.T) {
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatal(err)
	}
	exec := func(statement string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(t.Context(), statement, args...); err != nil {
			t.Fatalf("播种：%v\n%s", err, statement)
		}
	}
	for account, parcel := range map[string]string{"SYN-ACC-1": "SYN-P1", "SYN-ACC-2": "SYN-P2"} {
		exec(`INSERT INTO parcel_shipment.shipment_request
			(tenant_id, customer_account_id, source, source_request_key, shipment_request_id, revision, state, snapshot, submitted_at,
			 current_submission_version_id, declared_parcel_ids, task_waiting_on)
			VALUES ('SYN-T1', $1, 'SYN-SOURCE', $2, $2, 1, 2, '{}', now(), 'SYN-V1', ARRAY[$2], 0)`, account, parcel)
		exec(`INSERT INTO node_operations.delivery_pre_advice
			(tenant_id, pre_advice_id, customer_account_id, node_ref, expected_arrival_at, parcel_numbers, source_channel, source_request_key, content_digest, formed_at)
			VALUES ('SYN-T1', 'PRE-' || $2::text, $1, 'SYN-N', now(), ARRAY['SYN-X'], 'SYN-CH', $2, 'SYN-D', now())`, account, parcel)
	}
	for unit, members := range map[string][]string{"CU-1": {"SYN-P1"}, "CU-MIXED": {"SYN-P1", "SYN-P2"}, "CU-EMPTY": nil} {
		exec(`INSERT INTO node_operations.consolidation_unit (tenant_id, unit_id, asset_ref, phase, opened_source, members, snapshots)
			VALUES ('SYN-T1', $1, 'SYN-A', 'OPEN', '{"sourceId":"SYN","performedBy":"SYN","evidence":"SYN","occurredAt":"2026-01-01T00:00:00Z"}', '[]', '[]')`, unit)
		for _, member := range members {
			exec(`INSERT INTO node_operations.consolidation_fact
				(tenant_id, source_id, content_digest, action, unit_id, member_id, performed_by, evidence, occurred_at, recorded_at)
				VALUES ('SYN-T1', $1::text || $2::text, 'SYN-D', 'ADD_MEMBER', $1, $2, 'SYN-P', 'SYN-E', now(), now())`, unit, member)
		}
	}
	for note, accounts := range map[string][]string{"NOTE-1": {"SYN-ACC-1"}, "NOTE-MIXED": {"SYN-ACC-1", "SYN-ACC-2"}} {
		exec(`INSERT INTO node_operations.delivery_handover_note (tenant_id, note_id, node_ref, delivering_party, claimed_account_ids, opened_at)
			VALUES ('SYN-T1', $1, 'SYN-N', 'SYN-DP', $2, now())`, note, accounts)
	}
	reviews, err := adapter.NewReviewCatalogue(db)
	if err != nil {
		t.Fatal(err)
	}
	scopes, err := adapter.NewDeliveryScopeCatalogue(db)
	if err != nil {
		t.Fatal(err)
	}
	tenant := must(t, domain.NewTenantID, "SYN-T1")
	for who, test := range map[string]struct {
		customers                customerscope.Visibility
		units, notes, preAdvices []string
	}{
		"只看得见头一家的": {customerscope.New(false, []string{"SYN-ACC-1"}), []string{"CU-1", "CU-EMPTY"}, []string{"NOTE-1"}, []string{"PRE-SYN-P1"}},
		"两家都看得见的": {customerscope.New(false, []string{"SYN-ACC-1", "SYN-ACC-2"}), []string{"CU-1", "CU-EMPTY", "CU-MIXED"},
			[]string{"NOTE-1", "NOTE-MIXED"}, []string{"PRE-SYN-P1", "PRE-SYN-P2"}},
		"什么都没授的": {customerscope.Visibility{}, []string{"CU-EMPTY"}, []string{}, []string{}},
	} {
		t.Run(who, func(t *testing.T) {
			ctx, customers := t.Context(), test.customers
			units, err := reviews.ListConsolidationUnits(ctx, tenant, customers, 50, firstPage(t, ports.ConsolidationUnitPages))
			visibleRows(t, "合包", units, err, test.units, func(row ports.ConsolidationUnitCatalogueRow) string { return row.UnitID })
			notes, err := scopes.ListDeliveryHandoverNotes(ctx, tenant, customers, ports.DeliveryScopeCatalogueFilter{}, 50, firstPage(t, ports.DeliveryHandoverNotePages))
			visibleRows(t, "交接单", notes, err, test.notes, func(row ports.DeliveryHandoverNoteCatalogueRow) string { return row.State.Note.ID().String() })
			advices, err := scopes.ListDeliveryPreAdvices(ctx, tenant, customers, ports.DeliveryScopeCatalogueFilter{}, 50, firstPage(t, ports.DeliveryPreAdvicePages))
			visibleRows(t, "预报", advices, err, test.preAdvices, func(row domain.DeliveryPreAdviceState) string { return row.PreAdvice.ID().String() })
			for register, err := range map[string]error{
				"收寄":      answeredBy(reviews.ListReceptions(ctx, tenant, customers, 50, firstPage(t, ports.ReceptionPages))),
				"待识别":     answeredBy(reviews.ListUnidentifiedItems(ctx, tenant, customers, 50, firstPage(t, ports.UnidentifiedItemPages))),
				"身份复核":    answeredBy(reviews.ListIdentityReviewUnits(ctx, tenant, customers, 50, firstPage(t, ports.IdentityReviewUnitPages))),
				"合包成员":    answeredBy(reviews.ListConsolidationMembers(ctx, tenant, customers, 50, firstPage(t, ports.ConsolidationMemberPages))),
				"实测":      answeredBy(reviews.ListActualMeasurements(ctx, tenant, customers, 50, firstPage(t, ports.ActualMeasurementPages))),
				"实物控制的转移": answeredBy(reviews.ListPhysicalControlTransitions(ctx, tenant, customers, 50, firstPage(t, ports.PhysicalControlTransitionPages))),
			} {
				if err != nil {
					t.Errorf("%s 收窄后答不出：%v", register, err)
				}
			}
		})
	}
}

func visibleRows[Row any](t *testing.T, register string, page cataloguepage.Result[Row], err error, want []string, key func(Row) string) {
	t.Helper()
	if err != nil {
		t.Errorf("%s 收窄后答不出：%v", register, err)
		return
	}
	got := []string{}
	for _, row := range page.Rows {
		got = append(got, key(row))
	}
	slices.Sort(got)
	if !slices.Equal(got, want) || int(page.Total) != len(want) {
		t.Errorf("%s = %v、总数 %d，应为 %v", register, got, page.Total, want)
	}
}

func answeredBy[Answer any](_ Answer, err error) error { return err }
