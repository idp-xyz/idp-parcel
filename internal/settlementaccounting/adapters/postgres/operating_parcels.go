package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// operatingParcelPages 把经营结果册的声明落到 operatingParcelSource 导出的列上。
var operatingParcelPages = ports.OperatingParcelPages.MustBind(cataloguepage.Columns{
	Sorts:    map[string]string{"recordedAt": "recorded_at", "scope": "scope_ref"},
	Identity: []string{"scope_ref"},
	Filters: map[string]string{
		"progress": "progress", "loss": "loss", "reason": "reasons", "margin": "margin", "scope": "scope_ref", "customer": "customer",
	},
	MultiValued: []string{"reason"},
	KeywordOr:   "customer",
	Keyword:     []string{"scope_ref"},
})

// operatingParcelSource 把两张本表按包裹并成一行：$1 是租户，$2 是只要等的原因词，$3 是不分摊的原因词，$4 是等确认的那一个，没有就空着，
// $5 是采用的各口径。一口答不出可以缺几样，逐样判：有一样要人补就算要人补；几口之间照 ports.OperatingParcelProgressWords 的次序取头
// 一个，采用了却一行都没有的那一口算等着。loss 与 margin 只看有快照的几口：毛利是表上的列，读面只比正负，不重算。owned 为真才接上包裹
// 所属委托的客户账户，平时不为它多读一本册。
func operatingParcelSource(owned bool) string {
	customer, owner := "NULL::text", ""
	if owned {
		customer = "owner.customer"
		owner = `
	  LEFT JOIN (SELECT parcel.parcel_id, min(request.customer_account_id) AS customer
	               FROM parcel_shipment.shipment_request AS request
	              CROSS JOIN LATERAL unnest(request.declared_parcel_ids) AS parcel(parcel_id)
	              WHERE request.tenant_id = $1
	              GROUP BY parcel.parcel_id) AS owner ON owner.parcel_id = merged.scope_ref`
	}
	return `(SELECT merged.scope_ref, merged.recorded_at, merged.margin, merged.loss, ` + customer + ` AS customer,
	       (ARRAY['TO_FIX', 'WAITING', 'NOT_ALLOCATED', 'ANSWERED'])[merged.step] AS progress,
	       ARRAY(SELECT DISTINCT unnest(merged.estimated_reasons || merged.other_reasons)) AS reasons
	  FROM (SELECT scope_ref,
	               max(recorded_at) AS recorded_at,
	               bool_or(margin_minor IS NOT NULL)::text AS margin,
	               COALESCE(bool_or(margin_minor < 0), false)::text AS loss,
	               LEAST(min(step), CASE WHEN $5::text[] <@ array_agg(basis) THEN 4 ELSE 2 END) AS step,
	               COALESCE(max(reasons) FILTER (WHERE basis = 'ESTIMATED'), '{}') AS estimated_reasons,
	               COALESCE(max(reasons) FILTER (WHERE basis <> 'ESTIMATED'), '{}') AS other_reasons
	          FROM (SELECT scope_ref, basis, recorded_at, margin_minor, 4 AS step, '{}'::text[] AS reasons
	                  FROM settlement_accounting.operating_result
	                 WHERE tenant_id = $1
	                UNION ALL
	                SELECT gap.scope_ref, gap.basis, gap.recorded_at, NULL,
	                       CASE WHEN gap.basis = 'CONFIRMED' AND gap.reasons <@ ($2::text[] || $4::text) THEN 2
	                            WHEN gap.reasons <@ $2::text[] THEN 2
	                            WHEN gap.reasons <@ ($2::text[] || $3::text[]) THEN 3
	                            ELSE 1 END,
	                       gap.reasons
	                  FROM (SELECT scope_ref, basis, recorded_at,
	                               ARRAY(SELECT reason UNION SELECT segment->>'reason' FROM jsonb_array_elements(segments) AS segment) AS reasons
	                          FROM settlement_accounting.direct_operating_disposition
	                         WHERE tenant_id = $1) AS gap) AS answer
	         GROUP BY scope_ref) AS merged` + owner + `) AS parcel`
}

