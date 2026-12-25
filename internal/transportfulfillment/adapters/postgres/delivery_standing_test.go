package postgres_test

import (
	"fmt"
	"net/url"
	"reflect"
	"strings"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
	adapter "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// deliveryStandingRig 按「第几分钟发生了什么」给一件货摆出派送的来龙去脉，夹具全为 SYN- 合成值（S 级）。
type deliveryStandingRig struct {
	t       *testing.T
	exec    func(statement string, args ...any)
	reviews *adapter.ReviewCatalogue
	tenant  domain.TenantID
	// handovers 只给交接单对范围汇总用。
	handovers *adapter.TransportHandovers
}

var standingAt = time.Date(2026, 8, 20, 2, 0, 0, 0, time.UTC)

func minute(offset int) time.Time { return standingAt.Add(time.Duration(offset) * time.Minute) }

func newDeliveryStandingRig(t *testing.T) deliveryStandingRig {
	t.Helper()
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatal(err)
	}
	reviews, err := adapter.NewReviewCatalogue(db)
	if err != nil {
		t.Fatal(err)
	}
	handovers, err := adapter.NewTransportHandovers(db)
	if err != nil {
		t.Fatal(err)
	}
	return deliveryStandingRig{t: t, reviews: reviews, handovers: handovers, tenant: deliveryValue(t, domain.NewTenantID, "SYN-T1"),
		exec: func(statement string, args ...any) {
			t.Helper()
			if _, err := pool.Exec(t.Context(), statement, args...); err != nil {
				t.Fatalf("播种：%v\n%s", err, statement)
			}
		}}
}

// enters 让货进一个末端派送段。endKind 为空即还在段上。
func (rig deliveryStandingRig) enters(object, segment string, at int, endKind string, endAt int) {
	rig.exec(`INSERT INTO transport_fulfillment.actual_fulfillment_segment (tenant_id, segment_ref, closed, recorded_at, service_action)
		VALUES ('SYN-T1', $1, false, $2, 'FINAL_DELIVERY') ON CONFLICT DO NOTHING`, segment, minute(at))
	var kind, basis *string
	var ended *time.Time
	if endKind != "" {
		reason, moment := "SYN-END-"+object, minute(endAt)
		kind, basis, ended = &endKind, &reason, &moment
	}
	rig.exec(`INSERT INTO transport_fulfillment.fulfillment_participation
		(tenant_id, segment_ref, object_ref, entry_kind, entry_basis, entered_at, end_kind, end_basis, ended_at, recorded_at)
		VALUES ('SYN-T1', $1, $2, 'TRANSPORT_HANDOVER', 'SYN-HANDOVER-1', $3, $4, $5, $6, $3)`, segment, object, minute(at), kind, basis, ended)
}

func (rig deliveryStandingRig) voids(object, segment string, at int) {
	rig.exec(`INSERT INTO transport_fulfillment.fulfillment_participation
		(tenant_id, segment_ref, object_ref, entry_kind, entry_basis, entered_at, supersedes_entry_basis, voided, recorded_at)
		SELECT tenant_id, segment_ref, object_ref, entry_kind, 'SYN-HANDOVER-2', entered_at, entry_basis, true, $3
		  FROM transport_fulfillment.fulfillment_participation WHERE segment_ref = $1 AND object_ref = $2`, segment, object, minute(at))
}

func (rig deliveryStandingRig) pends(object, segment string, at int) {
	rig.exec(`INSERT INTO transport_fulfillment.delivery_dispatch_pending
		(tenant_id, segment_ref, object_ref, entry_basis, missing, first_answered_at, last_answered_at, last_asked_at, state)
		VALUES ('SYN-T1', $1, $2, 'SYN-HANDOVER-1', '{DELIVERY_WINDOW}', $3, $3, $3, 'PENDING')`, segment, object, minute(at))
}

