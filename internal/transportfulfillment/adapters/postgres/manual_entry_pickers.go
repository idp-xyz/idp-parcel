package postgres

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// 手工登记两张表单的挑选册（ports.OpenDeliveryTaskPages、ports.DeliveredAttemptPages）。两册都先在导出表里把一行要的东西聚好
// （任务的货、尝试的逐件结果），翻页与检索落在导出表的列上；租户条件在导出表里（$1），与待确认复核清单同一种写法。

// openDeliveryTasks 是开着的末端派送任务，货按对象引用升序聚成一列。objects_text 只给 q 用。
const openDeliveryTasks = `(
		        SELECT task.task_ref, task.place_ref, task.window_from, task.window_to, task.conditions_ref, task.opened_at,
		               objects.refs AS objects, array_to_string(objects.refs, ' ') AS objects_text
		          FROM transport_fulfillment.dispatch_task AS task
		          CROSS JOIN LATERAL (
		                SELECT ARRAY(SELECT member.object_ref
		                               FROM transport_fulfillment.dispatch_task_object AS member
		                              WHERE member.tenant_id = task.tenant_id AND member.task_ref = task.task_ref
		                              ORDER BY member.object_ref) AS refs) AS objects
		         WHERE task.tenant_id = $1 AND task.state = 'OPEN' AND task.kind = 'DELIVERY'
		        ) AS open_task`

var openDeliveryTaskPages = ports.OpenDeliveryTaskPages.MustBind(cataloguepage.Columns{
	Sorts:    map[string]string{"openedAt": "open_task.opened_at", "windowFrom": "open_task.window_from"},
	Identity: []string{"open_task.task_ref"},
	Keyword:  []string{"open_task.task_ref", "open_task.place_ref", "open_task.objects_text"},
})

// ListOpenDeliveryTasks 上列开着的末端派送任务：缺省刚建的在前，同刻按任务倒序。
func (catalogue *ReviewCatalogue) ListOpenDeliveryTasks(
	ctx context.Context,
	tenant domain.TenantID, customers customerscope.Visibility,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.OpenDeliveryTaskRow], error) {
	fail := func(err error) (cataloguepage.Result[ports.OpenDeliveryTaskRow], error) {
		return cataloguepage.Result[ports.OpenDeliveryTaskRow]{}, fmt.Errorf("list open delivery tasks: %w", err)
	}
	if limit < 1 {
		return fail(fmt.Errorf("limit must be positive, got %d", limit))
	}
	base, args := customers.Cut("", []any{tenant.String()},
		customerscope.EachObject("open_task.objects"))
	plan, err := openDeliveryTaskPages.Plan(query, base, args, limit)
	if err != nil {
		return fail(err)
	}
	querier, err := catalogue.db.ReadExecutor(ctx)
	if err != nil {
		return fail(err)
	}
	page, err := readCataloguePage(ctx, querier, query, plan, limit, plan.CountSQL(openDeliveryTasks), plan.PageSQL(
		`open_task.task_ref, open_task.place_ref, open_task.window_from, open_task.window_to, open_task.conditions_ref,
		 open_task.opened_at, open_task.objects`, openDeliveryTasks),
		scanOpenDeliveryTask, openDeliveryTaskPosition)
	if err != nil {
		return fail(err)
	}
	return page, nil
}

func scanOpenDeliveryTask(scanned pgx.Row) (ports.OpenDeliveryTaskRow, error) {
	var row ports.OpenDeliveryTaskRow
	if err := scanned.Scan(&row.Task, &row.Place, &row.WindowFrom, &row.WindowTo, &row.Conditions, &row.OpenedAt, &row.Objects); err != nil {
		return ports.OpenDeliveryTaskRow{}, err
	}
	row.WindowFrom, row.WindowTo, row.OpenedAt = row.WindowFrom.UTC(), row.WindowTo.UTC(), row.OpenedAt.UTC()
	return row, nil
}

func openDeliveryTaskPosition(row ports.OpenDeliveryTaskRow, sortField string) cataloguepage.Position {
	at := row.OpenedAt
	if sortField == "windowFrom" {
		at = row.WindowFrom
	}
	return cataloguepage.Position{Value: cataloguepage.FormatInstant(at), Identity: []string{row.Task}}
}