// ListOperatingParcels 先按包裹取页，再把这一页各件的快照与答不出的当前答案各一句取回。
func (catalogue *OperatingCatalogue) ListOperatingParcels(
	ctx context.Context,
	tenant domain.TenantID,
	visible domain.CustomerVisibility,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.OperatingParcelRow], error) {
	fail := func(err error) (cataloguepage.Result[ports.OperatingParcelRow], error) {
		return cataloguepage.Result[ports.OperatingParcelRow]{}, fmt.Errorf("list operating parcels: %w", err)
	}
	if limit < 1 {
		return fail(fmt.Errorf("limit must be positive, got %d", limit))
	}
	adoption, err := catalogue.OperatingBasisAdoption(ctx, tenant)
	if err != nil {
		return fail(err)
	}
	awaited := ""
	if adoption.Estimated {
		awaited = ports.DirectOperatingAwaitsConfirmation
	}
	base, args := cutToVisible("TRUE", []any{
		tenant.String(), ports.DirectOperatingReasonsAt(ports.OperatingParcelWaiting),
		ports.DirectOperatingReasonsAt(ports.OperatingParcelNotAllocated), awaited, adoption.Bases(),
	}, visible, visibleParcelScope("scope_ref"))
	source := operatingParcelSource(len(query.Filters["customer"]) > 0)
	plan, err := operatingParcelPages.Plan(query, base, args, limit)
	if err != nil {
		return fail(err)
	}
	querier, err := catalogue.db.ReadExecutor(ctx)
	if err != nil {
		return fail(err)
	}
	var total int64
	if err := querier.QueryRow(ctx, plan.CountSQL(source), plan.Args...).Scan(&total); err != nil {
		return fail(fmt.Errorf("count: %w", err))
	}
	rows, err := querier.Query(ctx, plan.PageSQL("scope_ref, recorded_at, progress", source), plan.PageArgs...)
	if err != nil {
		return fail(err)
	}
	defer rows.Close()
	entries, scopes := make([]ports.OperatingParcelRow, 0, limit), make([]string, 0, limit)
	for rows.Next() {
		var row ports.OperatingParcelRow
		if err := rows.Scan(&row.Scope, &row.RecordedAt, &row.Progress); err != nil {
			return fail(err)
		}
		row.RecordedAt = row.RecordedAt.UTC()
		entries, scopes = append(entries, row), append(scopes, row.Scope)
	}
	if err := rows.Err(); err != nil {
		return fail(err)
	}
	rows.Close()
	results, err := operatingResultsOf(ctx, querier, tenant, scopes)
	if err != nil {
		return fail(err)
	}
	dispositions, err := directDispositionsOf(ctx, querier, tenant, scopes)
	if err != nil {
		return fail(err)
	}
	for index := range entries {
		entries[index].Results, entries[index].Dispositions = results[entries[index].Scope], dispositions[entries[index].Scope]
	}
	page, err := cataloguepage.Finish(query, entries, limit, total,
		func(row ports.OperatingParcelRow, sortField string) cataloguepage.Position {
			position := cataloguepage.Position{Value: row.Scope, Identity: []string{row.Scope}}
			if sortField == "recordedAt" {
				position.Value = cataloguepage.FormatInstant(row.RecordedAt)
			}
			return position
		})
	if err != nil {
		return fail(err)
	}
	if page.Facets, err = countFacets(ctx, querier, operatingParcelPages, query, base, args, source); err != nil {
		return fail(err)
	}
	return page, nil
}

