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

// 停滞的货（ports.StalledObjectPages）。三种停法各是一段，并成一张导出表再翻页；租户是 $1，此刻是 $2，没有动静的截止时刻是 $3。

var _ ports.StalledObjectQueue = (*ReviewCatalogue)(nil)

// deliveredObject 是「这件货此刻有一份没撤销的签收」：签收了就不再停着，不论任务与参与有没有收尾。
const deliveredObject = `EXISTS (
		                SELECT 1 FROM transport_fulfillment.effective_delivery AS delivery
		                 WHERE delivery.tenant_id = $1 AND delivery.object_ref = %[1]s
		                   AND delivery.is_current AND delivery.revoked_at IS NULL)`

// latestHandover 是这件货此刻作数的最近一次`已交接`：被更正的那一版不算。
const latestHandover = `LEFT JOIN LATERAL (
		                SELECT handover.received_by, handover.receiving_node, handover.onward_node, handover.judged_at
		                  FROM transport_fulfillment.transport_handover AS handover
		                 WHERE handover.tenant_id = $1 AND handover.object_ref = %[1]s
		                   AND handover.verdict = 'HANDED_OVER'
		                   AND NOT EXISTS (
		                         SELECT 1 FROM transport_fulfillment.transport_handover AS corrected
		                          WHERE corrected.tenant_id = handover.tenant_id
		                            AND corrected.object_ref = handover.object_ref
		                            AND corrected.scope_ref = handover.scope_ref
		                            AND corrected.corrects_version = handover.handover_version)
		                 ORDER BY handover.judged_at DESC, handover.handover_version DESC
		                 LIMIT 1) AS held ON true`

// currentDeliveryTask 是「这项开着的派送任务说的还是眼下这一程」。任务没有人收尾，没投成的货退回或转给别家之后旧任务仍开着：最近一次
// 交接之前就到场试过，或任务开在那次交接之前、窗口也在那之前就过了，说的都是上一程；控制已经终止的，也没有下一次派送。认不出是上一程
// 的照旧算，宁可多催一次。要与 latestHandover 同用，外层的任务与成员别名是 task 与 member。
const currentDeliveryTask = `task.kind = 'DELIVERY' AND task.state = 'OPEN'
		           AND NOT COALESCE(task.opened_at < held.judged_at AND task.window_to <= held.judged_at, false)
		           AND NOT EXISTS (
		                SELECT 1 FROM transport_fulfillment.delivery_attempt AS earlier
		                  JOIN transport_fulfillment.delivery_attempt_result AS tried
		                    ON tried.tenant_id = earlier.tenant_id AND tried.attempt_ref = earlier.attempt_ref
		                 WHERE earlier.tenant_id = $1 AND earlier.task_ref = task.task_ref
		                   AND tried.object_ref = member.object_ref AND earlier.arrived_at < held.judged_at)
		           AND NOT EXISTS (
		                SELECT 1 FROM transport_fulfillment.fulfillment_participation AS participation
		                 WHERE participation.tenant_id = $1 AND participation.object_ref = member.object_ref
		                   AND participation.end_kind = 'CONTROL_TERMINATED'
		                   AND ` + effectiveParticipationPredicate + `
		                   AND participation.ended_at >= COALESCE(held.judged_at, participation.ended_at))`

// currentPending 是「这件货还在那一段里，派送任务仍待形成」。册上的行要等下一次重问才会作罢，货交回网点之后那一行还是待形成。以签收
// 结束的参与也算：签收撤销之后，货又回到等派送。外层别名是 pending。
const currentPending = `pending.state = 'PENDING' AND EXISTS (
		                SELECT 1 FROM transport_fulfillment.fulfillment_participation AS participation
		                 WHERE participation.tenant_id = pending.tenant_id AND participation.segment_ref = pending.segment_ref
		                   AND participation.object_ref = pending.object_ref
		                   AND ` + effectiveParticipationPredicate + `
		                   AND COALESCE(participation.end_kind, 'EFFECTIVE_DELIVERY') = 'EFFECTIVE_DELIVERY')`

const awaitingDeliveryTask = `EXISTS (
		                SELECT 1 FROM transport_fulfillment.delivery_dispatch_pending AS pending
		                 WHERE pending.tenant_id = $1 AND pending.object_ref = %[1]s AND ` + currentPending + `)`

