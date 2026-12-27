package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	"go.idp.xyz/idp-parcel/internal/networkrouting/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
)

var _ ports.ParcelRouteStandingRead = (*RoutePlanCatalogue)(nil)

// judgmentKeyIn 列一张表上判断键去掉租户的五列；sameJudgmentKey 拼两行同属一个判断键的条件，租户由各自的取数条件收住。
func judgmentKeyIn(table string) string {
	return fmt.Sprintf("%[1]s.customer_account_id, %[1]s.shipment_request_id, %[1]s.acceptance_baseline, %[1]s.declared_parcel_id, %[1]s.service_purpose", table)
}

func sameJudgmentKey(left, right string) string {
	return fmt.Sprintf(`%[1]s.customer_account_id = %[2]s.customer_account_id AND %[1]s.shipment_request_id = %[2]s.shipment_request_id
		 AND %[1]s.acceptance_baseline = %[2]s.acceptance_baseline AND %[1]s.declared_parcel_id = %[2]s.declared_parcel_id
		 AND %[1]s.service_purpose = %[2]s.service_purpose`, left, right)
}

// standingPlans 是判断键 j 上形成过的全部计划：首版在判断库，复核形成的在复核行，授权改路形成的在决定册（ADR-0284 决定五）。
// 复核行上的计划版本没有平铺列，取 new_plan 里的版本只为联上适用性，内容照旧整份重建。没有适用性登记的计划从没离过场，
// 即当前有效。
var standingPlans = fmt.Sprintf(`(
	SELECT made.version, made.plan, made.source, made.business_at, made.processed_at,
	       COALESCE(a.state, '%s') AS state, a.transitioned_at, a.basis
	  FROM (
		SELECT i.plan_version AS version, i.plan, '%s' AS source, NULL::timestamptz AS business_at, i.recorded_at AS processed_at
		  FROM network_routing.initial_route i
		 WHERE i.tenant_id = $1 AND %s AND i.plan_version IS NOT NULL
		UNION ALL
		SELECT o.new_plan->>'version', o.new_plan, '%s', o.trigger_occurred_at, o.reassessed_at
		  FROM network_routing.route_reassessment o
		 WHERE o.tenant_id = $1 AND %s AND o.new_plan IS NOT NULL
		UNION ALL
		SELECT d.new_plan_version, d.new_plan, '%s', d.decided_at, d.decided_at
		  FROM network_routing.authorized_reroute_decision d
		 WHERE d.tenant_id = $1 AND %s) made
	  LEFT JOIN network_routing.plan_applicability a ON a.plan_id = made.version)`,
	domain.PlanCurrentlyEffective,
	ports.ParcelRoutePlanFromInitialRoute, sameJudgmentKey("i", "j"),
	ports.ParcelRoutePlanFromReassessment, sameJudgmentKey("o", "j"),
	ports.ParcelRoutePlanFromRerouteChoice, sameJudgmentKey("d", "j"))

