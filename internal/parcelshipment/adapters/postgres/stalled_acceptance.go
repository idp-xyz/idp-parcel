package postgres

import (
	"context"
	"fmt"
	"strings"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// 本文件立「受理没有跑起来」的读与重新受理请求（dox/contexts/parcel-shipment.md「受理没有跑起来」）。
//
// 停住的定义：`已提交`，任务上没有等待态、只停在内部续办、或复核已录完成而链没有接着走，且从那一刻起等得够久。内部续办那一停在
// 消费门里整笔回滚、等信封重投；派发框架的认领预算一耗尽信封落 ABANDONED，委托就停在`已提交`、任务上什么都没留下——提交、新版本
// 形成、复核完成、释放拒收已处理这几扇门驱的是同一条链，停法相同。其余等待态各有自己的队列与续办方，不在这里重复列。同一定义在
// application.RequestAcceptanceRerunHandler 里按聚合再判一次，两处一起改。
var (
	_ ports.StalledAcceptanceQueue        = (*ShipmentRequestViews)(nil)
	_ ports.AcceptanceRerunRegister       = (*AcceptanceReruns)(nil)
	_ ports.StalledAcceptanceRedriveQueue = (*AcceptanceReruns)(nil)
)

var stalledAcceptanceQueuePages = ports.StalledAcceptanceQueuePages.MustBind(shipmentRequestQueueColumns)

// stalledPredicate 拼停住的几格，占位符从 next 起连用五个，参数由 stalledArgs 按同一顺序给出；alias 非空时各列带上它。等待起点见
// stalledSinceSQL。
func stalledPredicate(alias string, next int) string {
	column := func(name string) string {
		if alias == "" {
			return name
		}
		return alias + "." + name
	}
	return fmt.Sprintf(
		"%s = $%d AND (%s IN ($%d, $%d) OR (%s = $%d AND %s #> '{acceptanceTask,reviewCompletion}' IS NOT NULL)) AND %s < $%d",
		column("state"), next, column("task_waiting_on"), next+1, next+2, column("task_waiting_on"), next+3,
		column("snapshot"), stalledSinceSQL(column), next+4)
}

// stalledSinceSQL 是停住的起点：复核已录完成的取完成时刻，其余取当前版本任务建立的时刻，都读不到时退到提交时刻（任务随提交一起建立）。
func stalledSinceSQL(column func(string) string) string {
	return fmt.Sprintf(
		"coalesce((%[1]s #>> '{acceptanceTask,reviewCompletion,completedAt}')::timestamptz, (%[1]s #>> '{acceptanceTask,establishedAt}')::timestamptz, %[2]s)",
		column("snapshot"), column("submitted_at"))
}

func stalledArgs(stalledBefore time.Time) []any {
	return []any{
		uint8(domain.ShipmentRequestSubmitted),
		uint8(domain.ResumePathInvalid),
		uint8(domain.ResumeByInternalRetry),
		uint8(domain.ResumeByManualReview),
		stalledBefore.UTC(),
	}
}

// ListStalledAcceptances 按作用域取停住的委托的一页：缺省老的在前，同刻按委托标识正序。最近处理读处理尝试表上当前这一版最近的一条
// （与各委托队列同一个读法），重新受理请求读这一版的那一行。limit 非正是调用方编程错误，判据同 ListVisible。
func (views *ShipmentRequestViews) ListStalledAcceptances(
	ctx context.Context,
	scope domain.ShipmentReadScope,
	stalledBefore time.Time,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.StalledAcceptanceRecord], error) {
	fail := func(err error) (cataloguepage.Result[ports.StalledAcceptanceRecord], error) {
		return cataloguepage.Result[ports.StalledAcceptanceRecord]{}, fmt.Errorf("list stalled acceptances: %w", err)
	}
	if limit < 1 {
		return fail(fmt.Errorf("limit must be positive, got %d", limit))
	}
	where, args, next := readScopeSQL(scope)
	plan, err := stalledAcceptanceQueuePages.Plan(query,
		where+" AND "+stalledPredicate("", next), append(args, stalledArgs(stalledBefore)...), limit)
	if err != nil {
		return fail(err)
	}
	querier, err := views.db.ReadExecutor(ctx)
	if err != nil {
		return fail(err)
	}
	var total int64
	if err := querier.QueryRow(ctx, plan.CountSQL(shipmentRequestTable), plan.Args...).Scan(&total); err != nil {
		return fail(err)
	}
	rows, err := querier.Query(ctx, plan.PageSQL(summaryColumns+", snapshot->'acceptanceTask'", shipmentRequestTable), plan.PageArgs...)
	if err != nil {
		return fail(err)
	}
	summaries, sources, err := scanQueueRows(rows)
	if err != nil {
		return fail(err)
	}
	taskViews, err := taskViewRecords(ctx, querier, scope.TenantID(), sources)
	if err != nil {
		return fail(err)
	}
	reruns, err := rerunRequestsOf(ctx, querier, scope.TenantID(), sources)
	if err != nil {
		return fail(err)
	}
	records := make([]ports.StalledAcceptanceRecord, 0, len(summaries))
	for index, summary := range summaries {
		taskView := taskViews[index]
		record := ports.StalledAcceptanceRecord{
			ShipmentRequestSummaryRecord: summary,
			WaitingSince:                 stalledSince(sources[index].task),
			HasAttempt:                   taskView.HasAttempt,
			LastAttemptReason:            taskView.LastAttemptReason,
			LastAttemptSettlementReason:  taskView.LastAttemptSettlementReason,
			LastAttemptedAt:              taskView.LastAttemptedAt,
		}
		if record.WaitingSince.IsZero() {
			record.WaitingSince = summary.SubmittedAt
		}
		if rerun, found := reruns[summary.ShipmentRequestID.String()]; found {
			record.RerunRequested = true
			record.RerunRequestedAt = rerun.requestedAt
			record.RerunRequestedBy = rerun.requestedBy
			record.RerunReason = rerun.reason
		}
		records = append(records, record)
	}
	page, err := cataloguepage.Finish(query, records, limit, total,
		func(record ports.StalledAcceptanceRecord, sortField string) cataloguepage.Position {
			return summaryPosition(record.ShipmentRequestSummaryRecord, sortField)
		})
	if err != nil {
		return fail(err)
	}
	return page, nil
}