func (rig deliveryStandingRig) opensTask(object, task string, at int) {
	rig.exec(`INSERT INTO transport_fulfillment.dispatch_task
		(tenant_id, task_ref, kind, place_ref, window_from, window_to, conditions_ref, opened_at, reschedules, state, recorded_at)
		VALUES ('SYN-T1', $1, 'DELIVERY', 'SYN-PLACE-1', $2, $3, 'SYN-COND-1', $2, 0, 'OPEN', $2)`, task, minute(at), minute(at+240))
	rig.exec(`INSERT INTO transport_fulfillment.dispatch_task_object (tenant_id, task_ref, object_ref, recorded_at) VALUES ('SYN-T1', $1, $2, $3)`,
		task, object, minute(at))
}

func (rig deliveryStandingRig) attempts(object, task, attempt, outcome string, at int) {
	rig.exec(`INSERT INTO transport_fulfillment.delivery_attempt
		(tenant_id, attempt_ref, task_ref, executed_by, place_ref, planned_from, planned_to, arrived_at, evidence_ref, objects, recorded_at)
		VALUES ('SYN-T1', $1, $2, 'SYN-COURIER-1', 'SYN-PLACE-1', $3, $4, $3, 'SYN-EVIDENCE-1', to_jsonb(ARRAY[$5::text]), $3)`,
		attempt, task, minute(at), minute(at+60), object)
	var basis, source *string
	if outcome != "DELIVERED" {
		reason := "SYN-REASON-" + attempt
		basis = &reason
	}
	if outcome == "PENDING_CONFIRMATION" {
		seen := "SYN-SOURCE-1"
		source = &seen
	}
	rig.exec(`INSERT INTO transport_fulfillment.delivery_attempt_result (tenant_id, attempt_ref, object_ref, outcome, basis, occurred_at, source_ref)
		VALUES ('SYN-T1', $1, $2, $3, $4, $5, $6)`, attempt, object, outcome, basis, minute(at), source)
}

func (rig deliveryStandingRig) confirms(object, attempt, outcome string, at int) {
	rig.exec(`INSERT INTO transport_fulfillment.delivery_attempt_result_correction
		(tenant_id, attempt_ref, object_ref, corrects_outcome, outcome, source_ref, occurred_at, corrected_at, decided_by, recorded_at)
		VALUES ('SYN-T1', $1, $2, 'PENDING_CONFIRMATION', $3, 'SYN-SOURCE-2', $4, $4, 'SYN-OPERATOR-1', $4)`, attempt, object, outcome, minute(at))
}

func (rig deliveryStandingRig) signs(object, attempt string, at, revokedAt int) {
	rig.exec(`INSERT INTO transport_fulfillment.effective_delivery
		(tenant_id, object_ref, attempt_ref, delivery_version, place_ref, method_ref, recipient_ref, proof_ref, occurred_at, content_digest,
		 is_current, recorded_at, gate_reading, gate_reading_detail)
		VALUES ('SYN-T1', $1, $2, 'SYN-DRV-1', 'SYN-PLACE-1', 'SYN-METHOD-1', 'SYN-RECIPIENT-1', 'SYN-POD-1', $3, 'SYN-D', true, $3, 'UNDECIDED', $4)`,
		object, attempt, minute(at), `{"node":null,"stop":"RELEASING_NODE_NOT_DECLARED","finding":null}`)
	if revokedAt > 0 {
		rig.exec(`UPDATE transport_fulfillment.effective_delivery SET revoked_at = $3, revocation_reason = 'SYN-WRONG-DOOR',
			revocation_original_ref = 'SYN-LETTER-1', revoked_by = 'SYN-OPERATOR-1', revocation_recorded_at = $3
			WHERE object_ref = $1 AND attempt_ref = $2`, object, attempt, minute(revokedAt))
	}
}