// parcelRouteStandingSource 是总数、分面与取页共用的前半句，租户占 $1。每个判断键一行：判断库里有的取那一行，没有的取未形成登记。
// standing 在这里导出，筛选、分面与本页行读的是同一列。
//
// 服务了结的件排在最前面判：不论路线停在哪一格，都不用人再管。了结与否读托运发布的 ended_parcel，本上下文不另记。
//
// 等人决定的建议、后来形成的计划与没补上的复核各先按判断键收成一行再联：按现状筛与数分面要看全部的件，逐件去子查询在几万件时要好几
// 秒。计划那一格仍是标量子查询，只有本页的行才算。取哪份计划：有当前有效的取它——同一判断键上至多一份；没有就取业务时间最晚的那一份，
// 好让人看见原来走的是哪条。
var parcelRouteStandingSource = fmt.Sprintf(`WITH judged AS (
	SELECT %[1]s, i.service_product, i.recorded_at AS judged_at, i.plan_version,
	       NULL::text AS reason, NULL::jsonb AS tied, NULL::jsonb AS pending_costs, NULL::jsonb AS gaps,
	       i.no_route->'candidates' AS candidates
	  FROM network_routing.initial_route i
	 WHERE i.tenant_id = $1
	UNION ALL
	SELECT %[2]s, n.service_product, n.settled_at, NULL::text, n.reason, n.tied, n.pending_costs, n.gaps, n.candidates
	  FROM network_routing.initial_route_not_formed n
	 WHERE n.tenant_id = $1 AND %[3]s
), awaiting AS (
	SELECT DISTINCT %[4]s
	  FROM network_routing.route_reassessment r
	 WHERE r.tenant_id = $1 AND r.suggestion IS NOT NULL
	   AND NOT EXISTS (
	       SELECT 1 FROM network_routing.authorized_reroute_decision d
	        WHERE d.tenant_id = r.tenant_id AND d.suggestion_correlation_id = r.correlation_id)
	   AND NOT %[5]s
), later AS (
	SELECT %[6]s, bool_or(COALESCE(a.state, '%[7]s') = '%[7]s') AS in_force, bool_or(a.state = '%[8]s') AS concluded, max(a.transitioned_at) AS left_at
	  FROM (
		SELECT %[9]s, o.new_plan->>'version' AS version
		  FROM network_routing.route_reassessment o WHERE o.tenant_id = $1 AND o.new_plan IS NOT NULL
		UNION ALL
		SELECT %[10]s, d.new_plan_version
		  FROM network_routing.authorized_reroute_decision d WHERE d.tenant_id = $1) made
	  LEFT JOIN network_routing.plan_applicability a ON a.plan_id = made.version
	 GROUP BY %[6]s
), rechecks AS (
	SELECT DISTINCT ON (%[2]s) %[2]s, n.reason, n.trigger_occurred_at, n.settled_at
	  FROM network_routing.route_reassessment_not_judged n
	 WHERE n.tenant_id = $1 AND %[11]s
	 ORDER BY %[2]s, n.trigger_occurred_at DESC, n.settled_at DESC, n.correlation_id DESC
), standings AS (
	SELECT %[12]s, j.service_product, j.judged_at, j.reason, j.tied, j.pending_costs, j.gaps, j.candidates,
	       CASE WHEN ended.ended_parcel IS NOT NULL THEN '%[17]s'
	            WHEN j.reason = 'CANDIDATES_TIED' THEN '%[13]s'
	            WHEN j.reason IS NOT NULL THEN '%[14]s'
	            WHEN awaiting.declared_parcel_id IS NOT NULL THEN '%[15]s'
	            WHEN later.in_force OR (j.plan_version IS NOT NULL AND COALESCE(first.state, '%[7]s') = '%[7]s') THEN '%[16]s'
	            WHEN later.concluded OR first.state = '%[8]s' THEN '%[17]s'
	            ELSE '%[18]s'
	       END AS standing,
	       ended.ended_by, ended.ended_at,
	       CASE WHEN ended.ended_parcel IS NULL THEN COALESCE(j.reason, '') ELSE '' END AS not_formed_reason,
	       (rechecks.reason IS NOT NULL)::text AS recheck_open,
	       COALESCE(rechecks.reason, '') AS recheck_reason,
	       rechecks.trigger_occurred_at AS recheck_triggered_at, rechecks.settled_at AS recheck_settled_at,
	       CASE WHEN j.reason IS NOT NULL THEN j.judged_at
	            ELSE COALESCE(GREATEST(later.left_at, first.transitioned_at), j.judged_at) END AS waiting_since,
	       (SELECT jsonb_build_object('state', o.candidate_state, 'at', o.reassessed_at)
	          FROM network_routing.route_reassessment o
	         WHERE o.tenant_id = $1 AND %[23]s
	         ORDER BY o.trigger_occurred_at DESC, o.reassessed_at DESC, o.correlation_id DESC
	         LIMIT 1) AS review,
	       (SELECT jsonb_build_object('plan', formed.plan, 'source', formed.source, 'state', formed.state,
	                                  'left_at', formed.transitioned_at, 'basis', formed.basis,
	                                  'rerouted', count(*) OVER () > 1)
	          FROM %[19]s formed
	         ORDER BY (formed.state = '%[7]s') DESC, formed.business_at DESC NULLS LAST, formed.processed_at DESC, formed.version DESC
	         LIMIT 1) AS plan
	  FROM judged j
	  LEFT JOIN network_routing.plan_applicability first ON first.plan_id = j.plan_version
	  LEFT JOIN awaiting ON %[20]s
	  LEFT JOIN later ON %[21]s
	  LEFT JOIN parcel_shipment.ended_parcel ended ON ended.tenant_id = $1 AND ended.ended_parcel = j.declared_parcel_id
	  LEFT JOIN rechecks ON ended.ended_parcel IS NULL AND %[22]s
) `,
	judgmentKeyIn("i"), judgmentKeyIn("n"), stillNotFormed,
	judgmentKeyIn("r"), suggestionOvertaken,
	judgmentKeyIn("made"), domain.PlanCurrentlyEffective, domain.PlanConcluded, judgmentKeyIn("o"), judgmentKeyIn("d"),
	notJudgedStillOpen, judgmentKeyIn("j"),
	ports.ParcelRouteChoicePending, ports.ParcelRouteNotFormed, ports.ParcelRouteReroutePending,
	ports.ParcelRoutePlanInForce, ports.ParcelRouteConcluded, ports.ParcelRouteNoCurrentRoute,
	standingPlans, sameJudgmentKey("awaiting", "j"), sameJudgmentKey("later", "j"), sameJudgmentKey("rechecks", "j"),
	sameJudgmentKey("o", "j"))