// stalledSince 与 stalledSinceSQL 同一个起点，按读回的任务文档取。
func stalledSince(task taskDocument) time.Time {
	if task.ReviewCompletion != nil && !task.ReviewCompletion.CompletedAt.IsZero() {
		return task.ReviewCompletion.CompletedAt
	}
	return task.EstablishedAt
}

type rerunRequestRow struct {
	requestedBy string
	reason      string
	requestedAt time.Time
}

// rerunRequestsOf 按委托取当前这一版的重新受理请求；旧版本的请求不读——换了版本，那一份请求指名的就不是此刻要判的东西了。
func rerunRequestsOf(
	ctx context.Context,
	querier bentopg.Querier,
	tenant domain.TenantID,
	sources []taskViewSource,
) (map[string]rerunRequestRow, error) {
	if len(sources) == 0 {
		return nil, nil
	}
	requests := make([]string, len(sources))
	versions := make([]string, len(sources))
	for index, source := range sources {
		requests[index] = source.request.String()
		versions[index] = source.task.SubmissionVersionID
	}
	rows, err := querier.Query(ctx,
		`SELECT rerun.shipment_request_id, rerun.requested_by, rerun.reason, rerun.requested_at
		   FROM unnest($2::text[], $3::text[]) AS task(shipment_request_id, submission_version)
		   JOIN parcel_shipment.acceptance_rerun_request AS rerun
		     ON rerun.tenant_id = $1
		    AND rerun.shipment_request_id = task.shipment_request_id
		    AND rerun.submission_version = task.submission_version`,
		tenant.String(), requests, versions)
	if err != nil {
		return nil, fmt.Errorf("acceptance rerun requests: %w", err)
	}
	defer rows.Close()
	reruns := make(map[string]rerunRequestRow, len(sources))
	for rows.Next() {
		var request string
		var row rerunRequestRow
		if err := rows.Scan(&request, &row.requestedBy, &row.reason, &row.requestedAt); err != nil {
			return nil, fmt.Errorf("acceptance rerun requests: %w", err)
		}
		reruns[request] = row
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("acceptance rerun requests: %w", err)
	}
	return reruns, nil
}

// AcceptanceReruns 是重新受理请求册，连同派发进程取到期再驱的那一读。两者放在一起：到期与否正由册上那一行与处理尝试表比出来。
type AcceptanceReruns struct {
	db *bentopg.DB
}

func NewAcceptanceReruns(db *bentopg.DB) (*AcceptanceReruns, error) {
	if db == nil {
		return nil, fmt.Errorf("parcel shipment postgres: db is nil")
	}
	return &AcceptanceReruns{db: db}, nil
}

// RequestAcceptanceRerun 记下或刷新这一版的重新受理请求，时刻取库时刻（与处理尝试的 recorded_at 同一只钟，到期比较靠它）。
func (reruns *AcceptanceReruns) RequestAcceptanceRerun(ctx context.Context, request ports.AcceptanceRerunRequest) error {
	executor, err := reruns.db.RequireExecutor(ctx)
	if err != nil {
		return fmt.Errorf("request acceptance rerun: %w", err)
	}
	requestedBy := strings.TrimSpace(request.RequestedBy)
	reason := strings.TrimSpace(request.Reason)
	if requestedBy == "" || reason == "" {
		return fmt.Errorf("request acceptance rerun: requester and reason are required")
	}
	if _, err := executor.Exec(ctx,
		`INSERT INTO parcel_shipment.acceptance_rerun_request
		        (tenant_id, shipment_request_id, submission_version, requested_by, reason, requested_at)
		 VALUES ($1, $2, $3, $4, $5, clock_timestamp())
		 ON CONFLICT (tenant_id, shipment_request_id, submission_version) DO UPDATE
		    SET requested_by = EXCLUDED.requested_by,
		        reason       = EXCLUDED.reason,
		        requested_at = EXCLUDED.requested_at`,
		request.Tenant.String(), request.ShipmentRequestID.String(), request.SubmissionVersion.String(),
		requestedBy, reason); err != nil {
		return fmt.Errorf("request acceptance rerun: %w", err)
	}
	return nil
}