// operatingResultsOf 取回这几件包裹各口径的毛利快照，按包裹归拢。
func operatingResultsOf(ctx context.Context, querier bentopg.Querier, tenant domain.TenantID, scopes []string) (map[string][]ports.OperatingResultCatalogueRow, error) {
	fail := func(err error) (map[string][]ports.OperatingResultCatalogueRow, error) {
		return nil, fmt.Errorf("results: %w", err)
	}
	rows, err := querier.Query(ctx,
		`SELECT scope_ref, period_ref, basis, currency, margin_minor, version, as_of, corrects, recorded_at, components
		   FROM settlement_accounting.operating_result
		  WHERE tenant_id = $1 AND scope_ref = ANY($2)
		  ORDER BY scope_ref, period_ref, basis`,
		tenant.String(), scopes)
	if err != nil {
		return fail(err)
	}
	defer rows.Close()
	entries, sources := []ports.OperatingResultCatalogueRow{}, []string{}
	for rows.Next() {
		var (
			row            ports.OperatingResultCatalogueRow
			asOf           time.Time
			corrects       *string
			recordedAt     time.Time
			componentsJSON []byte
		)
		if err := rows.Scan(
			&row.Scope, &row.Period, &row.Basis, &row.Currency, &row.MarginMinor,
			&row.Version, &asOf, &corrects, &recordedAt, &componentsJSON,
		); err != nil {
			return fail(err)
		}
		row.AsOf = asOf.UTC()
		row.Corrects = catalogueText(corrects)
		row.RecordedAt = recordedAt.UTC()

		// 词形复用写侧的 componentRow：组成列由它写下，读回换一套字段名就等于在同一
		// 列上摆了两份契约，其中一份没有任何东西在守。
		var documents []componentRow
		if err := json.Unmarshal(componentsJSON, &documents); err != nil {
			return fail(fmt.Errorf("组成集解码：%w", err))
		}
		row.Components = make([]ports.OperatingComponentEntry, 0, len(documents))
		for _, document := range documents {
			sources = append(sources, document.Source)
			row.Components = append(row.Components, ports.OperatingComponentEntry{
				Source:      document.Source,
				Role:        document.Role,
				Effect:      document.Effect,
				AmountMinor: document.AmountMinor,
				Conversion:  document.Conversion.domain(),
				Allocation:  document.Allocation.domain(),
			})
		}
		entries = append(entries, row)
	}
	if err := rows.Err(); err != nil {
		return fail(err)
	}
	rows.Close()
	labels, err := labelsOf(ctx, querier, tenant, sources)
	if err != nil {
		return fail(err)
	}
	found := map[string][]ports.OperatingResultCatalogueRow{}
	for _, row := range entries {
		for index := range row.Components {
			component := &row.Components[index]
			label := labels[component.Source]
			component.Supplier, component.FeeItem, component.Segment, component.Declaration = label.supplier, label.feeItem, label.segment, label.declaration
		}
		found[row.Scope] = append(found[row.Scope], row)
	}
	return found, nil
}

// directDispositionsOf 取回这几件包裹答不出毛利的当前答案，按包裹归拢。
func directDispositionsOf(ctx context.Context, querier bentopg.Querier, tenant domain.TenantID, scopes []string) (map[string][]ports.DirectOperatingDispositionRecord, error) {
	rows, err := querier.Query(ctx,
		`SELECT scope_ref, basis, disposition, reason, segments, recorded_at
		   FROM settlement_accounting.direct_operating_disposition
		  WHERE tenant_id = $1 AND scope_ref = ANY($2)
		  ORDER BY scope_ref, basis`,
		tenant.String(), scopes)
	if err != nil {
		return nil, fmt.Errorf("dispositions: %w", err)
	}
	defer rows.Close()
	found := map[string][]ports.DirectOperatingDispositionRecord{}
	for rows.Next() {
		var record ports.DirectOperatingDispositionRecord
		var segments []byte
		if err := rows.Scan(&record.Scope, &record.Basis, &record.Disposition, &record.Reason, &segments, &record.RecordedAt); err != nil {
			return nil, fmt.Errorf("dispositions: %w", err)
		}
		if record.Segments, err = segmentGapsFrom(segments); err != nil {
			return nil, fmt.Errorf("dispositions: segments: %w", err)
		}
		record.RecordedAt = record.RecordedAt.UTC()
		found[record.Scope] = append(found[record.Scope], record)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("dispositions: %w", err)
	}
	return found, nil
}