var parcelRouteStandingPages = ports.ParcelRouteStandingPages.MustBind(cataloguepage.Columns{
	Sorts: map[string]string{"judgedAt": "judged_at", "waitingSince": "waiting_since"},
	Identity: []string{
		"customer_account_id", "shipment_request_id", "acceptance_baseline", "declared_parcel_id", "service_purpose",
	},
	Filters: map[string]string{
		"standing": "standing", "notFormedReason": "not_formed_reason", "recheckOpen": "recheck_open", "recheckReason": "recheck_reason",
		"parcel": "declared_parcel_id", "shipment": "shipment_request_id", "customer": "customer_account_id",
	},
	Keyword: []string{"customer_account_id", "shipment_request_id", "acceptance_baseline", "declared_parcel_id"},
})

// scannedParcelRouteStanding 是取页读回的一行。各 jsonb 先留着，只解本页的行：多取来判下一页的那一行解不开，不该让本页答不出。
type scannedParcelRouteStanding struct {
	row                                           ports.ParcelRouteStandingRow
	reason                                        *string
	tied, pending, gaps, candidates, plan, review []byte
}

type standingPlanRow struct {
	Plan     json.RawMessage `json:"plan"`
	Source   string          `json:"source"`
	State    string          `json:"state"`
	LeftAt   *time.Time      `json:"left_at"`
	Basis    *string         `json:"basis"`
	Rerouted bool            `json:"rerouted"`
}

type standingReviewRow struct {
	State *string   `json:"state"`
	At    time.Time `json:"at"`
}

