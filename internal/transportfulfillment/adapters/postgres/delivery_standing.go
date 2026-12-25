package postgres

import (
	"context"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// deliveryStandingListed 是派送状况册的取数来源：一件货一行。末端派送段里的参与、派送待形成、派送任务、派送结果与签收各先按对象取最近的
// 一份，再联起来判轮到哪一步。
//
// 签收了就不再等人，除非货在签收之后又进了派送段。离开了派送段而不是签收走的（转交、控制终止、交接改判失效）也不等人；没有派送段的
// 登记（只建了任务）照任务与结果判。最近一次派送只在它派的就是最近那项任务、或不早于那项任务建成时才作数：改派了新任务以后，旧任务上
// 的结果不再说明这一回。
//
// 一件货先后进过几个派送段的，只有最后一次进段以后的签收与派送算这一回（round_from）：上一家签收了没撤、又转给下一家的，上一家的
// 签收与任务都不能替下一家作数。只进过一次的不设这条线——照纸质单据补登的，派送可能比交接单上的时刻还早。
var deliveryStandingListed = fmt.Sprintf(`WITH participated AS (
	SELECT participation.object_ref, participation.segment_ref, participation.entered_at, participation.ended_at,
	       COALESCE(participation.end_kind, '') AS end_kind, participation.voided, participation.recorded_at,
	       (%[1]s) AS active,
	       min(participation.entered_at) FILTER (WHERE NOT participation.voided) OVER (PARTITION BY participation.object_ref) AS first_entered_at
	  FROM transport_fulfillment.fulfillment_participation AS participation
	  JOIN transport_fulfillment.actual_fulfillment_segment AS segment
	    ON segment.tenant_id = participation.tenant_id AND segment.segment_ref = participation.segment_ref
	 WHERE participation.tenant_id = $1 AND segment.service_action = '%[2]s' AND %[3]s
), entry AS (
	SELECT DISTINCT ON (object_ref) participated.*,
	       CASE WHEN first_entered_at < entered_at THEN entered_at END AS round_from
	  FROM participated
	 ORDER BY object_ref, active DESC, voided, entered_at DESC, segment_ref DESC
), pending AS (
	SELECT DISTINCT ON (pending.object_ref) pending.object_ref, pending.segment_ref, pending.missing, pending.first_answered_at,
	       pending.last_answered_at, pending.last_asked_at
	  FROM transport_fulfillment.delivery_dispatch_pending AS pending
	 WHERE pending.tenant_id = $1 AND %[4]s
	 ORDER BY pending.object_ref, pending.last_answered_at DESC, pending.segment_ref DESC
), task AS (
	SELECT DISTINCT ON (member.object_ref) member.object_ref, task.task_ref, task.state, task.place_ref, task.window_from,
	       task.window_to, task.conditions_ref, task.opened_at, COALESCE(task.opened_by, '') AS opened_by
	  FROM transport_fulfillment.dispatch_task_object AS member
	  JOIN transport_fulfillment.dispatch_task AS task ON task.tenant_id = member.tenant_id AND task.task_ref = member.task_ref
	 WHERE member.tenant_id = $1 AND task.kind = '%[5]s'
	 ORDER BY member.object_ref, task.opened_at DESC, task.recorded_at DESC, task.task_ref DESC
), attempted AS (
	SELECT result.object_ref, attempt.attempt_ref, attempt.task_ref, attempt.executed_by, attempt.place_ref, attempt.planned_from,
	       attempt.planned_to, attempt.arrived_at, attempt.evidence_ref, attempt.recorded_at,
	       COALESCE(correction.outcome, result.outcome) AS outcome,
	       COALESCE(correction.basis, CASE WHEN correction.outcome IS NULL THEN result.basis END, '') AS basis,
	       COALESCE(correction.source_ref, result.source_ref, '') AS source_ref,
	       COALESCE(correction.occurred_at, result.occurred_at) AS occurred_at,
	       correction.corrected_at, COALESCE(correction.decided_by, '') AS decided_by
	  FROM transport_fulfillment.delivery_attempt_result AS result
	  JOIN transport_fulfillment.delivery_attempt AS attempt
	    ON attempt.tenant_id = result.tenant_id AND attempt.attempt_ref = result.attempt_ref
	  LEFT JOIN transport_fulfillment.delivery_attempt_result_correction AS correction
	    ON correction.tenant_id = result.tenant_id AND correction.attempt_ref = result.attempt_ref AND correction.object_ref = result.object_ref
	 WHERE result.tenant_id = $1
), attempt AS (
	SELECT DISTINCT ON (object_ref) attempted.*, count(*) OVER (PARTITION BY object_ref) AS attempts
	  FROM attempted
	 ORDER BY object_ref, arrived_at DESC, recorded_at DESC, attempt_ref DESC
), delivery AS (
	SELECT DISTINCT ON (delivered.object_ref) delivered.*
	  FROM transport_fulfillment.effective_delivery AS delivered
	  LEFT JOIN entry ON entry.object_ref = delivered.object_ref
	 WHERE delivered.tenant_id = $1 AND delivered.is_current AND NOT COALESCE(delivered.occurred_at < entry.round_from, false)
	 ORDER BY delivered.object_ref, (delivered.revoked_at IS NULL) DESC, delivered.occurred_at DESC, delivered.attempt_ref DESC
), concerned AS (
	SELECT object_ref FROM entry
	UNION SELECT object_ref FROM pending
	UNION SELECT object_ref FROM task
	UNION SELECT object_ref FROM attempt
	UNION SELECT object_ref FROM delivery
), judged AS (
	SELECT concerned.object_ref, entry.segment_ref, entry.entered_at, entry.active,
	       CASE WHEN entry.active THEN '' WHEN entry.voided THEN '%[6]s' ELSE entry.end_kind END AS end_kind,
	       CASE WHEN entry.voided THEN entry.recorded_at ELSE entry.ended_at END AS left_at,
	       delivery.object_ref IS NOT NULL AND delivery.revoked_at IS NULL
	           AND NOT COALESCE(entry.active AND entry.entered_at > delivery.occurred_at, false) AS signed,
	       attempt.object_ref IS NOT NULL
	           AND COALESCE(attempt.task_ref = task.task_ref OR attempt.arrived_at >= task.opened_at, true) AS answered,
	       COALESCE(attempt.arrived_at < entry.round_from, false) AS earlier_round,
	       EXISTS (SELECT 1 FROM transport_fulfillment.effective_delivery AS revoked
	                WHERE revoked.tenant_id = $1 AND revoked.object_ref = attempt.object_ref AND revoked.attempt_ref = attempt.attempt_ref
	                  AND revoked.is_current AND revoked.revoked_at IS NOT NULL) AS unsigned
	  FROM concerned
	  LEFT JOIN entry ON entry.object_ref = concerned.object_ref
	  LEFT JOIN task ON task.object_ref = concerned.object_ref
	  LEFT JOIN attempt ON attempt.object_ref = concerned.object_ref
	  LEFT JOIN delivery ON delivery.object_ref = concerned.object_ref
), stepped AS (
	SELECT judged.*,
	       CASE WHEN judged.signed THEN '%[7]s'
	            WHEN pending.object_ref IS NOT NULL THEN '%[8]s'
	            WHEN judged.end_kind IN ('%[6]s', '%[9]s', '%[10]s') AND judged.left_at >= COALESCE(task.opened_at, judged.left_at) THEN '%[7]s'
	            WHEN judged.answered AND judged.earlier_round THEN '%[8]s'
	            WHEN task.object_ref IS NULL AND NOT judged.answered THEN '%[8]s'
	            WHEN NOT judged.answered THEN '%[11]s'
	            WHEN attempt.outcome = '%[12]s' THEN '%[13]s'
	            WHEN attempt.outcome = '%[14]s' AND NOT judged.unsigned THEN '%[15]s'
	            ELSE '%[16]s' END AS next_step
	  FROM judged
	  LEFT JOIN pending ON pending.object_ref = judged.object_ref
	  LEFT JOIN task ON task.object_ref = judged.object_ref
	  LEFT JOIN attempt ON attempt.object_ref = judged.object_ref
), received AS (
	SELECT DISTINCT ON (joined.segment_ref) joined.segment_ref, handover.received_by
	  FROM %[18]s
	 ORDER BY joined.segment_ref, handover.judged_at DESC, handover.handover_version DESC
), listed AS (
	SELECT stepped.object_ref, stepped.next_step, COALESCE(stepped.segment_ref, '') AS segment_ref,
	       COALESCE(carrier.subject_ref, '') AS carrier_ref, COALESCE(received.received_by, '') AS handed_to,
	       CASE WHEN stepped.next_step = '%[7]s' AND NOT stepped.signed THEN stepped.end_kind ELSE '' END AS left_kind, stepped.left_at,
	       COALESCE(CASE stepped.next_step
	            WHEN '%[8]s' THEN COALESCE(pending.first_answered_at, stepped.entered_at)
	            WHEN '%[11]s' THEN task.opened_at
	            WHEN '%[13]s' THEN attempt.occurred_at
	            WHEN '%[15]s' THEN attempt.occurred_at
	            WHEN '%[16]s' THEN CASE WHEN stepped.unsigned THEN delivery.revoked_at ELSE attempt.occurred_at END
	            ELSE CASE WHEN stepped.signed THEN delivery.occurred_at ELSE stepped.left_at END END, %[17]s) AS waiting_since,
	       %[17]s AS updated_at,
	       pending.segment_ref AS pending_segment, pending.missing, pending.first_answered_at, pending.last_asked_at,
	       task.task_ref, task.state AS task_state, task.place_ref AS task_place, task.window_from, task.window_to, task.conditions_ref,
	       task.opened_at, task.opened_by,
	       COALESCE(attempt.attempts, 0) AS attempts, attempt.attempt_ref, attempt.task_ref AS attempt_task, attempt.executed_by,
	       attempt.place_ref AS attempt_place, attempt.planned_from, attempt.planned_to, attempt.arrived_at, attempt.evidence_ref,
	       attempt.outcome, attempt.basis, attempt.source_ref, attempt.occurred_at AS result_at, attempt.corrected_at AS confirmed_at,
	       attempt.decided_by,
	       delivery.attempt_ref AS delivery_attempt, delivery.delivery_version, delivery.place_ref AS delivery_place, delivery.method_ref,
	       delivery.recipient_ref, delivery.proof_ref, delivery.corrects_version, delivery.corrected_at AS delivery_corrected_at,
	       delivery.occurred_at AS delivered_at, delivery.recorded_at AS delivery_recorded_at, delivery.gate_reading,
	       delivery.revoked_at, delivery.revocation_reason, delivery.revocation_original_ref, delivery.revoked_by, delivery.revocation_recorded_at,
	       concat_ws(' ', stepped.object_ref, stepped.segment_ref, carrier.subject_ref, received.received_by, task.task_ref, task.place_ref, attempt.attempt_ref,
	                 attempt.executed_by, delivery.recipient_ref, delivery.proof_ref) AS searched
	  FROM stepped
	  LEFT JOIN pending ON pending.object_ref = stepped.object_ref
	  LEFT JOIN task ON task.object_ref = stepped.object_ref
	  LEFT JOIN attempt ON attempt.object_ref = stepped.object_ref
	  LEFT JOIN delivery ON delivery.object_ref = stepped.object_ref
	  LEFT JOIN received ON received.segment_ref = stepped.segment_ref
	  LEFT JOIN LATERAL (
	      SELECT version.subject_ref
	        FROM transport_fulfillment.actual_carrier_judgment_version AS version
	       WHERE version.tenant_id = $1 AND version.segment_ref = stepped.segment_ref
	       ORDER BY version.sequence_no DESC
	       LIMIT 1) AS carrier ON TRUE
)`,
	activeParticipationPredicate, domain.SegmentServesFinalDelivery, currentParticipationPredicate, currentPending,
	domain.DeliveryDispatch, ports.DeliveryDepartureVoided,
	ports.DeliveryNone, ports.DeliveryOpenTask, domain.EndedByNextHandover, domain.EndedByControlTermination,
	ports.DeliveryRecordResult, domain.DeliveryPendingConfirmation, ports.DeliveryConfirmResult, domain.ObjectDelivered,
	ports.DeliverySign, ports.DeliveryRedeliver, deliveryLastTouched, handoversIntoSegments)

// deliveryLastTouched 是这件货在派送上最近一次有动静的时刻；等人的起点说不出来时也用它，一件货说不出不连累整张清单。
const deliveryLastTouched = `GREATEST(stepped.entered_at, stepped.left_at, pending.last_answered_at, task.opened_at, attempt.occurred_at,
	                delivery.occurred_at, delivery.revoked_at)`

var deliveryStandingPages = ports.DeliveryStandingPages.MustBind(cataloguepage.Columns{
	Sorts:     map[string]string{"updatedAt": "updated_at", "waitingSince": "waiting_since"},
	Identity:  []string{"object_ref"},
	Filters:   map[string]string{"nextStep": "next_step", ports.ObjectFilter: "object_ref", ports.SegmentFilter: "segment_ref"},
	Keyword:   []string{"searched"},
	KeywordOr: ports.ObjectFilter,
})

// ListDeliveryStandings 上列要派送的每件货，缺省最近有动静的在前。
func (catalogue *ReviewCatalogue) ListDeliveryStandings(
	ctx context.Context,
	tenant domain.TenantID, customers customerscope.Visibility,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.DeliveryStandingRow], error) {
	fail := func(err error) (cataloguepage.Result[ports.DeliveryStandingRow], error) {
		return cataloguepage.Result[ports.DeliveryStandingRow]{}, fmt.Errorf("list delivery standings: %w", err)
	}
	if limit < 1 {
		return fail(fmt.Errorf("limit must be positive, got %d", limit))
	}
	base, args := customers.Cut("", []any{tenant.String()}, customerscope.Object("object_ref"))
	plan, err := deliveryStandingPages.Plan(query, base, args, limit)
	if err != nil {
		return fail(err)
	}
	querier, err := catalogue.db.ReadExecutor(ctx)
	if err != nil {
		return fail(err)
	}
	page, err := readCataloguePage(ctx, querier, query, plan, limit,
		deliveryStandingListed+" "+plan.CountSQL("listed"),
		deliveryStandingListed+" "+plan.PageSQL(
			`object_ref, next_step, waiting_since, updated_at, segment_ref, carrier_ref, handed_to, left_kind, left_at,
			 pending_segment, missing, first_answered_at, last_asked_at,
			 task_ref, COALESCE(task_state, ''), COALESCE(task_place, ''), window_from, window_to, COALESCE(conditions_ref, ''), opened_at,
			 COALESCE(opened_by, ''),
			 attempts, attempt_ref, COALESCE(attempt_task, ''), COALESCE(executed_by, ''), COALESCE(attempt_place, ''), planned_from, planned_to,
			 arrived_at, COALESCE(evidence_ref, ''), COALESCE(outcome, ''), COALESCE(basis, ''), COALESCE(source_ref, ''), result_at,
			 confirmed_at, COALESCE(decided_by, ''),
			 (SELECT json_build_object('enteredBy', entry.entered_by, 'original', entry.original_ref, 'enteredAt', entry.entered_at)::text
			    FROM transport_fulfillment.delivery_attempt_manual_entry AS entry
			   WHERE entry.tenant_id = $1 AND entry.attempt_ref = listed.attempt_ref),
			 delivery_version, COALESCE(delivery_attempt, ''), COALESCE(delivery_place, ''), COALESCE(method_ref, ''), COALESCE(recipient_ref, ''),
			 COALESCE(proof_ref, ''), COALESCE(corrects_version, ''), delivery_corrected_at, delivered_at, delivery_recorded_at,
			 COALESCE(gate_reading, ''),
			 (SELECT json_build_object('enteredBy', entry.entered_by, 'original', entry.original_ref, 'enteredAt', entry.entered_at)::text
			    FROM transport_fulfillment.effective_delivery_manual_entry AS entry
			   WHERE entry.tenant_id = $1 AND entry.object_ref = listed.object_ref AND entry.attempt_ref = listed.delivery_attempt
			     AND entry.delivery_version = listed.delivery_version),
			 `+revocationColumns, "listed"),
		scanDeliveryStanding, deliveryStandingPosition)
	if err != nil {
		return fail(err)
	}
	if page, err = withListedFacets(ctx, querier, deliveryStandingPages, deliveryStandingListed, query, base, args, page); err != nil {
		return fail(err)
	}
	return page, nil
}

