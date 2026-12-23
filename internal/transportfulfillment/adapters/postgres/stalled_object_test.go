package postgres_test

import (
	"fmt"
	"net/url"
	"reflect"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// 本文件对真实 PostgreSQL 证停滞的货：三种停法各列哪些、不列哪些，一件货同时只列一行，以及翻页。行直接插进各张表：这里要的是
// 「库里此刻是这样时清单怎么答」，不经各登记口。

var stalledNow = time.Date(2026, 8, 20, 12, 0, 0, 0, time.UTC)

type stalledSeed struct {
	t    *testing.T
	pool *pgxpool.Pool
}

func (seed stalledSeed) exec(sql string, args ...any) {
	seed.t.Helper()
	if _, err := seed.pool.Exec(seed.t.Context(), sql, args...); err != nil {
		seed.t.Fatalf("插行：%v\n%s", err, sql)
	}
}

// handedOver 让一件货在 at 那一刻交给 carrier，并进入以货命名的段。receivingNode 非空即接收方就是那个网点。
func (seed stalledSeed) handedOver(object, carrier, onward string, at time.Time) {
	seed.t.Helper()
	seed.handover(object, "SCOPE-"+object, carrier, "", onward, at)
	seed.enter(object, "SEG-"+object, at)
}

func (seed stalledSeed) handover(object, scope, receivedBy, receivingNode, onward string, at time.Time) {
	seed.t.Helper()
	seed.exec(`INSERT INTO transport_fulfillment.transport_handover
		(tenant_id, object_ref, scope_ref, handover_version, released_by, received_by, verdict, releasing_evidence, receiving_evidence,
		 rule_ref, judged_at, content_digest, recorded_at, releasing_node, receiving_node, onward_node, gate_reading, gate_reading_detail)
		VALUES ($1, $2, $3, 'V1', 'SYN-NODE-A', $4, 'HANDED_OVER', 'E1', 'E2', 'R', $5, 'D', $5, 'SYN-NODE-A',
		        NULLIF($6, ''), NULLIF($7, ''), 'NOT_GUARDED', '{"stop":"NOT_GUARDED","finding":null}')`,
		pagedTenant, object, scope, receivedBy, at, receivingNode, onward)
}

func (seed stalledSeed) enter(object, segment string, at time.Time) {
	seed.t.Helper()
	seed.exec(`INSERT INTO transport_fulfillment.actual_fulfillment_segment (tenant_id, segment_ref, recorded_at) VALUES ($1, $2, $3)`,
		pagedTenant, segment, at)
	seed.exec(`INSERT INTO transport_fulfillment.fulfillment_participation
		(tenant_id, segment_ref, object_ref, entry_kind, entry_basis, entered_at, recorded_at)
		VALUES ($1, $2, $3, 'TRANSPORT_HANDOVER', 'BASIS-1', $4, $4)`, pagedTenant, segment, object, at)
}

func (seed stalledSeed) tracked(object string, at time.Time) {
	seed.t.Helper()
	seed.exec(`INSERT INTO transport_fulfillment.external_carrier_tracking_fact
		(tenant_id, fact_ref, version, source_ref, credential_ref, object_ref, status_ref, occurred_at, received_at, effective_basis,
		 version_origin, recorded_at)
		VALUES ($1, $2, 'V1', 'SYN-SRC', 'SYN-CRED', $3, 'IN_TRANSIT', $4, $4, 'PENDING', 'MATERIAL', $4)`,
		pagedTenant, "FACT-"+object, object, at)
}

func (seed stalledSeed) task(task, state string, windowTo time.Time, objects ...string) {
	seed.t.Helper()
	var basis *string
	var closed *time.Time
	if state != "OPEN" {
		word := "CLOSED-BY-TEST"
		basis, closed = &word, &windowTo
	}
	seed.exec(`INSERT INTO transport_fulfillment.dispatch_task
		(tenant_id, task_ref, kind, place_ref, window_from, window_to, conditions_ref, opened_at, state, closure_basis, closed_at, recorded_at)
		VALUES ($1, $2, 'DELIVERY', 'SYN-PLACE', $3, $4, 'SYN-COND', $5, $6, $7, $8, $5)`,
		pagedTenant, task, windowTo.Add(-4*time.Hour), windowTo, windowTo.Add(-24*time.Hour), state, basis, closed)
	for _, object := range objects {
		seed.exec(`INSERT INTO transport_fulfillment.dispatch_task_object (tenant_id, task_ref, object_ref, recorded_at) VALUES ($1, $2, $3, $4)`,
			pagedTenant, task, object, windowTo.Add(-24*time.Hour))
	}
}

func (seed stalledSeed) attempted(attempt, task, object, outcome string, at time.Time) {
	seed.t.Helper()
	seed.exec(`INSERT INTO transport_fulfillment.delivery_attempt
		(tenant_id, attempt_ref, task_ref, executed_by, place_ref, planned_from, planned_to, arrived_at, evidence_ref, objects, recorded_at)
		VALUES ($1, $2, $3, 'SYN-CARRIER-LM', 'SYN-PLACE', $4, $5, $4, 'SYN-EVIDENCE', jsonb_build_array($6::text), $4)`,
		pagedTenant, attempt, task, at, at.Add(time.Hour), object)
	seed.exec(`INSERT INTO transport_fulfillment.delivery_attempt_result (tenant_id, attempt_ref, object_ref, outcome, basis, occurred_at)
		VALUES ($1, $2, $3, $4, 'SYN-BASIS', $5)`, pagedTenant, attempt, object, outcome, at)
}

func (seed stalledSeed) pending(object string, answeredAt time.Time, missing ...string) {
	seed.t.Helper()
	seed.exec(`INSERT INTO transport_fulfillment.delivery_dispatch_pending
		(tenant_id, segment_ref, object_ref, entry_basis, missing, first_answered_at, last_answered_at, last_asked_at, state)
		VALUES ($1, $2, $3, 'BASIS-1', $4, $5, $5, $5, 'PENDING')`, pagedTenant, "SEG-"+object, object, missing, answeredAt)
}

func (seed stalledSeed) signed(object string, at time.Time) {
	seed.t.Helper()
	seed.exec(`INSERT INTO transport_fulfillment.effective_delivery
		(tenant_id, object_ref, attempt_ref, delivery_version, place_ref, method_ref, recipient_ref, proof_ref, occurred_at, content_digest,
		 is_current, gate_reading, gate_reading_detail)
		VALUES ($1, $2, $3, 'V1', 'SYN-PLACE', 'M', 'R', 'POD', $4, 'D', true, 'NOT_GUARDED', '{"node":null,"stop":"NOT_GUARDED","finding":null}')`,
		pagedTenant, object, "ATT-"+object, at)
}

func stalledCutoffs() ports.StalledObjectCutoffs {
	return ports.StalledObjectCutoffs{Now: stalledNow, SilentBefore: stalledNow.Add(-72 * time.Hour)}
}

func TestStalledObjectsNameWhyEachStoppedAndSkipTheOnesStillMoving(t *testing.T) {
	stores := newSegmentCatalogueStores(t)
	seed := stalledSeed{t: t, pool: stores.pool}
	day := 24 * time.Hour
	ago := func(days int) time.Time { return stalledNow.Add(-time.Duration(days) * day) }

	seed.handedOver("SYN-SILENT", "SYN-CARRIER-LH", "SYN-NODE-B", ago(9))
	seed.handedOver("SYN-TRACKED-OLD", "SYN-CARRIER-LH", "SYN-NODE-B", ago(10))
	seed.tracked("SYN-TRACKED-OLD", ago(4))
	seed.handedOver("SYN-UNFORMED", "SYN-CARRIER-LM", "", ago(8))
	seed.pending("SYN-UNFORMED", ago(8).Add(time.Minute), "DELIVERY_WINDOW")
	seed.handedOver("SYN-LATE", "SYN-CARRIER-LM", "", ago(7))
	seed.task("TASK-LATE", "OPEN", ago(6), "SYN-LATE", "SYN-SIGNED")
	seed.attempted("ATT-LATE", "TASK-LATE", "SYN-LATE", "NO_ONE_TO_RECEIVE", ago(6).Add(-time.Hour))

	// 还在动的、已经收尾的，一件都不列。
	seed.handedOver("SYN-FRESH", "SYN-CARRIER-LH", "SYN-NODE-B", ago(1))
	seed.handedOver("SYN-TRACKED-NEW", "SYN-CARRIER-LH", "SYN-NODE-B", ago(9))
	seed.tracked("SYN-TRACKED-NEW", ago(1))
	seed.handedOver("SYN-SIGNED", "SYN-CARRIER-LM", "", ago(9))
	seed.signed("SYN-SIGNED", ago(8))
	seed.handedOver("SYN-REPLANNED", "SYN-CARRIER-LM", "", ago(9))
	seed.task("TASK-REPLANNED-1", "OPEN", ago(5), "SYN-REPLANNED")
	seed.task("TASK-REPLANNED-2", "OPEN", stalledNow.Add(day), "SYN-REPLANNED")
	// 接收方就是接收网点：货到站了，由网点管。
	seed.handover("SYN-AT-NODE", "SCOPE-AT-NODE", "SYN-NODE-B", "SYN-NODE-B", "", ago(9))
	seed.enter("SYN-AT-NODE", "SEG-AT-NODE", ago(9))
	// 离了场的参与不算在承运商手里。
	seed.handedOver("SYN-LEFT", "SYN-CARRIER-LH", "SYN-NODE-B", ago(9))
	seed.exec(`UPDATE transport_fulfillment.fulfillment_participation
		SET end_kind = 'NEXT_HANDOVER', end_basis = 'NEXT', ended_at = entered_at + interval '1 day', end_recorded_at = entered_at + interval '1 day'
		WHERE object_ref = 'SYN-LEFT'`)

	tenant := deliveryValue(t, domain.NewTenantID, pagedTenant)
	rows, err := rowsOf(stores.catalogue.ListStalledObjects(t.Context(), tenant, customerscope.All(), stalledCutoffs(), 50, firstPage(t, ports.StalledObjectPages)))
	if err != nil {
		t.Fatal(err)
	}
	want := []ports.StalledObjectRow{
		{Kind: ports.StalledWithoutNews, Object: "SYN-SILENT", Segment: "SEG-SYN-SILENT", Carrier: "SYN-CARRIER-LH", OnwardNode: "SYN-NODE-B", Since: ago(9)},
		{Kind: ports.StalledDeliveryTaskUnformed, Object: "SYN-UNFORMED", Segment: "SEG-SYN-UNFORMED", Carrier: "SYN-CARRIER-LM",
			Since: ago(8).Add(time.Minute), Missing: []string{"DELIVERY_WINDOW"}},
		{Kind: ports.StalledPastDeliveryWindow, Object: "SYN-LATE", Task: "TASK-LATE", Place: "SYN-PLACE", Carrier: "SYN-CARRIER-LM",
			Since: ago(6), LastOutcome: "NO_ONE_TO_RECEIVE", LastAttemptAt: ago(6).Add(-time.Hour)},
		{Kind: ports.StalledWithoutNews, Object: "SYN-TRACKED-OLD", Segment: "SEG-SYN-TRACKED-OLD", Carrier: "SYN-CARRIER-LH", OnwardNode: "SYN-NODE-B", Since: ago(4)},
	}
	if len(rows) != len(want) {
		t.Fatalf("列了 %d 件，应为 %d：%+v", len(rows), len(want), rows)
	}
	for index, row := range rows {
		if len(row.Missing) == 0 {
			row.Missing = nil
		}
		if !reflect.DeepEqual(row, want[index]) {
			t.Errorf("第 %d 行 = %+v，应为 %+v", index, row, want[index])
		}
	}

	late, err := rowsOf(stores.catalogue.ListStalledObjects(t.Context(), tenant, customerscope.All(), stalledCutoffs(), 50,
		segmentQuery(t, ports.StalledObjectPages, url.Values{"kind": {ports.StalledPastDeliveryWindow}})))
	if err != nil || len(late) != 1 || late[0].Object != "SYN-LATE" {
		t.Fatalf("按停法筛：%+v / %v", late, err)
	}
	other, err := rowsOf(stores.catalogue.ListStalledObjects(t.Context(), deliveryValue(t, domain.NewTenantID, "SYN-TENANT-OTHER"),
		customerscope.All(), stalledCutoffs(), 50, firstPage(t, ports.StalledObjectPages)))
	if err != nil || len(other) != 0 {
		t.Fatalf("他租户一件都不该看见：%+v / %v", other, err)
	}

	// 签收撤销之后，货又停着了。
	seed.exec(`UPDATE transport_fulfillment.effective_delivery SET revoked_at = $1, revocation_reason = '签错', revocation_original_ref = 'O',
		revoked_by = 'SYN-OPERATOR', revocation_recorded_at = $1 WHERE object_ref = 'SYN-SIGNED'`, ago(1))
	again, err := rowsOf(stores.catalogue.ListStalledObjects(t.Context(), tenant, customerscope.All(), stalledCutoffs(), 50, firstPage(t, ports.StalledObjectPages)))
	if err != nil || len(again) != len(want)+1 {
		t.Fatalf("撤销签收之后要重新列出：%+v / %v", again, err)
	}
}

// 派送任务没有人收尾、待形成的行要等重问才作罢：货退回、转给别家之后，旧的那两样不能再拿来说这件货。
func TestStalledObjectsForgetTheLegBeforeTheLastHandover(t *testing.T) {
	stores := newSegmentCatalogueStores(t)
	seed := stalledSeed{t: t, pool: stores.pool}
	day := 24 * time.Hour
	ago := func(days int) time.Time { return stalledNow.Add(-time.Duration(days) * day) }
	left := func(segment string, kind string, at time.Time) {
		seed.exec(`UPDATE transport_fulfillment.fulfillment_participation
			SET end_kind = $2, end_basis = 'ENDED', ended_at = $3, end_recorded_at = $3,
			    terminated_by = CASE WHEN $2 = 'CONTROL_TERMINATED' THEN 'SYN-OPERATOR' END
			WHERE segment_ref = $1`, segment, kind, at)
	}

	// 头一家没投成，转给第二家，第二家的派送任务缺窗口：只说后一件事。
	seed.handover("SYN-REROUTED", "SCOPE-1", "SYN-CARRIER-X", "", "", ago(12))
	seed.enter("SYN-REROUTED", "SEG-X", ago(12))
	seed.task("TASK-X", "OPEN", ago(11), "SYN-REROUTED")
	seed.attempted("ATT-X", "TASK-X", "SYN-REROUTED", "NO_ONE_TO_RECEIVE", ago(11).Add(-time.Hour))
	left("SEG-X", "NEXT_HANDOVER", ago(9))
	seed.handover("SYN-REROUTED", "SCOPE-2", "SYN-CARRIER-Y", "", "", ago(9))
	seed.enter("SYN-REROUTED", "SEG-SYN-REROUTED", ago(9))
	seed.pending("SYN-REROUTED", ago(9).Add(time.Minute), "DELIVERY_WINDOW")

	// 缺地址没形成任务，承运商把货交回了网点：那一段的事已经了了。
	seed.handedOver("SYN-GIVEN-BACK", "SYN-CARRIER-X", "", ago(9))
	seed.pending("SYN-GIVEN-BACK", ago(9).Add(time.Minute), "DELIVERY_PLACE")
	left("SEG-SYN-GIVEN-BACK", "NEXT_HANDOVER", ago(8))
	seed.handover("SYN-GIVEN-BACK", "SCOPE-BACK", "SYN-NODE-B", "SYN-NODE-B", "", ago(8))

	// 拒收后走回程，回程承运商三天没有动静：旧任务不挡这一条。
	seed.handover("SYN-RETURNING", "SCOPE-1", "SYN-CARRIER-X", "", "", ago(12))
	seed.enter("SYN-RETURNING", "SEG-RETURNING-1", ago(12))
	seed.task("TASK-RETURNING", "OPEN", ago(11), "SYN-RETURNING")
	left("SEG-RETURNING-1", "NEXT_HANDOVER", ago(8))
	seed.handover("SYN-RETURNING", "SCOPE-2", "SYN-CARRIER-R", "", "SYN-NODE-B", ago(8))
	seed.enter("SYN-RETURNING", "SEG-RETURNING-2", ago(8))

	// 控制终止了的，没有下一次派送。
	seed.handedOver("SYN-TERMINATED", "SYN-CARRIER-X", "", ago(9))
	seed.task("TASK-TERMINATED", "OPEN", ago(8), "SYN-TERMINATED")
	left("SEG-SYN-TERMINATED", "CONTROL_TERMINATED", ago(7))

	// 先开任务、后交货，窗口还没到就交的：任务说的就是这一程。
	seed.task("TASK-AHEAD", "OPEN", ago(6), "SYN-AHEAD")
	seed.handedOver("SYN-AHEAD", "SYN-CARRIER-X", "", ago(6).Add(-2*time.Hour))
	// 交货时窗口已经过了，任务是交货之后才形成的：也是这一程。
	seed.handedOver("SYN-AFTER", "SYN-CARRIER-X", "", ago(6).Add(-23*time.Hour))
	seed.task("TASK-AFTER", "OPEN", ago(5), "SYN-AFTER")
	seed.exec(`UPDATE transport_fulfillment.dispatch_task SET window_from = $1, window_to = $2 WHERE task_ref = 'TASK-AFTER'`,
		ago(8), ago(7).Add(-time.Hour))

	rows, err := rowsOf(stores.catalogue.ListStalledObjects(t.Context(), deliveryValue(t, domain.NewTenantID, pagedTenant), customerscope.All(),
		stalledCutoffs(), 50, firstPage(t, ports.StalledObjectPages)))
	if err != nil {
		t.Fatal(err)
	}
	got := map[string][]string{}
	for _, row := range rows {
		got[row.Object] = append(got[row.Object], row.Kind+" "+row.Carrier)
	}
	want := map[string][]string{
		"SYN-REROUTED":  {ports.StalledDeliveryTaskUnformed + " SYN-CARRIER-Y"},
		"SYN-RETURNING": {ports.StalledWithoutNews + " SYN-CARRIER-R"},
		"SYN-AHEAD":     {ports.StalledPastDeliveryWindow + " SYN-CARRIER-X"},
		"SYN-AFTER":     {ports.StalledPastDeliveryWindow + " SYN-CARRIER-X"},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("清单 = %v，应为 %v", got, want)
	}
}

func TestStalledObjectsPageWithoutRepeatsOrGaps(t *testing.T) {
	stores := newSegmentCatalogueStores(t)
	seed := stalledSeed{t: t, pool: stores.pool}
	for index := range 7 {
		// 停住的时刻两两相同：同刻靠行标识分先后，翻页不能重也不能漏。
		seed.handedOver(fmt.Sprintf("SYN-PAGED-%d", index), "SYN-CARRIER-LH", "SYN-NODE-B", stalledNow.Add(-time.Duration(200-index/2)*time.Hour))
	}
	tenant := deliveryValue(t, domain.NewTenantID, pagedTenant)
	seen := map[string]bool{}
	values := url.Values{}
	for range 5 {
		query, err := ports.StalledObjectPages.Decode(values)
		if err != nil {
			t.Fatal(err)
		}
		page, err := stores.catalogue.ListStalledObjects(t.Context(), tenant, customerscope.All(), stalledCutoffs(), 3, query)
		if err != nil {
			t.Fatal(err)
		}
		for _, row := range page.Rows {
			if seen[row.Object] {
				t.Fatalf("%s 翻页时列了两次", row.Object)
			}
			seen[row.Object] = true
		}
		body := page.Page(3)
		if body.Total == nil || *body.Total != 7 {
			t.Fatalf("总数 = %v", body.Total)
		}
		if body.Next == nil {
			break
		}
		values.Set("after", *body.Next)
	}
	if len(seen) != 7 {
		t.Fatalf("翻完列了 %d 件，应为 7", len(seen))
	}
}