// ListParcelRouteStandings 上列本租户每件包裹的路线现状，按查询的筛选、q 与排序取游标之后的一页；缺省是判的时刻倒序、同刻按
// 判断键各段倒序。
func (catalogue *RoutePlanCatalogue) ListParcelRouteStandings(
	ctx context.Context,
	tenant domain.TenantID, customers customerscope.Visibility,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.ParcelRouteStandingRow], error) {
	fail := func(err error) (cataloguepage.Result[ports.ParcelRouteStandingRow], error) {
		return cataloguepage.Result[ports.ParcelRouteStandingRow]{}, fmt.Errorf("list parcel route standings: %w", err)
	}
	if err := routePlanListLimit("list parcel route standings", limit); err != nil {
		return cataloguepage.Result[ports.ParcelRouteStandingRow]{}, err
	}
	base, args := customers.Cut("", []any{tenant.String()}, customerscope.Account("customer_account_id"))
	plan, err := parcelRouteStandingPages.Plan(query, base, args, limit)
	if err != nil {
		return fail(err)
	}
	facetPlans, err := parcelRouteStandingPages.FacetPlans(query, base, args)
	if err != nil {
		return fail(err)
	}
	querier, err := catalogue.db.ReadExecutor(ctx)
	if err != nil {
		return fail(err)
	}

	var total int64
	if err := querier.QueryRow(ctx, parcelRouteStandingSource+plan.CountSQL("standings"), plan.Args...).Scan(&total); err != nil {
		return fail(err)
	}
	facets := make(cataloguepage.Facets, len(facetPlans))
	for _, facet := range facetPlans {
		found, err := standingFacetCounts(ctx, querier, parcelRouteStandingSource+facet.SQL("standings"), facet.Args)
		if err != nil {
			return fail(err)
		}
		facets[facet.Dimension] = facet.Counts(found)
	}
	rows, err := querier.Query(ctx, parcelRouteStandingSource+plan.PageSQL(
		`customer_account_id, shipment_request_id, acceptance_baseline, declared_parcel_id, service_purpose,
		 COALESCE(service_product, ''), judged_at, standing, reason, tied, pending_costs, gaps, candidates, plan,
		 recheck_reason, recheck_triggered_at, recheck_settled_at, waiting_since, review, ended_by, ended_at`,
		"standings",
	), plan.PageArgs...)
	if err != nil {
		return fail(err)
	}
	defer rows.Close()

	var fetched []scannedParcelRouteStanding
	for rows.Next() {
		var scanned scannedParcelRouteStanding
		var standing, recheck string
		var triggeredAt, settledAt, endedAt *time.Time
		var endedBy *string
		row := &scanned.row
		if err := rows.Scan(&row.CustomerAccountID, &row.ShipmentRequestID, &row.AcceptanceBaseline, &row.DeclaredParcelID,
			&row.ServicePurpose, &row.ServiceProduct, &row.JudgedAt, &standing, &scanned.reason,
			&scanned.tied, &scanned.pending, &scanned.gaps, &scanned.candidates, &scanned.plan, &recheck, &triggeredAt, &settledAt,
			&row.WaitingSince, &scanned.review, &endedBy, &endedAt); err != nil {
			return fail(err)
		}
		if triggeredAt != nil && settledAt != nil {
			row.Recheck = &ports.ParcelRouteRecheckRow{Reason: recheck, TriggerOccurredAt: triggeredAt.UTC(), SettledAt: settledAt.UTC()}
		}
		if endedBy != nil && endedAt != nil {
			row.Ended = &ports.ParcelServiceEndedPart{By: *endedBy, At: endedAt.UTC()}
		}
		row.JudgedAt, row.WaitingSince, row.Standing = row.JudgedAt.UTC(), row.WaitingSince.UTC(), ports.ParcelRouteStanding(standing)
		fetched = append(fetched, scanned)
	}
	if err := rows.Err(); err != nil {
		return fail(err)
	}
	rows.Close()

	page, err := cataloguepage.Finish(query, fetched, limit, total, parcelRouteStandingPosition)
	if err != nil {
		return fail(err)
	}
	listed := make([]ports.ParcelRouteStandingRow, 0, len(page.Rows))
	for _, scanned := range page.Rows {
		row, err := parcelRouteStandingOf(tenant, scanned)
		if err != nil {
			return fail(fmt.Errorf("%s: %w", scanned.row.DeclaredParcelID, err))
		}
		listed = append(listed, row)
	}
	return cataloguepage.Result[ports.ParcelRouteStandingRow]{Rows: listed, Next: page.Next, Total: page.Total, Facets: facets}, nil
}