// stalledObjects 三段依次是：在承运商手里没有动静、派送窗口已过、派送任务没形成。一件货同时合上几段时取靠后的说：任务没形成的先于
// 窗口已过，窗口已过的先于没有动静。
//
// 没有动静只看在场的参与（货还在那一段里）。接收方就是接收网点的那次交接，货已经到站，由网点管，不算在承运商手里。窗口已过按这件货
// 窗口最晚的那项任务判：没投成之后另开一项新窗口的任务，旧任务不会再有人办，拿它判就永远停着。
var stalledObjects = `(
		        SELECT '` + ports.StalledWithoutNews + `'::text AS kind, participation.object_ref AS object_ref,
		               participation.segment_ref AS holder_ref, participation.segment_ref AS segment_ref,
		               ''::text AS task_ref, ''::text AS place_ref,
		               COALESCE(held.received_by, '') AS carrier, COALESCE(held.onward_node, '') AS onward_node,
		               news.at AS since, '{}'::text[] AS missing, ''::text AS last_outcome, NULL::timestamptz AS last_attempt_at
		          FROM transport_fulfillment.fulfillment_participation AS participation
		          ` + fmt.Sprintf(latestHandover, "participation.object_ref") + `
		          CROSS JOIN LATERAL (
		                SELECT GREATEST(participation.entered_at,
		                       (SELECT max(tracking.occurred_at) FROM transport_fulfillment.external_carrier_tracking_fact AS tracking
		                         WHERE tracking.tenant_id = $1 AND tracking.object_ref = participation.object_ref),
		                       (SELECT max(movement.occurred_at) FROM transport_fulfillment.transport_movement_fact AS movement
		                         WHERE movement.tenant_id = $1 AND movement.segment_ref = participation.segment_ref)) AS at) AS news
		         WHERE participation.tenant_id = $1
		           AND ` + activeParticipationPredicate + `
		           AND participation.entered_at < $3 AND news.at < $3
		           AND held.received_by IS DISTINCT FROM COALESCE(held.receiving_node, '')
		           AND NOT ` + fmt.Sprintf(deliveredObject, "participation.object_ref") + `
		           AND NOT EXISTS (
		                SELECT 1 FROM transport_fulfillment.dispatch_task_object AS member
		                  JOIN transport_fulfillment.dispatch_task AS task
		                    ON task.tenant_id = member.tenant_id AND task.task_ref = member.task_ref
		                 WHERE member.tenant_id = $1 AND member.object_ref = participation.object_ref
		                   AND ` + currentDeliveryTask + `)
		           AND NOT ` + fmt.Sprintf(awaitingDeliveryTask, "participation.object_ref") + `
		        UNION ALL
		        SELECT '` + ports.StalledPastDeliveryWindow + `', latest.object_ref, latest.task_ref, '', latest.task_ref, latest.place_ref,
		               COALESCE(latest.received_by, ''), COALESCE(latest.onward_node, ''),
		               latest.window_to, '{}'::text[], COALESCE(attempted.outcome, ''), attempted.arrived_at
		          FROM (SELECT DISTINCT ON (member.object_ref) member.object_ref, task.task_ref, task.place_ref, task.window_to,
		                       held.received_by, held.onward_node
		                  FROM transport_fulfillment.dispatch_task AS task
		                  JOIN transport_fulfillment.dispatch_task_object AS member
		                    ON member.tenant_id = task.tenant_id AND member.task_ref = task.task_ref
		                  ` + fmt.Sprintf(latestHandover, "member.object_ref") + `
		                 WHERE task.tenant_id = $1 AND ` + currentDeliveryTask + `
		                 ORDER BY member.object_ref, task.window_to DESC, task.task_ref DESC) AS latest
		          LEFT JOIN LATERAL (
		                SELECT COALESCE(correction.outcome, result.outcome) AS outcome, attempt.arrived_at
		                  FROM transport_fulfillment.delivery_attempt AS attempt
		                  JOIN transport_fulfillment.delivery_attempt_result AS result
		                    ON result.tenant_id = attempt.tenant_id AND result.attempt_ref = attempt.attempt_ref
		                   AND result.object_ref = latest.object_ref
		                  LEFT JOIN transport_fulfillment.delivery_attempt_result_correction AS correction
		                    ON correction.tenant_id = result.tenant_id AND correction.attempt_ref = result.attempt_ref
		                   AND correction.object_ref = result.object_ref
		                 WHERE attempt.tenant_id = $1 AND attempt.task_ref = latest.task_ref
		                 ORDER BY attempt.arrived_at DESC, attempt.attempt_ref DESC
		                 LIMIT 1) AS attempted ON true
		         WHERE latest.window_to < $2
		           AND NOT ` + fmt.Sprintf(deliveredObject, "latest.object_ref") + `
		           AND NOT ` + fmt.Sprintf(awaitingDeliveryTask, "latest.object_ref") + `
		        UNION ALL
		        SELECT '` + ports.StalledDeliveryTaskUnformed + `', pending.object_ref, pending.segment_ref, pending.segment_ref, '', '',
		               COALESCE(held.received_by, ''), COALESCE(held.onward_node, ''),
		               pending.first_answered_at, pending.missing, '', NULL::timestamptz
		          FROM transport_fulfillment.delivery_dispatch_pending AS pending
		          ` + fmt.Sprintf(latestHandover, "pending.object_ref") + `
		         WHERE pending.tenant_id = $1 AND ` + currentPending + `
		           AND NOT ` + fmt.Sprintf(deliveredObject, "pending.object_ref") + `
		        ) AS stalled`

