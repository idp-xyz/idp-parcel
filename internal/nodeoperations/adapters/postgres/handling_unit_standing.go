package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/nodeoperations/domain"
	"go.idp.xyz/idp-parcel/internal/nodeoperations/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
)

var _ ports.HandlingUnitStandingRead = (*ReviewCatalogue)(nil)

// handlingUnitStandingSource 是总数、分面与取页共用的前半句，租户占 $1。每件作业实物一行：身份看各条判断链的当前有效版本，在不在网点
// 看它有过的各份控制（来处与折叠同 LoadParcelControls），称没称看有没有仍有效的实际测量。三样各先按实物收成一行再联，按 nextStep
// 筛与数分面要看全部的件。本次服务了结了没有读托运发布的 ended_parcel，本上下文不另记。
var handlingUnitStandingSource = fmt.Sprintf(`WITH judged AS (
	SELECT r.intake ->> 'unit' AS unit, r.source_id, r.identity_conflict, r.intake ->> 'association' AS association, r.recorded_at,
	       (r.intake ->> 'receivedAt')::timestamptz AS received_at,
	       jsonb_array_length(r.service_markers) > 0 AS marked,
	       %[1]s AS control,
	       concat_ws(' ', r.source_id, r.intake ->> 'deliveredBy', r.intake ->> 'node',
	                 r.source_document ->> 'mark', r.source_document ->> 'supplementary_mark') AS searched,
	       %[2]s AS current
	  FROM node_operations.reception AS r
	 WHERE r.tenant_id = $1 AND r.kind IN ('INTAKE_FORMED', 'PENDING_IDENTIFICATION')
), received AS (
	SELECT unit, max(received_at) AS received_at, string_agg(DISTINCT searched, ' ') AS searched,
	       count(DISTINCT association) FILTER (WHERE current) AS parcels,
	       min(association) FILTER (WHERE current) AS parcel,
	       COALESCE(bool_or(identity_conflict) FILTER (WHERE current), false) AS conflicted,
	       COALESCE(bool_or(marked) FILTER (WHERE current), false) AS marked,
	       min(recorded_at) FILTER (WHERE current AND identity_conflict) AS conflicted_at,
	       max(recorded_at) FILTER (WHERE current) AS judged_at,
	       min(received_at) FILTER (WHERE current) AS unidentified_since
	  FROM judged
	 GROUP BY unit
), held AS (
	SELECT DISTINCT ON (unit) unit, control ->> 'node' AS node, control ->> 'kind' AS kind,
	       (control ->> 'establishedAt')::timestamptz AS established_at,
	       (control ->> 'releasedAt')::timestamptz AS released_at, COALESCE(control ->> 'releasedBy', '') AS released_by
	  FROM (SELECT unit, control FROM judged
	        UNION ALL
	        SELECT t.unit, node_operations.control_with_transfer_out(t.tenant_id, jsonb_build_object(
	                   'unit', t.unit, 'node', t.node, 'kind', t.control_kind, 'basis', t.control_basis,
	                   'establishedAt', t.control_established_at))
	          FROM node_operations.physical_control_transition AS t
	         WHERE t.tenant_id = $1 AND t.direction = 'IN' AND t.outcome = 'ADVANCED') AS controls
	 ORDER BY unit, (control ->> 'releasedAt') IS NULL DESC, (control ->> 'establishedAt')::timestamptz DESC, control ->> 'basis'
), weighed AS (
	SELECT object_id AS unit, count(*) AS measured
	  FROM node_operations.actual_measurement
	 WHERE tenant_id = $1 AND object_kind = 'HANDLING_UNIT' AND NOT %[3]s
	 GROUP BY object_id
), stepped AS (
	SELECT received.*, held.node, held.kind, held.established_at, held.released_at, held.released_by,
	       COALESCE(weighed.measured, 0) AS measured, COALESCE(ended.ended_by, '') AS service_ended,
	       CASE WHEN received.conflicted OR received.parcels > 1 THEN '%[4]s'
	            WHEN received.parcels = 0 THEN '%[5]s'
	            WHEN held.released_at IS NULL AND weighed.unit IS NULL AND NOT received.marked AND ended.ended_parcel IS NULL THEN '%[6]s'
	            ELSE '%[7]s'
	       END AS next_step
	  FROM received
	  JOIN held ON held.unit = received.unit
	  LEFT JOIN weighed ON weighed.unit = received.unit
	  LEFT JOIN parcel_shipment.ended_parcel ended ON ended.tenant_id = $1 AND received.parcels = 1 AND ended.ended_parcel = received.parcel
), standings AS (
	SELECT stepped.*, (released_at IS NULL)::text AS in_hand,
	       CASE WHEN parcels = 1 THEN parcel ELSE '' END AS only_parcel,
	       CASE next_step WHEN '%[4]s' THEN COALESCE(conflicted_at, judged_at)
	                      WHEN '%[5]s' THEN unidentified_since
	                      ELSE established_at END AS waiting_since
	  FROM stepped
) `,
	`node_operations.control_with_transfer_out(r.tenant_id, r.control)`, currentJudgmentPredicate, measurementInvalidatedPredicate,
	ports.HandlingUnitDesignate, ports.HandlingUnitIdentify, ports.HandlingUnitWeigh, ports.HandlingUnitNone)

