package postgres

import (
	"context"
	"fmt"
	"time"

	"go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	"go.idp.xyz/idp-parcel/internal/networkrouting/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
)

var _ ports.ReassessmentNotJudgedCatalogueRead = (*RouteReassessments)(nil)

// notJudgedStillOpen 判未判行 n 至今没补上：这一次触发自己没有复核行，同一判断键上也没有不早于它的复核。
const notJudgedStillOpen = `NOT EXISTS (
	SELECT 1 FROM network_routing.route_reassessment r
	 WHERE r.tenant_id = n.tenant_id AND r.correlation_id = n.correlation_id)
	   AND NOT EXISTS (
	SELECT 1 FROM network_routing.route_reassessment r
	 WHERE r.tenant_id = n.tenant_id AND r.customer_account_id = n.customer_account_id
	   AND r.shipment_request_id = n.shipment_request_id AND r.acceptance_baseline = n.acceptance_baseline
	   AND r.declared_parcel_id = n.declared_parcel_id AND r.service_purpose = n.service_purpose
	   AND r.trigger_occurred_at >= n.trigger_occurred_at)`

// reassessmentNotJudgedSource 是总数与取页共用的前半句，租户条件在 CTE 里、占 $1。补上了没有的口径见 ports.ReassessmentNotJudgedPages。
const reassessmentNotJudgedSource = `WITH not_judged AS (
	SELECT n.correlation_id, n.customer_account_id, n.shipment_request_id, n.acceptance_baseline, n.declared_parcel_id,
	       n.service_purpose, n.reason, n.evidence_gap, n.reassessment_condition, n.trigger_occurred_at, n.settled_at
	  FROM network_routing.route_reassessment_not_judged n
	 WHERE n.tenant_id = $1
	   AND ` + notJudgedStillOpen + `
) `

var reassessmentNotJudgedPages = ports.ReassessmentNotJudgedPages.MustBind(cataloguepage.Columns{
	Sorts:    map[string]string{"settledAt": "settled_at"},
	Identity: []string{"correlation_id"},
	Filters:  map[string]string{"reason": "reason"},
	Keyword:  []string{"correlation_id", "customer_account_id", "shipment_request_id", "acceptance_baseline", "declared_parcel_id"},
})

// ListReassessmentsNotJudged 上列本租户至今没补上的未判触发，按查询的筛选、q 与排序取游标之后的一页。
func (repository *RouteReassessments) ListReassessmentsNotJudged(
	ctx context.Context,
	tenant domain.TenantID, customers customerscope.Visibility,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.ReassessmentNotJudgedRow], error) {
	fail := func(err error) (cataloguepage.Result[ports.ReassessmentNotJudgedRow], error) {
		return cataloguepage.Result[ports.ReassessmentNotJudgedRow]{}, fmt.Errorf("list reassessments not judged: %w", err)
	}
	if err := routePlanListLimit("list reassessments not judged", limit); err != nil {
		return cataloguepage.Result[ports.ReassessmentNotJudgedRow]{}, err
	}
	base, args := customers.Cut("", []any{tenant.String()}, customerscope.Account("customer_account_id"))
	plan, err := reassessmentNotJudgedPages.Plan(query, base, args, limit)
	if err != nil {
		return fail(err)
	}
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return fail(err)
	}
	var total int64
	if err := querier.QueryRow(ctx, reassessmentNotJudgedSource+plan.CountSQL("not_judged"), plan.Args...).Scan(&total); err != nil {
		return fail(err)
	}
	rows, err := querier.Query(ctx, reassessmentNotJudgedSource+plan.PageSQL(
		`correlation_id, customer_account_id, shipment_request_id, acceptance_baseline, declared_parcel_id, service_purpose,
		 reason, COALESCE(evidence_gap, ''), COALESCE(reassessment_condition, ''), trigger_occurred_at, settled_at`,
		"not_judged",
	), plan.PageArgs...)
	if err != nil {
		return fail(err)
	}
	defer rows.Close()

	var fetched []ports.ReassessmentNotJudgedRow
	for rows.Next() {
		var (
			row                  ports.ReassessmentNotJudgedRow
			triggerAt, settledAt time.Time
		)
		if err := rows.Scan(&row.CorrelationID, &row.CustomerAccountID, &row.ShipmentRequestID, &row.AcceptanceBaseline,
			&row.DeclaredParcelID, &row.ServicePurpose, &row.Reason, &row.EvidenceGap, &row.ReassessCondition,
			&triggerAt, &settledAt); err != nil {
			return fail(err)
		}
		row.TriggerOccurredAt, row.SettledAt = triggerAt.UTC(), settledAt.UTC()
		fetched = append(fetched, row)
	}
	if err := rows.Err(); err != nil {
		return fail(err)
	}
	page, err := cataloguepage.Finish(query, fetched, limit, total, func(row ports.ReassessmentNotJudgedRow, _ string) cataloguepage.Position {
		return cataloguepage.Position{Value: cataloguepage.FormatInstant(row.SettledAt), Identity: []string{row.CorrelationID}}
	})
	if err != nil {
		return fail(err)
	}
	return page, nil
}