func (rig deliveryStandingRig) list(values url.Values) ([]ports.DeliveryStandingRow, map[string]int64) {
	rig.t.Helper()
	page, err := rig.reviews.ListDeliveryStandings(rig.t.Context(), rig.tenant, customerscope.All(), 50, pageQuery(rig.t, ports.DeliveryStandingPages, values))
	if err != nil {
		rig.t.Fatal(err)
	}
	if int(page.Total) != len(page.Rows) {
		rig.t.Fatalf("总数 %d，列出 %d 件", page.Total, len(page.Rows))
	}
	counts := map[string]int64{}
	for _, entry := range page.Facets["nextStep"] {
		counts[entry.Value] = entry.Count
	}
	return page.Rows, counts
}

// signedTwice 摆一件先后由两家签收过的货：头一家的签收没撤，第二家的撤了。
func signedTwice(rig deliveryStandingRig, object string) {
	rig.enters(object, "SEG-1-"+object, 1, "EFFECTIVE_DELIVERY", 30)
	rig.opensTask(object, "TASK-1-"+object, 9)
	rig.attempts(object, "TASK-1-"+object, "ATT-1-"+object, "DELIVERED", 30)
	rig.signs(object, "ATT-1-"+object, 30, 0)
	rig.enters(object, "SEG-2-"+object, 40, "EFFECTIVE_DELIVERY", 60)
	rig.opensTask(object, "TASK-2-"+object, 45)
	rig.attempts(object, "TASK-2-"+object, "ATT-2-"+object, "DELIVERED", 60)
	rig.signs(object, "ATT-2-"+object, 60, 65)
}