var handlingUnitStandingPages = ports.HandlingUnitStandingPages.MustBind(cataloguepage.Columns{
	Sorts:    map[string]string{"receivedAt": "received_at", "waitingSince": "waiting_since"},
	Identity: []string{"unit"},
	Filters: map[string]string{
		"nextStep": "next_step", "inHand": "in_hand", "node": "node", "parcel": "only_parcel", "unit": "unit",
	},
	Keyword:   []string{"unit", "searched"},
	KeywordOr: "parcel",
})

// visibleHandlingUnit 判一件实物：它各条链的当前有效版本都看得见才算，逐版的判法同收寄册。
var visibleHandlingUnit = `NOT EXISTS (
	SELECT 1 FROM node_operations.reception AS r
	 WHERE r.tenant_id = $1 AND r.intake IS NOT NULL AND (r.intake ->> 'unit') = standings.unit
	   AND ` + currentJudgmentPredicate + `
	   AND NOT COALESCE((` + visibleReception("r.intake", "r.candidates") + `), false))`

// ListHandlingUnitStandings 上列网点收到的每件货，按查询的筛选、q 与排序取游标之后的一页；链头、所在的集运单元与最近一条实际测量只为
// 本页的实物取。
func (catalogue *ReviewCatalogue) ListHandlingUnitStandings(
	ctx context.Context,
	tenant domain.TenantID, customers customerscope.Visibility,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.HandlingUnitStandingRow], error) {
	fail := func(err error) (cataloguepage.Result[ports.HandlingUnitStandingRow], error) {
		return cataloguepage.Result[ports.HandlingUnitStandingRow]{}, fmt.Errorf("list handling unit standings: %w", err)
	}
	if limit <= 0 {
		return fail(fmt.Errorf("limit must be positive, got %d", limit))
	}
	base, args := customers.Cut("", []any{tenant.String()}, visibleHandlingUnit)
	plan, err := handlingUnitStandingPages.Plan(query, base, args, limit)
	if err != nil {
		return fail(err)
	}
	facetPlans, err := handlingUnitStandingPages.FacetPlans(query, base, args)
	if err != nil {
		return fail(err)
	}
	querier, err := catalogue.db.ReadExecutor(ctx)
	if err != nil {
		return fail(err)
	}
	var total int64
	if err := querier.QueryRow(ctx, handlingUnitStandingSource+plan.CountSQL("standings"), plan.Args...).Scan(&total); err != nil {
		return fail(fmt.Errorf("count: %w", err))
	}
	facets, err := facetCounts(ctx, querier, handlingUnitStandingSource, "standings", facetPlans)
	if err != nil {
		return fail(err)
	}

	rows, err := querier.Query(ctx, handlingUnitStandingSource+plan.PageSQL(
		`unit, next_step, waiting_since, received_at, only_parcel, node, kind, established_at, released_at, released_by, measured, service_ended`,
		"standings"), plan.PageArgs...)
	if err != nil {
		return fail(err)
	}
	defer rows.Close()
	fetched := make([]ports.HandlingUnitStandingRow, 0, limit+1)
	for rows.Next() {
		var (
			row        ports.HandlingUnitStandingRow
			nextStep   string
			releasedAt *time.Time
		)
		if err := rows.Scan(&row.Unit, &nextStep, &row.WaitingSince, &row.ReceivedAt, &row.Parcel,
			&row.Control.Node, &row.Control.Kind, &row.Control.EstablishedAt, &releasedAt, &row.Control.ReleasedBy,
			&row.Measured, &row.ServiceEnded); err != nil {
			return fail(err)
		}
		row.NextStep = ports.HandlingUnitNextStep(nextStep)
		row.WaitingSince, row.ReceivedAt = row.WaitingSince.UTC(), row.ReceivedAt.UTC()
		row.Control.EstablishedAt = row.Control.EstablishedAt.UTC()
		if releasedAt != nil {
			utc := releasedAt.UTC()
			row.Control.ReleasedAt = &utc
		}
		fetched = append(fetched, row)
	}
	if err := rows.Err(); err != nil {
		return fail(err)
	}
	rows.Close()
	page, err := cataloguepage.Finish(query, fetched, limit, total,
		func(row ports.HandlingUnitStandingRow, sortField string) cataloguepage.Position {
			at := row.ReceivedAt
			if sortField == "waitingSince" {
				at = row.WaitingSince
			}
			return cataloguepage.Position{Value: cataloguepage.FormatInstant(at), Identity: []string{row.Unit}}
		})
	if err != nil {
		return fail(err)
	}
	page.Facets = facets
	if len(page.Rows) == 0 {
		return page, nil
	}
	if err := fillHandlingUnits(ctx, querier, tenant, customers, page.Rows); err != nil {
		return fail(err)
	}
	return page, nil
}

