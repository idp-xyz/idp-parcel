package postgres_test

import (
	"slices"
	"testing"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
	adapter "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// Covers: 运输各册按对象的归属收窄（ADR-0385）——拼着两家货的段与委托，只看得见一家的人看不见；自家的段、参与与委托照列，委托签的
// 总数同收；一个交接范围里有别家的货，整个范围同没有交接一样答。其余各册在同一份收窄下答得出。
func TestTransportRegistersShowOnlyVisibleCustomersAgainstARealDatabase(t *testing.T) {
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
	}
	for segment, objects := range map[string][]string{"SYN-SEG-1": {"SYN-P1"}, "SYN-SEG-2": {"SYN-P2"}, "SYN-SEG-MIXED": {"SYN-P1", "SYN-P2"}} {
		exec(`INSERT INTO transport_fulfillment.actual_fulfillment_segment (tenant_id, segment_ref, closed, recorded_at, service_action)
			VALUES ('SYN-T1', $1, false, now(), 'LINEHAUL')`, segment)
		exec(`INSERT INTO transport_fulfillment.fulfillment_participation
			(tenant_id, segment_ref, object_ref, entry_kind, entry_basis, entered_at, recorded_at)
			SELECT 'SYN-T1', $1, object, 'OFFSITE_PICKUP', 'SYN-BASIS', now(), now() FROM unnest($2::text[]) AS object`, segment, objects)
		exec(`INSERT INTO transport_fulfillment.transport_commission
			(tenant_id, commission_id, provider_ref, agreement_ref, conditions_ref, role_ref, responsibility_ref, members, submitted_at,
			 content_digest, recorded_at, procurement_legal_entity_ref)
			VALUES ('SYN-T1', 'COM-' || $1::text, 'SYN-SP', 'SYN-AG', 'SYN-C', 'SYN-R', 'SYN-RESP', to_jsonb($2::text[]), now(), 'SYN-D', now(), 'SYN-LE')`,
			segment, objects)
		exec(`INSERT INTO transport_fulfillment.segment_commission_adoption
			(tenant_id, segment_ref, commission_id, provider_ref, start_basis, started_at, content_digest, recorded_at, generation)
			VALUES ('SYN-T1', $1::text, 'COM-' || $1::text, 'SYN-SP', 'SYN-B', now(), 'SYN-D', now(), 1)`, segment)
		exec(`INSERT INTO transport_fulfillment.actual_carrier_judgment (tenant_id, segment_ref, segment_established_at, recorded_at)
			VALUES ('SYN-T1', $1, now(), now())`, segment)
		exec(`INSERT INTO transport_fulfillment.actual_carrier_judgment_version
			(tenant_id, segment_ref, sequence_no, pending_reason, business_time, formed_at, recorded_at)
			VALUES ('SYN-T1', $1, 1, 'NO_QUALIFIED_EVIDENCE', now(), now(), now())`, segment)
		exec(`INSERT INTO transport_fulfillment.transport_handover
			(tenant_id, object_ref, scope_ref, handover_version, released_by, received_by, verdict, basis_ref, judged_at, content_digest, recorded_at)
			SELECT 'SYN-T1', object, 'SCOPE-' || $1::text, 'SYN-V-' || $1::text, 'SYN-A', 'SYN-B', 'PENDING_CONFIRMATION', 'SYN-BASIS', now(), 'SYN-D', now()
			  FROM unnest($2::text[]) AS object`, segment, objects)
	}
	for _, parcel := range []string{"SYN-P1", "SYN-P2"} {
		exec(`INSERT INTO transport_fulfillment.delivery_dispatch_pending
			(tenant_id, segment_ref, object_ref, entry_basis, missing, first_answered_at, last_answered_at, last_asked_at, state)
			VALUES ('SYN-T1', 'SYN-SEG-LM', $1, 'SYN-BASIS', '{DELIVERY_WINDOW}', now(), now(), now(), 'PENDING')`, parcel)
		exec(`INSERT INTO transport_fulfillment.dispatch_task
			(tenant_id, task_ref, kind, place_ref, window_from, window_to, conditions_ref, opened_at, reschedules, state, recorded_at)
			VALUES ('SYN-T1', 'SYN-TASK-' || $1::text, 'DELIVERY', 'SYN-PLACE', now(), now() + interval '1 hour', 'SYN-COND', now(), 0, 'OPEN', now())`, parcel)
		exec(`INSERT INTO transport_fulfillment.dispatch_task_object (tenant_id, task_ref, object_ref, recorded_at)
			VALUES ('SYN-T1', 'SYN-TASK-' || $1::text, $1, now())`, parcel)
	}
	tenant := deliveryValue(t, domain.NewTenantID, "SYN-T1")
	reviews, err := adapter.NewReviewCatalogue(db)
	if err != nil {
		t.Fatal(err)
	}
	workbench, err := adapter.NewCommissionWorkbench(db)
	if err != nil {
		t.Fatal(err)
	}
	handovers, err := adapter.NewTransportHandovers(db)
	if err != nil {
		t.Fatal(err)
	}
	facts, err := adapter.NewExternalTrackingFacts(db)
	if err != nil {
		t.Fatal(err)
	}
	pickups, err := adapter.NewCarrierFirstEffectivePickups(db)
	if err != nil {
		t.Fatal(err)
	}
	for who, test := range map[string]struct {
		customers customerscope.Visibility
		segments  []string
		scopes    map[string]int
		parcels   int
	}{
		"只看得见头一家的": {customerscope.New(false, []string{"SYN-ACC-1"}), []string{"SYN-SEG-1"},
			map[string]int{"SCOPE-SYN-SEG-1": 1, "SCOPE-SYN-SEG-2": 0, "SCOPE-SYN-SEG-MIXED": 0}, 1},
		"两家都看得见的": {customerscope.New(false, []string{"SYN-ACC-1", "SYN-ACC-2"}), []string{"SYN-SEG-1", "SYN-SEG-2", "SYN-SEG-MIXED"},
			map[string]int{"SCOPE-SYN-SEG-MIXED": 2}, 2},
		"什么都没授的": {customerscope.Visibility{}, []string{}, map[string]int{"SCOPE-SYN-SEG-1": 0}, 0},
	} {
		t.Run(who, func(t *testing.T) {
			page, err := reviews.ListActualFulfillmentSegments(t.Context(), tenant, test.customers, 50, firstPage(t, ports.ActualFulfillmentSegmentPages))
			if err != nil {
				t.Fatal(err)
			}
			listed := []string{}
			for _, row := range page.Rows {
				listed = append(listed, row.Segment)
			}
			slices.Sort(listed)
			if !slices.Equal(listed, test.segments) || int(page.Total) != len(test.segments) {
				t.Fatalf("段 = %v、总数 %d，应为 %v", listed, page.Total, test.segments)
			}
			facet := int64(0)
			for _, count := range page.Facets["standing"] {
				facet += count.Count
			}
			if int(facet) != len(test.segments) {
				t.Errorf("各段状况合计 %d 段，应为 %d：分面没跟着收窄", facet, len(test.segments))
			}
			adoptions, err := reviews.ListSegmentCommissionAdoptions(t.Context(), tenant, test.customers, 50, firstPage(t, ports.SegmentCommissionAdoptionPages))
			if err != nil || int(adoptions.Total) != len(test.segments) {
				t.Errorf("段委托采用总数 %d（%v），应为 %d", adoptions.Total, err, len(test.segments))
			}
			judgments, err := reviews.ListActualCarrierJudgmentVersions(t.Context(), tenant, test.customers, 50, firstPage(t, ports.ActualCarrierJudgmentPages))
			if err != nil || int(judgments.Total) != len(test.segments) {
				t.Errorf("实际承运判断总数 %d（%v），应为 %d", judgments.Total, err, len(test.segments))
			}
			read, err := workbench.ReadCommissionWorkbench(t.Context(), tenant, test.customers, ports.CommissionWorkbenchLook{})
			if err != nil {
				t.Fatal(err)
			}
			want := len(test.segments)
			if len(read.Segments) != want || read.SegmentTotal != want || len(read.Commissions) != want || read.CommissionTotal != want {
				t.Fatalf("委托签：%d 段（总 %d）、%d 委托（总 %d），应都是 %d", len(read.Segments), read.SegmentTotal,
					len(read.Commissions), read.CommissionTotal, want)
			}
			standings, err := reviews.ListDeliveryStandings(t.Context(), tenant, test.customers, 50, firstPage(t, ports.DeliveryStandingPages))
			if err != nil || len(standings.Rows) != test.parcels || int(standings.Total) != test.parcels {
				t.Errorf("派送状况 %d 件（总 %d，%v），应为 %d", len(standings.Rows), standings.Total, err, test.parcels)
			}
			sheets, err := reviews.ListHandoverSheets(t.Context(), tenant, test.customers, 50, firstPage(t, ports.HandoverSheetPages))
			if err != nil || len(sheets.Rows) != len(test.segments) {
				t.Errorf("交接单 %d 张（%v），应为 %d：单上有一件看不见就整张不列", len(sheets.Rows), err, len(test.segments))
			}
			for scope, count := range test.scopes {
				records, err := handovers.ListByScope(t.Context(), tenant, test.customers, deliveryValue(t, domain.NewHandoverScopeReference, scope))
				if err != nil || len(records) != count {
					t.Errorf("范围 %s 交回 %d 条（%v），应为 %d", scope, len(records), err, count)
				}
			}
			ctx, all := t.Context(), test.customers
			for register, err := range map[string]error{
				"履约参与":    answered(reviews.ListFulfillmentParticipations(ctx, tenant, all, 50, firstPage(t, ports.FulfillmentParticipationPages))),
				"实际承运判断":  answered(reviews.ListActualCarrierJudgmentVersions(ctx, tenant, all, 50, firstPage(t, ports.ActualCarrierJudgmentPages))),
				"段委托采用":   answered(reviews.ListSegmentCommissionAdoptions(ctx, tenant, all, 50, firstPage(t, ports.SegmentCommissionAdoptionPages))),
				"运输交接":    answered(reviews.ListTransportHandovers(ctx, tenant, all, 50, firstPage(t, ports.TransportHandoverPages))),
				"有效交付":    answered(reviews.ListEffectiveDeliveries(ctx, tenant, all, 50, firstPage(t, ports.EffectiveDeliveryPages))),
				"运输准备":    answered(reviews.ListTransportPreparations(ctx, tenant, all, 50, firstPage(t, ports.TransportPreparationPages))),
				"末端下派待办":  answered(reviews.ListDeliveryDispatchPendings(ctx, tenant, all, 50, firstPage(t, ports.DeliveryDispatchPendingPages))),
				"未结派送任务":  answered(reviews.ListOpenDeliveryTasks(ctx, tenant, all, 50, firstPage(t, ports.OpenDeliveryTaskPages))),
				"停滞的货":    answered(reviews.ListStalledObjects(ctx, tenant, all, stalledCutoffs(), 50, firstPage(t, ports.StalledObjectPages))),
				"已妥投尝试":   answered(reviews.ListDeliveredAttempts(ctx, tenant, all, 50, firstPage(t, ports.DeliveredAttemptPages))),
				"实际履约未形成": answered(reviews.ListActualFulfillmentUnformed(ctx, tenant, all, 50, firstPage(t, ports.ActualFulfillmentUnformedPages))),
				"待定尝试结果":  answered(reviews.ListPendingAttemptResults(ctx, tenant, all, 50, firstPage(t, ports.PendingAttemptResultPages))),
				"外部轨迹事实":  answered(facts.ListCurrentExternalTrackingFacts(ctx, tenant, all, deliveryValue(t, domain.NewTrackingSourceReference, "SYN-SRC"), ports.EveryCurrentVersion, 50, firstPage(t, ports.ExternalTrackingFactPages))),
				"待判有效时间":  answered(facts.ListPendingEffectiveTimeSources(ctx, tenant, all)),
				"首次有效收寄":  answered(pickups.ListByObject(ctx, tenant, all, deliveryValue(t, domain.NewCarriedObjectReference, "SYN-P1"))),
			} {
				if err != nil {
					t.Errorf("%s 收窄后答不出：%v", register, err)
				}
			}
		})
	}
}

func answered[Answer any](_ Answer, err error) error { return err }