// Covers: 一件要派送的货轮到哪一步，按它此刻的派送段、待形成册、任务、最近一次派送与签收判。
func TestADeliveryStandsAtTheStepItsRecordsLeaveItAgainstARealDatabase(t *testing.T) {
	rig := newDeliveryStandingRig(t)
	for object, test := range map[string]struct {
		step    ports.DeliveryNextStep
		waiting int
		left    string
		arrange func(object string)
	}{
		"SYN-P-PENDING": {ports.DeliveryOpenTask, 5, "", func(object string) {
			rig.enters(object, "SEG-"+object, 1, "", 0)
			rig.pends(object, "SEG-"+object, 5)
		}},
		"SYN-P-NO-TASK": {ports.DeliveryOpenTask, 1, "", func(object string) { rig.enters(object, "SEG-"+object, 1, "", 0) }},
		"SYN-P-TASK":    {ports.DeliveryRecordResult, 9, "", func(object string) { rig.opensTask(object, "TASK-"+object, 9) }},
		"SYN-P-UNSURE": {ports.DeliveryConfirmResult, 20, "", func(object string) {
			rig.opensTask(object, "TASK-"+object, 9)
			rig.attempts(object, "TASK-"+object, "ATT-"+object, "PENDING_CONFIRMATION", 20)
		}},
		"SYN-P-CONFIRMED": {ports.DeliverySign, 25, "", func(object string) {
			rig.opensTask(object, "TASK-"+object, 9)
			rig.attempts(object, "TASK-"+object, "ATT-"+object, "PENDING_CONFIRMATION", 20)
			rig.confirms(object, "ATT-"+object, "DELIVERED", 25)
		}},
		"SYN-P-NOBODY": {ports.DeliveryRedeliver, 20, "", func(object string) {
			rig.enters(object, "SEG-"+object, 1, "", 0)
			rig.opensTask(object, "TASK-"+object, 9)
			rig.attempts(object, "TASK-"+object, "ATT-"+object, "NO_ONE_TO_RECEIVE", 20)
		}},
		"SYN-P-SIGNED": {ports.DeliveryNone, 30, "", func(object string) {
			rig.enters(object, "SEG-"+object, 1, "EFFECTIVE_DELIVERY", 30)
			rig.opensTask(object, "TASK-"+object, 9)
			rig.attempts(object, "TASK-"+object, "ATT-"+object, "DELIVERED", 30)
			rig.signs(object, "ATT-"+object, 30, 0)
		}},
		// 签收撤销之后那一次派送上登不了第二份签收，要再派一次。
		"SYN-P-REVOKED": {ports.DeliveryRedeliver, 50, "", func(object string) {
			rig.enters(object, "SEG-"+object, 1, "EFFECTIVE_DELIVERY", 30)
			rig.opensTask(object, "TASK-"+object, 9)
			rig.attempts(object, "TASK-"+object, "ATT-"+object, "DELIVERED", 30)
			rig.signs(object, "ATT-"+object, 30, 50)
		}},
		// 没派到，改派了一项新任务：旧任务上的结果不再说明这一回。
		"SYN-P-REASSIGNED": {ports.DeliveryRecordResult, 40, "", func(object string) {
			rig.opensTask(object, "TASK-1-"+object, 9)
			rig.attempts(object, "TASK-1-"+object, "ATT-"+object, "WRONG_ADDRESS", 20)
			rig.opensTask(object, "TASK-2-"+object, 40)
		}},
		// 任务补登得比派送晚，结果照样是它的。
		"SYN-P-LATE-TASK": {ports.DeliverySign, 20, "", func(object string) {
			rig.opensTask(object, "TASK-"+object, 60)
			rig.attempts(object, "TASK-"+object, "ATT-"+object, "DELIVERED", 20)
		}},
		"SYN-P-RETURNED": {ports.DeliveryNone, 45, "NEXT_HANDOVER", func(object string) {
			rig.enters(object, "SEG-"+object, 1, "NEXT_HANDOVER", 45)
			rig.opensTask(object, "TASK-"+object, 9)
			rig.attempts(object, "TASK-"+object, "ATT-"+object, "REFUSED", 20)
		}},
		"SYN-P-VOIDED": {ports.DeliveryNone, 35, "VOIDED", func(object string) {
			rig.enters(object, "SEG-"+object, 1, "", 0)
			rig.voids(object, "SEG-"+object, 35)
		}},
		// 签收之后又进了派送段（退回来重新派）：重新等派送任务。
		"SYN-P-AGAIN": {ports.DeliveryOpenTask, 80, "", func(object string) {
			rig.enters(object, "SEG-1-"+object, 1, "EFFECTIVE_DELIVERY", 30)
			rig.opensTask(object, "TASK-"+object, 9)
			rig.attempts(object, "TASK-"+object, "ATT-"+object, "DELIVERED", 30)
			rig.signs(object, "ATT-"+object, 30, 0)
			rig.enters(object, "SEG-2-"+object, 70, "", 0)
			rig.pends(object, "SEG-2-"+object, 80)
		}},
		// 交回去了，系统还没重问，待形成册上那一行还在：不再等人建任务。
		"SYN-P-LEFT-PENDING": {ports.DeliveryNone, 45, "NEXT_HANDOVER", func(object string) {
			rig.enters(object, "SEG-"+object, 1, "NEXT_HANDOVER", 45)
			rig.pends(object, "SEG-"+object, 5)
		}},
		// 上一家没派到、转给了下一家：上一家的任务不替下一家作数。
		"SYN-P-PASSED-ON": {ports.DeliveryOpenTask, 40, "", func(object string) {
			rig.enters(object, "SEG-1-"+object, 1, "NEXT_HANDOVER", 40)
			rig.opensTask(object, "TASK-"+object, 9)
			rig.attempts(object, "TASK-"+object, "ATT-"+object, "NO_ONE_TO_RECEIVE", 20)
			rig.enters(object, "SEG-2-"+object, 40, "", 0)
		}},
		// 上一家的签收没撤就转给了下一家：上一家的妥投不等着登签收。
		"SYN-P-SIGNED-THEN-MOVED": {ports.DeliveryOpenTask, 40, "", func(object string) {
			rig.enters(object, "SEG-1-"+object, 1, "EFFECTIVE_DELIVERY", 30)
			rig.opensTask(object, "TASK-1-"+object, 9)
			rig.attempts(object, "TASK-1-"+object, "ATT-1-"+object, "DELIVERED", 30)
			rig.signs(object, "ATT-1-"+object, 30, 0)
			rig.enters(object, "SEG-2-"+object, 40, "", 0)
		}},
		// 下一家的签收撤了：说的是下一家的，不拿上一家没撤的那份当签收了。
		"SYN-P-SECOND-REVOKED": {ports.DeliveryRedeliver, 65, "", func(object string) { signedTwice(rig, object) }},
		"SYN-P-THIRD": {ports.DeliveryOpenTask, 70, "", func(object string) {
			signedTwice(rig, object)
			rig.enters(object, "SEG-3-"+object, 70, "", 0)
		}},
	} {
		test.arrange(object)
		rows, _ := rig.list(url.Values{"object": {object}})
		if len(rows) != 1 {
			t.Fatalf("%s 列出 %d 行", object, len(rows))
		}
		row, left := rows[0], ""
		if row.Left != nil {
			left = row.Left.Kind
		}
		if row.NextStep != test.step || !row.WaitingSince.Equal(minute(test.waiting)) || left != test.left {
			t.Errorf("%s = %s（自第 %.0f 分钟，离开 %q），应为 %s（自第 %d 分钟，离开 %q）",
				object, row.NextStep, row.WaitingSince.Sub(standingAt).Minutes(), left, test.step, test.waiting, test.left)
		}
	}
	rows, counts := rig.list(url.Values{"nextStep": {"REDELIVER"}})
	if len(rows) != 3 || counts["REDELIVER"] != 3 || counts["OPEN_TASK"] != 6 || counts["NONE"] != 4 {
		t.Errorf("要再派的 %d 件，分面 %v", len(rows), counts)
	}
	if rows, _ := rig.list(url.Values{"q": {"syn-p-uns"}, "object": {"SYN-P-SIGNED"}}); len(rows) != 2 {
		t.Errorf("检索词与点名的包裹应取并，得 %d 件", len(rows))
	}
}