// fillHandlingUnits 给这一页的实物补上链头、所在的集运单元与最近一条仍有效的实际测量。
func fillHandlingUnits(ctx context.Context, querier bentopg.Querier, tenant domain.TenantID, customers customerscope.Visibility, page []ports.HandlingUnitStandingRow) error {
	units := make([]string, len(page))
	at := make(map[string]*ports.HandlingUnitStandingRow, len(page))
	for index := range page {
		units[index] = page[index].Unit
		at[page[index].Unit] = &page[index]
	}
	heads, err := querier.Query(ctx,
		`SELECT `+unidentifiedItemColumns+`,
		        r.kind, r.intake ->> 'deliveredBy', r.service_markers, r.service_result_check,
		        COALESCE(r.source_document ->> 'entered_by', ''), COALESCE(r.source_document ->> 'original_document', ''),
		        r.disposition_document
		   FROM node_operations.reception AS r
		  WHERE r.tenant_id = $1
		    AND r.kind IN ('INTAKE_FORMED', 'PENDING_IDENTIFICATION')
		    AND (r.intake ->> 'unit') = ANY($2)
		    AND `+currentJudgmentPredicate+`
		  ORDER BY (r.intake ->> 'receivedAt')::timestamptz DESC, r.source_id`,
		tenant.String(), units)
	if err != nil {
		return fmt.Errorf("heads: %w", err)
	}
	defer heads.Close()
	for heads.Next() {
		var (
			head                   ports.HandlingUnitHead
			markers, disposition   []byte
			serviceResultCheckName *string
		)
		head.UnidentifiedItemCatalogueRow, err = scanUnidentifiedItem(trailingRow{row: heads, tail: []any{
			&head.Kind, &head.DeliveredBy, &markers, &serviceResultCheckName, &head.EnteredBy, &head.OriginalDocument, &disposition,
		}})
		if err != nil {
			return fmt.Errorf("heads: %w", err)
		}
		if err := json.Unmarshal(markers, &head.ServiceMarkers); err != nil {
			return fmt.Errorf("source %q: %w", head.SourceID, err)
		}
		if head.ServiceResultCheck, err = serviceResultCheckFrom(serviceResultCheckName); err != nil {
			return fmt.Errorf("source %q: %w", head.SourceID, err)
		}
		if len(disposition) > 0 {
			if head.Disposition, err = domain.ParseIdentityDisposition(disposition); err != nil {
				return fmt.Errorf("source %q: %w", head.SourceID, err)
			}
		}
		row := at[head.Unit]
		row.Heads = append(row.Heads, head)
	}
	if err := heads.Err(); err != nil {
		return fmt.Errorf("heads: %w", err)
	}
	heads.Close()
	if err := hideOthersCandidates(ctx, querier, tenant, customers, page); err != nil {
		return fmt.Errorf("candidates: %w", err)
	}

	contained, err := querier.Query(ctx,
		`SELECT member_id, unit_id FROM node_operations.containment_current WHERE tenant_id = $1 AND member_id = ANY($2)`,
		tenant.String(), units)
	if err != nil {
		return fmt.Errorf("containment: %w", err)
	}
	defer contained.Close()
	for contained.Next() {
		var member, parent string
		if err := contained.Scan(&member, &parent); err != nil {
			return fmt.Errorf("containment: %w", err)
		}
		at[member].ContainedIn = parent
	}
	if err := contained.Err(); err != nil {
		return fmt.Errorf("containment: %w", err)
	}
	contained.Close()

	measurements, err := querier.Query(ctx,
		`SELECT DISTINCT ON (object_id) `+measurementCatalogueColumns+`
		   FROM `+actualMeasurementRegister+`
		  WHERE tenant_id = $1 AND object_kind = 'HANDLING_UNIT' AND object_id = ANY($2) AND NOT `+measurementInvalidatedPredicate+`
		  ORDER BY object_id, occurred_at DESC, source_id DESC`,
		tenant.String(), units)
	if err != nil {
		return fmt.Errorf("measurements: %w", err)
	}
	defer measurements.Close()
	for measurements.Next() {
		measurement, err := scanMeasurementCatalogueRow(measurements)
		if err != nil {
			return err
		}
		at[measurement.ObjectID].Measurement = &measurement
	}
	if err := measurements.Err(); err != nil {
		return fmt.Errorf("measurements: %w", err)
	}
	return nil
}