var stalledObjectPages = ports.StalledObjectPages.MustBind(cataloguepage.Columns{
	Sorts:    map[string]string{"since": "stalled.since"},
	Identity: []string{"stalled.kind", "stalled.holder_ref", "stalled.object_ref"},
	Filters:  map[string]string{"kind": "stalled.kind"},
	Keyword:  []string{"stalled.object_ref", "stalled.task_ref", "stalled.segment_ref", "stalled.carrier"},
})

// ListStalledObjects 上列停在路上的货：缺省停得最久的在前。
func (catalogue *ReviewCatalogue) ListStalledObjects(
	ctx context.Context,
	tenant domain.TenantID, customers customerscope.Visibility,
	cutoffs ports.StalledObjectCutoffs,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.StalledObjectRow], error) {
	fail := func(err error) (cataloguepage.Result[ports.StalledObjectRow], error) {
		return cataloguepage.Result[ports.StalledObjectRow]{}, fmt.Errorf("list stalled objects: %w", err)
	}
	if limit < 1 {
		return fail(fmt.Errorf("limit must be positive, got %d", limit))
	}
	base, args := customers.Cut("", []any{tenant.String(), cutoffs.Now.UTC(), cutoffs.SilentBefore.UTC()},
		customerscope.Object("stalled.object_ref"))
	plan, err := stalledObjectPages.Plan(query, base, args, limit)
	if err != nil {
		return fail(err)
	}
	querier, err := catalogue.db.ReadExecutor(ctx)
	if err != nil {
		return fail(err)
	}
	page, err := readCataloguePage(ctx, querier, query, plan, limit, plan.CountSQL(stalledObjects), plan.PageSQL(
		`stalled.kind, stalled.object_ref, stalled.segment_ref, stalled.task_ref, stalled.place_ref, stalled.carrier,
		 stalled.onward_node, stalled.since, stalled.missing, stalled.last_outcome, stalled.last_attempt_at`, stalledObjects),
		scanStalledObject, stalledObjectPosition)
	if err != nil {
		return fail(err)
	}
	return page, nil
}

func scanStalledObject(scanned pgx.Row) (ports.StalledObjectRow, error) {
	var row ports.StalledObjectRow
	var lastAttemptAt *time.Time
	if err := scanned.Scan(&row.Kind, &row.Object, &row.Segment, &row.Task, &row.Place, &row.Carrier, &row.OnwardNode,
		&row.Since, &row.Missing, &row.LastOutcome, &lastAttemptAt); err != nil {
		return ports.StalledObjectRow{}, err
	}
	row.Since = row.Since.UTC()
	if lastAttemptAt != nil {
		row.LastAttemptAt = lastAttemptAt.UTC()
	}
	return row, nil
}

func stalledObjectPosition(row ports.StalledObjectRow, _ string) cataloguepage.Position {
	holder := row.Segment
	if row.Kind == ports.StalledPastDeliveryWindow {
		holder = row.Task
	}
	return cataloguepage.Position{Value: cataloguepage.FormatInstant(row.Since), Identity: []string{row.Kind, holder, row.Object}}
}
