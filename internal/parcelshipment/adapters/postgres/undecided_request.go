package postgres

import (
	"context"
	"fmt"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

var _ ports.UndecidedRequestQueue = (*ShipmentRequestViews)(nil)

var undecidedRequestPages = ports.UndecidedRequestPages.MustBind(shipmentRequestQueueColumns)

// ListUndecidedRequests 按作用域取久等不决的委托的一页：缺省老的在前。与停住的委托（ListStalledAcceptances）同一个等待起点，差别只在
// 不看在等谁：在等客户、等运营登记、等复核、等处置的也列，因为这里问的是等了多久，不是有没有人在被等。
func (views *ShipmentRequestViews) ListUndecidedRequests(
	ctx context.Context,
	scope domain.ShipmentReadScope,
	waitingBefore time.Time,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.UndecidedRequestRecord], error) {
	fail := func(err error) (cataloguepage.Result[ports.UndecidedRequestRecord], error) {
		return cataloguepage.Result[ports.UndecidedRequestRecord]{}, fmt.Errorf("list undecided requests: %w", err)
	}
	if limit < 1 {
		return fail(fmt.Errorf("limit must be positive, got %d", limit))
	}
	where, args, next := readScopeSQL(scope)
	plan, err := undecidedRequestPages.Plan(query,
		fmt.Sprintf("%s AND state = $%d AND %s < $%d", where, next, stalledSinceSQL(func(name string) string { return name }), next+1),
		append(args, uint8(domain.ShipmentRequestSubmitted), waitingBefore.UTC()), limit)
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
	records := make([]ports.UndecidedRequestRecord, 0, len(summaries))
	for index, summary := range summaries {
		task := taskViews[index]
		record := ports.UndecidedRequestRecord{
			ShipmentRequestSummaryRecord: summary,
			WaitingOn:                    task.WaitingOn,
			WaitingSince:                 stalledSince(sources[index].task),
			HasAttempt:                   task.HasAttempt,
			LastAttemptReason:            task.LastAttemptReason,
			LastAttemptSettlementReason:  task.LastAttemptSettlementReason,
			LastAttemptedAt:              task.LastAttemptedAt,
		}
		if task.ReviewCompleted && task.WaitingOn == domain.ResumeByManualReview {
			// 复核已录完成：不再等复核人，等的是链接着走。
			record.WaitingOn = domain.ResumePathInvalid
		}
		if record.WaitingSince.IsZero() {
			record.WaitingSince = summary.SubmittedAt
		}
		records = append(records, record)
	}
	page, err := cataloguepage.Finish(query, records, limit, total,
		func(record ports.UndecidedRequestRecord, sortField string) cataloguepage.Position {
			return summaryPosition(record.ShipmentRequestSummaryRecord, sortField)
		})
	if err != nil {
		return fail(err)
	}
	return page, nil
}