func parcelRouteStandingOf(tenant domain.TenantID, scanned scannedParcelRouteStanding) (ports.ParcelRouteStandingRow, error) {
	row := scanned.row
	if row.Standing == ports.ParcelRouteNoCurrentRoute && scanned.review != nil {
		var review standingReviewRow
		if err := json.Unmarshal(scanned.review, &review); err != nil {
			return row, fmt.Errorf("review: %w", err)
		}
		if review.State != nil {
			row.Review = &ports.ParcelRouteReviewRow{CandidateState: *review.State, ReviewedAt: review.At.UTC()}
		}
	}
	if scanned.reason != nil && row.Ended == nil {
		part := &ports.ParcelRouteNotFormedPart{Reason: *scanned.reason}
		if scanned.tied != nil {
			if err := json.Unmarshal(scanned.tied, &part.TiedCandidates); err != nil {
				return row, fmt.Errorf("tied candidates: %w", err)
			}
		}
		var err error
		if part.PendingCosts, part.Gaps, err = notFormedDetailsOf(scanned.pending, scanned.gaps); err != nil {
			return row, err
		}
		row.NotFormed = part
	}
	if scanned.plan == nil {
		var compared []candidateRow
		if scanned.candidates != nil {
			if err := json.Unmarshal(scanned.candidates, &compared); err != nil {
				return row, fmt.Errorf("candidates: %w", err)
			}
		}
		row.Candidates = comparedCandidates(compared)
		return row, nil
	}
	var stored standingPlanRow
	if err := json.Unmarshal(scanned.plan, &stored); err != nil {
		return row, fmt.Errorf("plan: %w", err)
	}
	formed, err := rebuildCataloguePlan(tenant, routeKeyColumns{
		customerAccount:    row.CustomerAccountID,
		shipmentRequest:    row.ShipmentRequestID,
		acceptanceBaseline: row.AcceptanceBaseline,
		declaredParcel:     row.DeclaredParcelID,
		servicePurpose:     row.ServicePurpose,
	}, stored.Plan)
	if err != nil {
		return row, err
	}
	legs, err := catalogueLegsOf(formed)
	if err != nil {
		return row, err
	}
	row.Candidates = comparedCandidates(rowsOfCandidates(formed.Candidates()))
	row.Plan = &ports.ParcelRoutePlanRow{
		Version:       formed.Version().String(),
		Source:        ports.ParcelRoutePlanSource(stored.Source),
		SelectedLine:  selectedLineOf(formed),
		Strategy:      formed.Strategy().String(),
		EffectiveFrom: formed.EffectiveFrom().UTC(),
		Legs:          legs,
		Rerouted:      stored.Rerouted,
		Applicability: stored.State,
	}
	if stored.LeftAt != nil && stored.State != domain.PlanCurrentlyEffective.String() {
		row.Plan.LeftAt = stored.LeftAt.UTC()
	}
	if stored.Basis != nil {
		row.Plan.LeftBasis = *stored.Basis
	}
	return row, nil
}

func comparedCandidates(compared []candidateRow) []ports.RerouteSuggestionCandidateRow {
	rows := make([]ports.RerouteSuggestionCandidateRow, 0, len(compared))
	for _, candidate := range compared {
		rows = append(rows, ports.RerouteSuggestionCandidateRow{ID: candidate.ID, Outcome: candidate.Outcome, Reason: candidate.Reason})
	}
	return rows
}

func standingFacetCounts(ctx context.Context, querier bentopg.Querier, statement string, args []any) (map[string]int64, error) {
	rows, err := querier.Query(ctx, statement, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	found := make(map[string]int64)
	for rows.Next() {
		var value string
		var count int64
		if err := rows.Scan(&value, &count); err != nil {
			return nil, err
		}
		found[value] = count
	}
	return found, rows.Err()
}

// parcelRouteStandingPosition 取一行在这一次排序上的位置。
func parcelRouteStandingPosition(scanned scannedParcelRouteStanding, sortField string) cataloguepage.Position {
	row := scanned.row
	at := row.JudgedAt
	if sortField == "waitingSince" {
		at = row.WaitingSince
	}
	return cataloguepage.Position{
		Value: cataloguepage.FormatInstant(at),
		Identity: []string{
			row.CustomerAccountID, row.ShipmentRequestID, row.AcceptanceBaseline, row.DeclaredParcelID, row.ServicePurpose,
		},
	}
}