// deliveredAttempts 是至少有一件此刻妥投的派送尝试。逐件此刻的结果：待确认之后有更正的取更正那一格（更正只收待确认那一格，
// 首次登记的行永不改写），没有的取首次登记的那一格；两列按对象引用升序逐位对齐。
const deliveredAttempts = `(
		        SELECT attempt.attempt_ref, attempt.task_ref, attempt.executed_by, attempt.place_ref, attempt.planned_from,
		               attempt.arrived_at, results.objects, results.outcomes,
		               array_to_string(results.objects, ' ') AS objects_text
		          FROM transport_fulfillment.delivery_attempt AS attempt
		          CROSS JOIN LATERAL (
		                SELECT array_agg(result.object_ref ORDER BY result.object_ref) AS objects,
		                       array_agg(COALESCE(correction.outcome, result.outcome) ORDER BY result.object_ref) AS outcomes
		                  FROM transport_fulfillment.delivery_attempt_result AS result
		                  LEFT JOIN transport_fulfillment.delivery_attempt_result_correction AS correction
		                    ON correction.tenant_id = result.tenant_id
		                   AND correction.attempt_ref = result.attempt_ref
		                   AND correction.object_ref = result.object_ref
		                 WHERE result.tenant_id = attempt.tenant_id AND result.attempt_ref = attempt.attempt_ref) AS results
		         WHERE attempt.tenant_id = $1 AND 'DELIVERED' = ANY(results.outcomes)
		        ) AS delivered`

var deliveredAttemptPages = ports.DeliveredAttemptPages.MustBind(cataloguepage.Columns{
	Sorts:    map[string]string{"arrivedAt": "delivered.arrived_at", "plannedFrom": "delivered.planned_from"},
	Identity: []string{"delivered.attempt_ref"},
	Keyword:  []string{"delivered.attempt_ref", "delivered.task_ref", "delivered.objects_text"},
})

// ListDeliveredAttempts 上列至少有一件妥投的派送尝试：缺省到场最晚的在前，同刻按尝试倒序。
func (catalogue *ReviewCatalogue) ListDeliveredAttempts(
	ctx context.Context,
	tenant domain.TenantID, customers customerscope.Visibility,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.DeliveredAttemptRow], error) {
	fail := func(err error) (cataloguepage.Result[ports.DeliveredAttemptRow], error) {
		return cataloguepage.Result[ports.DeliveredAttemptRow]{}, fmt.Errorf("list delivered attempts: %w", err)
	}
	if limit < 1 {
		return fail(fmt.Errorf("limit must be positive, got %d", limit))
	}
	base, args := customers.Cut("", []any{tenant.String()},
		customerscope.EachObject("delivered.objects"))
	plan, err := deliveredAttemptPages.Plan(query, base, args, limit)
	if err != nil {
		return fail(err)
	}
	querier, err := catalogue.db.ReadExecutor(ctx)
	if err != nil {
		return fail(err)
	}
	page, err := readCataloguePage(ctx, querier, query, plan, limit, plan.CountSQL(deliveredAttempts), plan.PageSQL(
		`delivered.attempt_ref, delivered.task_ref, delivered.executed_by, delivered.place_ref, delivered.planned_from,
		 delivered.arrived_at, delivered.objects, delivered.outcomes`, deliveredAttempts),
		scanDeliveredAttempt, deliveredAttemptPosition)
	if err != nil {
		return fail(err)
	}
	return page, nil
}

func scanDeliveredAttempt(scanned pgx.Row) (ports.DeliveredAttemptRow, error) {
	var row ports.DeliveredAttemptRow
	var objects, outcomes []string
	if err := scanned.Scan(&row.Attempt, &row.Task, &row.ExecutedBy, &row.Place, &row.PlannedFrom, &row.ArrivedAt,
		&objects, &outcomes); err != nil {
		return ports.DeliveredAttemptRow{}, err
	}
	if len(objects) != len(outcomes) {
		return ports.DeliveredAttemptRow{}, fmt.Errorf("尝试 %s 的逐件结果没对齐：%d 件、%d 个结果", row.Attempt, len(objects), len(outcomes))
	}
	row.PlannedFrom, row.ArrivedAt = row.PlannedFrom.UTC(), row.ArrivedAt.UTC()
	row.Results = make([]ports.DeliveredAttemptObjectResult, 0, len(objects))
	for index, object := range objects {
		row.Results = append(row.Results, ports.DeliveredAttemptObjectResult{Object: object, Outcome: outcomes[index]})
	}
	return row, nil
}

func deliveredAttemptPosition(row ports.DeliveredAttemptRow, sortField string) cataloguepage.Position {
	at := row.ArrivedAt
	if sortField == "plannedFrom" {
		at = row.PlannedFrom
	}
	return cataloguepage.Position{Value: cataloguepage.FormatInstant(at), Identity: []string{row.Attempt}}
}
