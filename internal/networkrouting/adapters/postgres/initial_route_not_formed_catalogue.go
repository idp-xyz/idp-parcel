package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	"go.idp.xyz/idp-parcel/internal/networkrouting/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
)

var (
	_ ports.InitialRouteNotFormedCatalogueRead = (*InitialRoutes)(nil)
	_ ports.InitialRouteNotFormedRedriveQueue  = (*InitialRoutes)(nil)
)

// stillNotFormed 是两条读法共用的判据：登记行在、同一判断键至今没有初始路由。判成之后登记行照留作出处（迁移 0025），
// 不加这一句，「没定出路线」册与重驱队列就会把已经定出路线的包裹再列一遍。
const stillNotFormed = `NOT EXISTS (
	SELECT 1 FROM network_routing.initial_route r
	 WHERE r.tenant_id = n.tenant_id AND r.customer_account_id = n.customer_account_id
	   AND r.shipment_request_id = n.shipment_request_id AND r.acceptance_baseline = n.acceptance_baseline
	   AND r.declared_parcel_id = n.declared_parcel_id AND r.service_purpose = n.service_purpose)`

// initialRouteNotFormedSource 是总数与取页共用的前半句。租户条件在 CTE 里，占 $1。并列不进：它有自己的读面。
const initialRouteNotFormedSource = `WITH not_formed AS (
	SELECT n.customer_account_id, n.shipment_request_id, n.acceptance_baseline, n.declared_parcel_id, n.service_purpose,
	       n.reason, n.pending_costs, n.gaps, n.accepted_at, n.settled_at
	  FROM network_routing.initial_route_not_formed n
	 WHERE n.tenant_id = $1
	   AND n.reason <> 'CANDIDATES_TIED'
	   AND ` + stillNotFormed + `
) `

var initialRouteNotFormedPages = ports.InitialRouteNotFormedPages.MustBind(cataloguepage.Columns{
	Sorts: map[string]string{"settledAt": "settled_at"},
	Identity: []string{
		"declared_parcel_id", "customer_account_id", "shipment_request_id", "acceptance_baseline", "service_purpose",
	},
	Filters: map[string]string{"reason": "reason"},
	Keyword: []string{"customer_account_id", "shipment_request_id", "acceptance_baseline", "declared_parcel_id"},
})

// scannedNotFormed 是取页读回的一行。缺口与待判断的 jsonb 先留着，只解本页的行。
type scannedNotFormed struct {
	row           ports.InitialRouteNotFormedCatalogueRow
	pending, gaps []byte
}

// ListInitialRoutesNotFormed 上列本租户至今没定出初始路由的包裹：停在哪一格、头一处缺口在哪。按查询的筛选、q 与排序取游标
// 之后的一页；缺省是最近停住的时刻倒序、同刻按包裹打头的判断键各段倒序。
func (repository *InitialRoutes) ListInitialRoutesNotFormed(
	ctx context.Context,
	tenant domain.TenantID, customers customerscope.Visibility,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.InitialRouteNotFormedCatalogueRow], error) {
	fail := func(err error) (cataloguepage.Result[ports.InitialRouteNotFormedCatalogueRow], error) {
		return cataloguepage.Result[ports.InitialRouteNotFormedCatalogueRow]{}, fmt.Errorf("list initial routes not formed: %w", err)
	}
	if err := routePlanListLimit("list initial routes not formed", limit); err != nil {
		return cataloguepage.Result[ports.InitialRouteNotFormedCatalogueRow]{}, err
	}
	base, args := customers.Cut("", []any{tenant.String()},
		customerscope.Account("customer_account_id"))
	plan, err := initialRouteNotFormedPages.Plan(query, base, args, limit)
	if err != nil {
		return fail(err)
	}
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return fail(err)
	}
	var total int64
	if err := querier.QueryRow(ctx, initialRouteNotFormedSource+plan.CountSQL("not_formed"), plan.Args...).Scan(&total); err != nil {
		return fail(err)
	}
	rows, err := querier.Query(ctx, initialRouteNotFormedSource+plan.PageSQL(
		`customer_account_id, shipment_request_id, acceptance_baseline, declared_parcel_id, service_purpose,
		 reason, pending_costs, gaps, accepted_at, settled_at`,
		"not_formed",
	), plan.PageArgs...)
	if err != nil {
		return fail(err)
	}
	defer rows.Close()

	var fetched []scannedNotFormed
	for rows.Next() {
		var (
			scanned               scannedNotFormed
			acceptedAt, settledAt time.Time
		)
		row := &scanned.row
		if err := rows.Scan(&row.CustomerAccountID, &row.ShipmentRequestID, &row.AcceptanceBaseline, &row.DeclaredParcelID,
			&row.ServicePurpose, &row.Reason, &scanned.pending, &scanned.gaps, &acceptedAt, &settledAt); err != nil {
			return fail(err)
		}
		row.AcceptedAt, row.SettledAt = acceptedAt.UTC(), settledAt.UTC()
		fetched = append(fetched, scanned)
	}
	if err := rows.Err(); err != nil {
		return fail(err)
	}
	rows.Close()

	page, err := cataloguepage.Finish(query, fetched, limit, total, notFormedPosition)
	if err != nil {
		return fail(err)
	}
	listed := make([]ports.InitialRouteNotFormedCatalogueRow, 0, len(page.Rows))
	for _, scanned := range page.Rows {
		row := scanned.row
		if row.PendingCosts, row.Gaps, err = notFormedDetailsOf(scanned.pending, scanned.gaps); err != nil {
			return fail(fmt.Errorf("%s: %w", row.DeclaredParcelID, err))
		}
		listed = append(listed, row)
	}
	return cataloguepage.Result[ports.InitialRouteNotFormedCatalogueRow]{Rows: listed, Next: page.Next, Total: page.Total}, nil
}