// Covers: 一行带着的任务、派送、签收与留痕原样；定下来的结果说清是谁凭什么定的；租户之间互不相见。
func TestADeliveryStandingCarriesTheLatestOfEachRecordAgainstARealDatabase(t *testing.T) {
	rig := newDeliveryStandingRig(t)
	const object = "SYN-P-1"
	rig.enters(object, "SYN-SEG-1", 1, "", 0)
	rig.exec(`INSERT INTO transport_fulfillment.actual_carrier_judgment (tenant_id, segment_ref, segment_established_at, recorded_at)
		VALUES ('SYN-T1', 'SYN-SEG-1', $1, $1)`, minute(1))
	rig.exec(`INSERT INTO transport_fulfillment.actual_carrier_judgment_version
		(tenant_id, segment_ref, sequence_no, pending_reason, business_time, formed_at, recorded_at)
		VALUES ('SYN-T1', 'SYN-SEG-1', 1, 'NO_QUALIFIED_EVIDENCE', $1, $1, $1)`, minute(1))
	rig.opensTask(object, "SYN-TASK-1", 9)
	rig.attempts(object, "SYN-TASK-1", "SYN-ATT-1", "NO_ONE_TO_RECEIVE", 20)
	rig.attempts(object, "SYN-TASK-1", "SYN-ATT-2", "PENDING_CONFIRMATION", 40)
	rig.confirms(object, "SYN-ATT-2", "DELIVERED", 45)
	rig.signs(object, "SYN-ATT-2", 40, 0)
	rig.exec(`INSERT INTO transport_fulfillment.delivery_attempt_manual_entry (tenant_id, attempt_ref, entered_by, original_ref, entered_at)
		VALUES ('SYN-T1', 'SYN-ATT-2', 'SYN-OPERATOR-2', 'SYN-SHEET-1', $1)`, minute(41))
	rig.exec(`INSERT INTO transport_fulfillment.dispatch_task_object (tenant_id, task_ref, object_ref, recorded_at)
		SELECT 'SYN-T1', 'SYN-TASK-1', 'SYN-P-2', $1`, minute(9))
	rig.exec(`INSERT INTO transport_fulfillment.delivery_dispatch_pending
		(tenant_id, segment_ref, object_ref, entry_basis, missing, first_answered_at, last_answered_at, last_asked_at, state)
		VALUES ('SYN-T9', 'SYN-SEG-9', 'SYN-P-9', 'SYN-HANDOVER-1', '{DELIVERY_WINDOW}', $1, $1, $1, 'PENDING')`, minute(1))

	rows, _ := rig.list(url.Values{})
	if len(rows) != 2 || rows[0].Object != object || rows[1].Object != "SYN-P-2" {
		t.Fatalf("应当只列本租户的两件、最近有动静的在前：%+v", rows)
	}
	row := rows[0]
	if row.Segment != "SYN-SEG-1" || row.Carrier != "" || row.Attempts != 2 || row.Pending != nil || row.Left != nil {
		t.Errorf("行头走样：%+v", row)
	}
	if row.Task == nil || row.Task.Task != "SYN-TASK-1" || row.Task.State != "OPEN" || !row.Task.WindowTo.Equal(minute(249)) || row.Task.OpenedBy != "" {
		t.Errorf("任务走样：%+v", row.Task)
	}
	confirmed := minute(45)
	want := ports.DeliveryAttemptRow{
		Attempt: "SYN-ATT-2", Task: "SYN-TASK-1", ExecutedBy: "SYN-COURIER-1", Place: "SYN-PLACE-1", PlannedFrom: minute(40), PlannedTo: minute(100),
		ArrivedAt: minute(40), Evidence: "SYN-EVIDENCE-1", Outcome: "DELIVERED", Source: "SYN-SOURCE-2", OccurredAt: minute(45),
		ConfirmedAt: &confirmed, ConfirmedBy: "SYN-OPERATOR-1",
		ManualEntry: &ports.ManualEntryNote{EnteredBy: "SYN-OPERATOR-2", Original: "SYN-SHEET-1", EnteredAt: minute(41)},
	}
	if row.Attempt == nil || !reflect.DeepEqual(*row.Attempt, want) {
		t.Errorf("最近一次派送走样：%+v", row.Attempt)
	}
	if row.Delivery == nil || row.Delivery.Attempt != "SYN-ATT-2" || row.Delivery.Recipient != "SYN-RECIPIENT-1" || row.Delivery.Revocation != nil {
		t.Errorf("签收走样：%+v", row.Delivery)
	}
}