// DueStalledAcceptances 跨租户取到期再驱的停住委托，按委托最后落库的时刻正序（等得最久的先来）。
//
// 运营请求过、请求之后这一版还没有新的处理尝试的，立即到期；其余要委托与处理尝试都静默满 quiet。两样都用库时刻比：saved_at 与
// recorded_at 由库写，用编排的钟比，固定钟的装配与真钟的库一错开，到期就失真。一拍再驱之后，停在内部续办的那一轮会留下一条处理
// 尝试（派发拍子入账，不回滚），于是下一次到期在 quiet 之后。
func (reruns *AcceptanceReruns) DueStalledAcceptances(
	ctx context.Context,
	stalledBefore time.Time,
	quiet time.Duration,
	limit int,
) ([]ports.StalledAcceptanceDue, error) {
	if limit < 1 {
		return nil, fmt.Errorf("due stalled acceptances: limit must be positive, got %d", limit)
	}
	if quiet <= 0 {
		return nil, fmt.Errorf("due stalled acceptances: quiet must be positive, got %s", quiet)
	}
	querier, err := reruns.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("due stalled acceptances: %w", err)
	}
	args := append(stalledArgs(stalledBefore), quiet.Seconds(), limit)
	rows, err := querier.Query(ctx,
		`SELECT request.tenant_id, request.customer_account_id, request.source, request.source_request_key,
		        request.shipment_request_id, request.current_submission_version_id,
		        request.declared_parcel_ids, request.submitted_at,
		        (rerun.requested_at IS NOT NULL
		         AND (latest.recorded_at IS NULL OR latest.recorded_at < rerun.requested_at)) AS rerun_pending,
		        rerun.requested_at
		   FROM parcel_shipment.shipment_request AS request
		   LEFT JOIN parcel_shipment.acceptance_rerun_request AS rerun
		          ON rerun.tenant_id = request.tenant_id
		         AND rerun.shipment_request_id = request.shipment_request_id
		         AND rerun.submission_version = request.current_submission_version_id
		   LEFT JOIN LATERAL (
		         SELECT max(attempt.recorded_at) AS recorded_at
		           FROM parcel_shipment.acceptance_processing_attempt AS attempt
		          WHERE attempt.tenant_id = request.tenant_id
		            AND attempt.shipment_request_id = request.shipment_request_id
		            AND attempt.submission_version = request.current_submission_version_id
		   ) AS latest ON true
		  WHERE `+stalledPredicate("request", 1)+`
		    AND ((rerun.requested_at IS NOT NULL
		          AND (latest.recorded_at IS NULL OR latest.recorded_at < rerun.requested_at))
		         OR (request.saved_at < now() - make_interval(secs => $6)
		             AND (latest.recorded_at IS NULL OR latest.recorded_at < now() - make_interval(secs => $6))))
		  ORDER BY rerun_pending DESC, request.saved_at ASC, request.tenant_id ASC, request.shipment_request_id ASC
		  LIMIT $7`,
		args...)
	if err != nil {
		return nil, fmt.Errorf("due stalled acceptances: %w", err)
	}
	defer rows.Close()
	var due []ports.StalledAcceptanceDue
	for rows.Next() {
		var tenantID string
		var row operatorRegistrationQueueRow
		var pending bool
		var requestedAt *time.Time
		if err := rows.Scan(&tenantID, &row.customerAccountID, &row.source, &row.sourceRequestKey,
			&row.shipmentRequestID, &row.submissionVersionID, &row.declaredParcelIDs, &row.submittedAt,
			&pending, &requestedAt); err != nil {
			return nil, fmt.Errorf("due stalled acceptances: %w", err)
		}
		tenant, err := domain.NewTenantID(tenantID)
		if err != nil {
			return nil, fmt.Errorf("due stalled acceptances: %w", err)
		}
		record, err := row.record(tenant)
		if err != nil {
			return nil, fmt.Errorf("due stalled acceptances: %w", err)
		}
		item := ports.StalledAcceptanceDue{
			Identity:          record.Identity,
			ShipmentRequestID: record.ShipmentRequestID,
			SubmissionVersion: record.SubmissionVersion,
			DeclaredParcelIDs: record.DeclaredParcelIDs,
			RerunRequested:    pending,
		}
		if pending && requestedAt != nil {
			item.RerunRequestedAt = *requestedAt
		}
		due = append(due, item)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("due stalled acceptances: %w", err)
	}
	return due, nil
}