func scanDeliveryStanding(scanned pgx.Row) (ports.DeliveryStandingRow, error) {
	var (
		row                                                   ports.DeliveryStandingRow
		nextStep, leftKind                                    string
		leftAt                                                *time.Time
		pendingSegment                                        *string
		missing                                               []string
		firstAnswered, lastAsked                              *time.Time
		taskRef                                               *string
		task                                                  ports.DeliveryTaskRow
		windowFrom, windowTo, openedAt                        *time.Time
		attemptRef                                            *string
		attempt                                               ports.DeliveryAttemptRow
		plannedFrom, plannedTo, arrivedAt, resultAt, confirms *time.Time
		attemptEntry                                          *string
		deliveryVersion                                       *string
		delivery                                              ports.EffectiveDeliveryCatalogueRow
		correctedAt, deliveredAt, deliveryRecordedAt          *time.Time
		deliveryEntry                                         *string
		revoked                                               revocationScan
	)
	if err := scanned.Scan(append([]any{
		&row.Object, &nextStep, &row.WaitingSince, &row.UpdatedAt, &row.Segment, &row.Carrier, &row.HandedTo, &leftKind, &leftAt,
		&pendingSegment, &missing, &firstAnswered, &lastAsked,
		&taskRef, &task.State, &task.Place, &windowFrom, &windowTo, &task.Conditions, &openedAt, &task.OpenedBy,
		&row.Attempts, &attemptRef, &attempt.Task, &attempt.ExecutedBy, &attempt.Place, &plannedFrom, &plannedTo,
		&arrivedAt, &attempt.Evidence, &attempt.Outcome, &attempt.Basis, &attempt.Source, &resultAt, &confirms, &attempt.ConfirmedBy,
		&attemptEntry,
		&deliveryVersion, &delivery.Attempt, &delivery.Place, &delivery.Method, &delivery.Recipient,
		&delivery.Proof, &delivery.CorrectsVersion, &correctedAt, &deliveredAt, &deliveryRecordedAt, &delivery.GateReading,
		&deliveryEntry,
	}, revoked.targets()...)...); err != nil {
		return ports.DeliveryStandingRow{}, err
	}
	row.NextStep = ports.DeliveryNextStep(nextStep)
	row.WaitingSince, row.UpdatedAt = row.WaitingSince.UTC(), row.UpdatedAt.UTC()
	if leftKind != "" && leftAt != nil {
		row.Left = &ports.DeliveryDepartureRow{Kind: leftKind, At: leftAt.UTC()}
	}
	if pendingSegment != nil {
		row.Pending = &ports.DeliveryPendingRow{
			Segment: *pendingSegment, Missing: missing, FirstAnsweredAt: firstAnswered.UTC(), LastAskedAt: lastAsked.UTC(),
		}
	}
	if taskRef != nil {
		task.Task, task.WindowFrom, task.WindowTo, task.OpenedAt = *taskRef, windowFrom.UTC(), windowTo.UTC(), openedAt.UTC()
		row.Task = &task
	}
	if attemptRef != nil {
		attempt.Attempt, attempt.PlannedFrom, attempt.PlannedTo = *attemptRef, plannedFrom.UTC(), plannedTo.UTC()
		attempt.ArrivedAt, attempt.OccurredAt, attempt.ConfirmedAt = arrivedAt.UTC(), resultAt.UTC(), utcPointer(confirms)
		entry, err := optionalManualEntry(attemptEntry)
		if err != nil {
			return ports.DeliveryStandingRow{}, err
		}
		attempt.ManualEntry = entry
		row.Attempt = &attempt
	}
	if deliveryVersion != nil {
		delivery.Object, delivery.Version = row.Object, *deliveryVersion
		delivery.CorrectedAt, delivery.OccurredAt, delivery.RecordedAt = utcPointer(correctedAt), deliveredAt.UTC(), deliveryRecordedAt.UTC()
		entry, err := optionalManualEntry(deliveryEntry)
		if err != nil {
			return ports.DeliveryStandingRow{}, err
		}
		delivery.ManualEntry, delivery.Revocation = entry, revoked.revocation()
		row.Delivery = &delivery
	}
	return row, nil
}

func optionalManualEntry(raw *string) (*ports.ManualEntryNote, error) {
	if raw == nil {
		return nil, nil
	}
	return manualEntryNoteFromColumn([]byte(*raw))
}

func deliveryStandingPosition(row ports.DeliveryStandingRow, sortField string) cataloguepage.Position {
	at := row.UpdatedAt
	if sortField == "waitingSince" {
		at = row.WaitingSince
	}
	return cataloguepage.Position{Value: cataloguepage.FormatInstant(at), Identity: []string{row.Object}}
}