// Covers: 交接单一张一行，件数只数各件当前那一版，与交接范围汇总的口径逐张相同；被更正的旧版不出双方，照样按货搜得到。
func TestAHandoverSheetCountsWhatTheScopeSummaryCountsAgainstARealDatabase(t *testing.T) {
	rig := newDeliveryStandingRig(t)
	hands := func(scope, object, version, verdict, receiver, corrects string, at int) {
		var corrected *string
		var correctedAt *time.Time
		if corrects != "" {
			moment := minute(at)
			corrected, correctedAt = &corrects, &moment
		}
		var releasing, receiving, rule, basis, reading, detail *string
		if verdict == "HANDED_OVER" {
			releasing, receiving, rule = new("SYN-OUT"), new("SYN-IN"), new("SYN-RULE/v1")
			reading, detail = new("UNDECIDED"), new(`{"node":null,"onward":null,"stop":"RELEASING_NODE_NOT_DECLARED","finding":null}`)
		} else {
			basis = new("SYN-BASIS")
		}
		rig.exec(`INSERT INTO transport_fulfillment.transport_handover
			(tenant_id, object_ref, scope_ref, handover_version, released_by, received_by, verdict, releasing_evidence, receiving_evidence,
			 rule_ref, basis_ref, corrects_version, corrected_at, judged_at, content_digest, recorded_at, gate_reading, gate_reading_detail)
			VALUES ('SYN-T1', $1, $2, $3, 'SYN-NODE-1', $4, $5, $6, $7, $8, $9, $10, $11, $12, 'SYN-D', $12, $13, $14)`,
			object, scope, version, receiver, verdict, releasing, receiving, rule, basis, corrected, correctedAt, minute(at), reading, detail)
	}
	hands("SYN-SHEET-A", "SYN-P-1", "V1", "HANDED_OVER", "SYN-CARRIER-1", "", 1)
	hands("SYN-SHEET-A", "SYN-P-2", "V1", "HANDED_OVER", "SYN-CARRIER-1", "", 2)
	hands("SYN-SHEET-B", "SYN-P-3", "V1", "PENDING_CONFIRMATION", "SYN-CARRIER-1", "", 3)
	hands("SYN-SHEET-B", "SYN-P-3", "V2", "REFUSED", "SYN-CARRIER-2", "V1", 9)
	hands("SYN-SHEET-B", "SYN-P-4", "V1", "HANDED_OVER", "SYN-CARRIER-2", "", 4)
	hands("SYN-SHEET-C", "SYN-P-5", "V1", "PENDING_CONFIRMATION", "SYN-CARRIER-1", "", 5)
	hands("SYN-SHEET-C", "SYN-P-6", "V1", "REFUSED", "SYN-CARRIER-1", "", 6)

	list := func(values url.Values) []ports.HandoverSheetRow {
		t.Helper()
		page, err := rig.reviews.ListHandoverSheets(t.Context(), rig.tenant, customerscope.All(), 50, pageQuery(t, ports.HandoverSheetPages, values))
		if err != nil {
			t.Fatal(err)
		}
		return page.Rows
	}
	got := []string{}
	for _, row := range list(url.Values{}) {
		records, err := rig.handovers.ListByScope(t.Context(), rig.tenant, customerscope.All(), deliveryValue(t, domain.NewHandoverScopeReference, row.Scope))
		if err != nil {
			t.Fatal(err)
		}
		members := make([]domain.TransportHandover, 0, len(records))
		for _, record := range records {
			members = append(members, record.Handover)
		}
		summary, err := domain.SummarizeHandovers(members)
		if err != nil {
			t.Fatal(err)
		}
		if int(row.HandedOver) != summary.HandedOver() || int(row.Refused) != summary.Refused() || int(row.Pending) != summary.Unconfirmed() ||
			(row.Standing == ports.HandoverSheetHandedOver) != summary.AllHandedOver() {
			t.Errorf("%s 与范围汇总对不上：%+v，汇总 %+v", row.Scope, row, summary)
		}
		got = append(got, fmt.Sprintf("%s %s %d=%d+%d+%d 收 %s", row.Scope, row.Standing, row.Objects, row.HandedOver, row.Refused, row.Pending,
			strings.Join(row.ReceivedBy, "、")))
	}
	want := []string{
		"SYN-SHEET-B REFUSED 2=1+1+0 收 SYN-CARRIER-2",
		"SYN-SHEET-C PENDING_CONFIRMATION 2=0+1+1 收 SYN-CARRIER-1",
		"SYN-SHEET-A HANDED_OVER 2=2+0+0 收 SYN-CARRIER-1",
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("交接单 = %q，应为 %q", got, want)
	}
	if rows := list(url.Values{"q": {"syn-p-3"}}); len(rows) != 1 || rows[0].Scope != "SYN-SHEET-B" {
		t.Errorf("按货搜 = %+v", rows)
	}
	if rows := list(url.Values{"object": {"SYN-P-1", "SYN-P-5", "SYN-P-9"}}); len(rows) != 2 || rows[0].Scope != "SYN-SHEET-C" || rows[1].Scope != "SYN-SHEET-A" {
		t.Errorf("按货点名 = %+v", rows)
	}
	if rows := list(url.Values{"standing": {"HANDED_OVER"}}); len(rows) != 1 || rows[0].Scope != "SYN-SHEET-A" {
		t.Errorf("全部交接了的 = %+v", rows)
	}
	members, err := rig.reviews.ListTransportHandovers(t.Context(), rig.tenant, customerscope.All(), 50,
		pageQuery(t, ports.TransportHandoverPages, url.Values{"scope": {"SYN-SHEET-B"}}))
	if err != nil || members.Total != 3 {
		t.Errorf("一张单的逐件（含被更正的旧版）应有 3 行，得 %d（%v）", members.Total, err)
	}
}