// hideOthersCandidates 去掉链头上看不见的候选与处置时排除的包裹。已关联的一件按关联上的那件包裹判看不看得见，它当时的候选里可以有
// 别家的包裹。
func hideOthersCandidates(ctx context.Context, querier bentopg.Querier, tenant domain.TenantID, customers customerscope.Visibility, page []ports.HandlingUnitStandingRow) error {
	if customers.All() {
		return nil
	}
	named := []string{}
	for _, row := range page {
		for _, head := range row.Heads {
			named = append(named, head.Candidates...)
			for _, excluded := range head.Disposition.Excluded {
				named = append(named, excluded.String())
			}
		}
	}
	if len(named) == 0 {
		return nil
	}
	condition, args := customers.Condition([]any{tenant.String(), named}, customerscope.Parcel("named.parcel"))
	rows, err := querier.Query(ctx, `SELECT DISTINCT named.parcel FROM unnest($2::text[]) AS named(parcel) WHERE `+condition, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	seen := make(map[string]bool)
	for rows.Next() {
		var parcel string
		if err := rows.Scan(&parcel); err != nil {
			return err
		}
		seen[parcel] = true
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for _, row := range page {
		for index := range row.Heads {
			head := &row.Heads[index]
			head.Candidates = slices.DeleteFunc(head.Candidates, func(parcel string) bool { return !seen[parcel] })
			head.Disposition.Excluded = slices.DeleteFunc(head.Disposition.Excluded, func(parcel domain.ParcelAssociationReference) bool {
				return !seen[parcel.String()]
			})
		}
	}
	return nil
}

// facetCounts 逐维数分面；source 是取数共用的前半句，table 是从哪张表上数。
func facetCounts(ctx context.Context, querier bentopg.Querier, source, table string, plans []cataloguepage.FacetPlan) (cataloguepage.Facets, error) {
	facets := make(cataloguepage.Facets, len(plans))
	for _, plan := range plans {
		rows, err := querier.Query(ctx, source+plan.SQL(table), plan.Args...)
		if err != nil {
			return nil, fmt.Errorf("facet %s: %w", plan.Dimension, err)
		}
		found := make(map[string]int64)
		for rows.Next() {
			var value string
			var count int64
			if err := rows.Scan(&value, &count); err != nil {
				rows.Close()
				return nil, fmt.Errorf("facet %s: %w", plan.Dimension, err)
			}
			found[value] = count
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return nil, fmt.Errorf("facet %s: %w", plan.Dimension, err)
		}
		facets[plan.Dimension] = plan.Counts(found)
	}
	return facets, nil
}