// notFormedDetailsOf 解开未形成登记上的待判断成本与证据缺口；哪一格不在场，那一格就是 nil。
func notFormedDetailsOf(pendingJSON, gapsJSON []byte) ([]ports.CandidateLegCostPendingRow, []ports.InitialRouteEvidenceGapRow, error) {
	var pendingRows []ports.CandidateLegCostPendingRow
	if pendingJSON != nil {
		var pending []pendingCostRow
		if err := json.Unmarshal(pendingJSON, &pending); err != nil {
			return nil, nil, fmt.Errorf("pending costs: %w", err)
		}
		for _, item := range pending {
			pendingRows = append(pendingRows, ports.CandidateLegCostPendingRow{
				Candidate: item.Candidate, Ordinal: item.Ordinal, Cause: item.Cause, Plan: item.Plan, Issues: item.Issues,
			})
		}
	}
	var gapRows []ports.InitialRouteEvidenceGapRow
	if gapsJSON != nil {
		var gaps []gapRow
		if err := json.Unmarshal(gapsJSON, &gaps); err != nil {
			return nil, nil, fmt.Errorf("gaps: %w", err)
		}
		for _, gap := range gaps {
			gapRows = append(gapRows, ports.InitialRouteEvidenceGapRow{
				Reference: gap.Reference, Scope: gap.Scope, Affected: gap.Affected, Reassessment: gap.Reassessment,
			})
		}
	}
	return pendingRows, gapRows, nil
}

// notFormedPosition 取一行在缺省序上的位置，标识段序与 initialRouteNotFormedPages 的落列一致。
func notFormedPosition(scanned scannedNotFormed, _ string) cataloguepage.Position {
	row := scanned.row
	return cataloguepage.Position{
		Value: cataloguepage.FormatInstant(row.SettledAt),
		Identity: []string{
			row.DeclaredParcelID, row.CustomerAccountID, row.ShipmentRequestID, row.AcceptanceBaseline, row.ServicePurpose,
		},
	}
}

// ListRedrivableNotFormed 按判断键序取本租户登记推得动、至今没定出路线的未形成登记（ports.InitialRouteNotFormedRedriveQueue）。
// 推得动的格由 ports.InitialRouteNotFormedReason.RedrivenByRegistration 定，这里只把它展开成词表，不另写一份判据。
func (repository *InitialRoutes) ListRedrivableNotFormed(
	ctx context.Context,
	tenant domain.TenantID,
	after *domain.InitialRouteJudgmentKey,
	limit int,
) ([]ports.InitialRouteNotFormedRecord, error) {
	if err := routePlanListLimit("list redrivable initial routes not formed", limit); err != nil {
		return nil, err
	}
	var reasons []string
	for reason := ports.NotFormedEvidenceNotConfigured; reason <= ports.NotFormedCostSourceNotConfigured; reason++ {
		if reason.RedrivenByRegistration() {
			reasons = append(reasons, reason.String())
		}
	}
	var cursor [5]string
	if after != nil {
		cursor = [5]string{after.CustomerAccountID.String(), after.ShipmentRequestID.String(),
			after.AcceptanceBaseline.String(), after.DeclaredParcelID.String(), after.ServicePurpose.String()}
	}
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("list redrivable initial routes not formed: %w", err)
	}
	rows, err := querier.Query(ctx,
		`SELECT `+notFormedColumns+`
		   FROM network_routing.initial_route_not_formed n
		  WHERE n.tenant_id = $1
		    AND n.reason = ANY($2)
		    AND `+stillNotFormed+`
		    AND ($3 = false OR (n.customer_account_id, n.shipment_request_id, n.acceptance_baseline,
		                        n.declared_parcel_id, n.service_purpose) > ($4, $5, $6, $7, $8))
		  ORDER BY n.customer_account_id, n.shipment_request_id, n.acceptance_baseline, n.declared_parcel_id, n.service_purpose
		  LIMIT $9`,
		tenant.String(), reasons, after != nil, cursor[0], cursor[1], cursor[2], cursor[3], cursor[4], limit)
	if err != nil {
		return nil, fmt.Errorf("list redrivable initial routes not formed: %w", err)
	}
	defer rows.Close()
	var records []ports.InitialRouteNotFormedRecord
	for rows.Next() {
		record, _, err := scanNotFormed(tenant, rows)
		if err != nil {
			return nil, fmt.Errorf("list redrivable initial routes not formed: %w", err)
		}
		records = append(records, record)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list redrivable initial routes not formed: %w", err)
	}
	return records, nil
}