// Covers: 派送段还没认出实际承运商时，照交接单说货交给了谁——只认声明进这一段的交接，更正过的取更正那一版，没有交接单的空着。
func TestADeliveryStandingNamesWhoTheGoodsWereHandedToAgainstARealDatabase(t *testing.T) {
	rig := newDeliveryStandingRig(t)
	hands := func(object, version, receiver, segment, corrects string, at int) {
		var corrected *string
		var correctedAt *time.Time
		if corrects != "" {
			moment := minute(at)
			corrected, correctedAt = &corrects, &moment
		}
		rig.exec(`INSERT INTO transport_fulfillment.transport_handover
			(tenant_id, object_ref, scope_ref, handover_version, released_by, received_by, verdict, releasing_evidence, receiving_evidence,
			 rule_ref, corrects_version, corrected_at, judged_at, content_digest, recorded_at, gate_reading, gate_reading_detail, declared_segment)
			VALUES ('SYN-T1', $1, 'SYN-SHEET-1', $2, 'SYN-NODE-1', $3, 'HANDED_OVER', 'SYN-OUT', 'SYN-IN', 'SYN-RULE/v1', $4, $5, $6, 'SYN-D', $6,
			 'UNDECIDED', '{"node":null,"onward":null,"stop":"RELEASING_NODE_NOT_DECLARED","finding":null}', $7)`,
			object, version, receiver, corrected, correctedAt, minute(at), segment)
	}
	rig.enters("SYN-P-1", "SYN-SEG-1", 1, "", 0)
	hands("SYN-P-1", "V1", "SYN-CARRIER-1", "SYN-SEG-1", "", 1)
	hands("SYN-P-1", "V2", "SYN-CARRIER-2", "SYN-SEG-1", "V1", 1)
	hands("SYN-P-1", "V9", "SYN-CARRIER-9", "SYN-SEG-9", "", 9)
	rig.enters("SYN-P-2", "SYN-SEG-2", 2, "", 0)

	found, _ := rig.list(url.Values{"q": {"SYN-CARRIER-2"}})
	if len(found) != 1 || found[0].Object != "SYN-P-1" {
		t.Fatalf("照交接单上的承运商搜 = %+v", found)
	}
	segments, err := rig.reviews.ListActualFulfillmentSegments(t.Context(), rig.tenant, customerscope.All(), 10,
		pageQuery(t, ports.ActualFulfillmentSegmentPages, url.Values{"q": {"SYN-CARRIER-2"}}))
	if err != nil {
		t.Fatal(err)
	}
	if segments.Total != 1 || segments.Rows[0].Segment != "SYN-SEG-1" || segments.Rows[0].HandedTo != "SYN-CARRIER-2" {
		t.Fatalf("照交接单上的承运商搜段 = %+v", segments.Rows)
	}
	rows, _ := rig.list(url.Values{})
	handedTo := map[string]string{}
	for _, row := range rows {
		handedTo[row.Object] = row.HandedTo
	}
	if len(rows) != 2 || handedTo["SYN-P-1"] != "SYN-CARRIER-2" || handedTo["SYN-P-2"] != "" {
		t.Fatalf("交给了谁 = %v", handedTo)
	}
}
