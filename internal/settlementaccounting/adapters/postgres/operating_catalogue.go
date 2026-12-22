package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// OperatingCatalogue 实现 ports.OperatingCatalogueRead：经营结果快照册与成本分摊册的
// 列表读面（ADR-0077，票 admin-skeleton-closure-batch/04）。读的就是 0005 的两张本表。
//
// 组成与份额两列 jsonb 原样取回再逐项转写，**不在库内求和**：毛利与未分摊余额都已经
// 是表上的列，读口重算一遍就成了第二处定义，且两处一旦不一致，页面上看到的会是读口
// 那个没人验过的数。写口重建时复验组成与毛利是否相符，那道门在写侧，读口不代守。
//
// 两册各一条语句：它们之间没有行级从属关系（分摊不挂在某个指标快照下），拼成一条
// 只会造出一个笛卡尔积。两册各按自己的声明取页（ports.OperatingResultPages、
// ports.CostAllocationPages），总数另数一句，是此刻的大概。
type OperatingCatalogue struct {
	db *bentopg.DB
}

func NewOperatingCatalogue(db *bentopg.DB) (*OperatingCatalogue, error) {
	if db == nil {
		return nil, fmt.Errorf("settlement accounting postgres: db is nil")
	}
	return &OperatingCatalogue{db: db}, nil
}

var _ ports.OperatingCatalogueRead = (*OperatingCatalogue)(nil)

// operatingResultPages 把经营结果册的声明落到列上。缺省序按口径三件（范围、账期、基准）升序：同一范围同一账期的三个口径
// 相邻，「预估与已确认差在哪」在页面上才对得起来。
var operatingResultPages = ports.OperatingResultPages.MustBind(cataloguepage.Columns{
	Sorts:    map[string]string{"scope": "scope_ref", "recordedAt": "recorded_at"},
	Identity: []string{"scope_ref", "period_ref", "basis"},
	Filters:  map[string]string{"basis": "basis", "scope": "scope_ref"},
	Keyword:  []string{"scope_ref", "period_ref", "version"},
})

func (catalogue *OperatingCatalogue) ListOperatingResults(
	ctx context.Context,
	tenant domain.TenantID,
	visible domain.CustomerVisibility,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.OperatingResultCatalogueRow], error) {
	fail := func(err error) (cataloguepage.Result[ports.OperatingResultCatalogueRow], error) {
		return cataloguepage.Result[ports.OperatingResultCatalogueRow]{}, fmt.Errorf("list operating results: %w", err)
	}
	if limit < 1 {
		return fail(fmt.Errorf("limit must be positive, got %d", limit))
	}
	base, args := cutToVisible("tenant_id = $1", []any{tenant.String()}, visible, visibleParcelScope("scope_ref"))
	plan, err := operatingResultPages.Plan(query, base, args, limit)
	if err != nil {
		return fail(err)
	}
	querier, err := catalogue.db.ReadExecutor(ctx)
	if err != nil {
		return fail(err)
	}
	const source = `settlement_accounting.operating_result`
	var total int64
	if err := querier.QueryRow(ctx, plan.CountSQL(source), plan.Args...).Scan(&total); err != nil {
		return fail(fmt.Errorf("count: %w", err))
	}
	rows, err := querier.Query(ctx, plan.PageSQL(
		`scope_ref, period_ref, basis, currency, margin_minor, version, as_of,
		        corrects, recorded_at, components`, source), plan.PageArgs...)
	if err != nil {
		return fail(err)
	}
	defer rows.Close()

	entries := make([]ports.OperatingResultCatalogueRow, 0, limit)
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
		components := make([]ports.OperatingComponentEntry, 0, len(documents))
		for _, document := range documents {
			components = append(components, ports.OperatingComponentEntry{
				Source:      document.Source,
				Role:        document.Role,
				Effect:      document.Effect,
				AmountMinor: document.AmountMinor,
				Conversion:  document.Conversion.domain(),
				Allocation:  document.Allocation.domain(),
			})
		}
		row.Components = components
		entries = append(entries, row)
	}
	if err := rows.Err(); err != nil {
		return fail(err)
	}
	rows.Close()
	if err := labelComponents(ctx, querier, tenant, entries); err != nil {
		return fail(err)
	}
	page, err := cataloguepage.Finish(query, entries, limit, total,
		func(row ports.OperatingResultCatalogueRow, sortField string) cataloguepage.Position {
			position := cataloguepage.Position{Value: row.Scope, Identity: []string{row.Scope, row.Period, row.Basis}}
			if sortField == "recordedAt" {
				position.Value = cataloguepage.FormatInstant(row.RecordedAt)
			}
			return position
		})
	if err != nil {
		return fail(err)
	}
	return page, nil
}

// componentLabelSQL 对着组成项的来源查回认它用的几格。来源是客户费用、供应商预期成本、人工登记的成本、审核应付或贷项的标识
// （写侧组成项取的就是这几种，parcel_direct_facts.go 的各条取数语句）；应付与贷项经它所依的那一版预期成本或人工登记的成本
// 认供应商与费用项目。预期成本计的是实际履约的运输发生项时，发生项的范围就是段；计的是报关发生项时，范围是报关批次。
// 预期成本上没记供应商的旧版取发生项上的承运方。$2 是这一页各组成项的来源，查不到的不出行。
const componentLabelSQL = `
WITH wanted AS (SELECT DISTINCT unnest($2::text[]) AS source),
keyed AS (
    SELECT wanted.source, wanted.source AS cost_key
      FROM wanted
    UNION ALL
    SELECT wanted.source, payable.expected_version
      FROM wanted
      JOIN settlement_accounting.audited_payable AS payable
        ON payable.tenant_id = $1 AND payable.payable_id = wanted.source
    UNION ALL
    SELECT wanted.source, payable.expected_version
      FROM wanted
      JOIN settlement_accounting.supplier_credit_note AS note
        ON note.tenant_id = $1 AND note.note_id || '@' || note.note_version = wanted.source
      JOIN settlement_accounting.audited_payable AS payable
        ON payable.tenant_id = note.tenant_id AND payable.payable_id = note.payable_id
),
labelled AS (
    SELECT keyed.source,
           COALESCE(cost.supplier_party_ref, transport.provider_ref, customs.provider_ref, '') AS supplier,
           cost.fee_item,
           COALESCE(transport.scope_ref, '') AS segment,
           COALESCE(customs.scope_ref, '') AS declaration
      FROM keyed
      JOIN settlement_accounting.supplier_expected_cost AS cost
        ON cost.tenant_id = $1 AND cost.version = keyed.cost_key
      LEFT JOIN transport_fulfillment.transport_charge_occurrence AS transport
        ON transport.tenant_id = cost.tenant_id AND transport.occurrence_ref = cost.occurrence_id
       AND transport.validity_version = cost.occurrence_version AND transport.reason = 'ACTUAL_FULFILLMENT'
      LEFT JOIN customs_compliance.customs_charge_occurrence AS customs
        ON customs.tenant_id = cost.tenant_id AND customs.occurrence_ref = cost.occurrence_id
       AND customs.validity_version = cost.occurrence_version
    UNION ALL
    SELECT keyed.source, adjustment.supplier_ref, adjustment.fee_item, '', COALESCE(adjustment.declaration_ref, '')
      FROM keyed
      JOIN settlement_accounting.supplier_cost_adjustment AS adjustment
        ON adjustment.tenant_id = $1 AND adjustment.version = keyed.cost_key
    UNION ALL
    SELECT wanted.source, '', charge.fee_item, '', ''
      FROM wanted
      JOIN settlement_accounting.customer_charge AS charge
        ON charge.tenant_id = $1 AND charge.charge_id = wanted.source
)
SELECT DISTINCT ON (source) source, supplier, fee_item, segment, declaration
  FROM labelled
 ORDER BY source`

type componentLabel struct{ supplier, feeItem, segment, declaration string }

// labelComponents 给这一页各组成项填上认它用的几格，一页一句。
func labelComponents(ctx context.Context, querier directAmountQuery, tenant domain.TenantID, entries []ports.OperatingResultCatalogueRow) error {
	sources := []string{}
	for _, row := range entries {
		for _, component := range row.Components {
			sources = append(sources, component.Source)
		}
	}
	if len(sources) == 0 {
		return nil
	}
	rows, err := querier.Query(ctx, componentLabelSQL, tenant.String(), sources)
	if err != nil {
		return fmt.Errorf("component labels: %w", err)
	}
	defer rows.Close()
	labels := map[string]componentLabel{}
	for rows.Next() {
		var source string
		var label componentLabel
		if err := rows.Scan(&source, &label.supplier, &label.feeItem, &label.segment, &label.declaration); err != nil {
			return fmt.Errorf("component labels: %w", err)
		}
		labels[source] = label
	}
	if err := rows.Err(); err != nil {
		return fmt.Errorf("component labels: %w", err)
	}
	for rowIndex := range entries {
		for componentIndex := range entries[rowIndex].Components {
			component := &entries[rowIndex].Components[componentIndex]
			label := labels[component.Source]
			component.Supplier, component.FeeItem, component.Segment, component.Declaration = label.supplier, label.feeItem, label.segment, label.declaration
		}
	}
	return nil
}

// costAllocationPages 把成本分摊册的声明落到列上。
var costAllocationPages = ports.CostAllocationPages.MustBind(cataloguepage.Columns{
	Sorts:    map[string]string{"allocation": "allocation_id", "recordedAt": "recorded_at"},
	Identity: []string{"allocation_id"},
	Keyword:  []string{"allocation_id", "source_ref", "rule_ref"},
})

func (catalogue *OperatingCatalogue) ListCostAllocations(
	ctx context.Context,
	tenant domain.TenantID,
	visible domain.CustomerVisibility,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.CostAllocationCatalogueRow], error) {
	fail := func(err error) (cataloguepage.Result[ports.CostAllocationCatalogueRow], error) {
		return cataloguepage.Result[ports.CostAllocationCatalogueRow]{}, fmt.Errorf("list cost allocations: %w", err)
	}
	if limit < 1 {
		return fail(fmt.Errorf("limit must be positive, got %d", limit))
	}
	base, args := cutToVisible("tenant_id = $1", []any{tenant.String()}, visible, visibleAllocationCondition)
	plan, err := costAllocationPages.Plan(query, base, args, limit)
	if err != nil {
		return fail(err)
	}
	querier, err := catalogue.db.ReadExecutor(ctx)
	if err != nil {
		return fail(err)
	}
	const source = `settlement_accounting.cost_allocation`
	var total int64
	if err := querier.QueryRow(ctx, plan.CountSQL(source), plan.Args...).Scan(&total); err != nil {
		return fail(fmt.Errorf("count: %w", err))
	}
	rows, err := querier.Query(ctx, plan.PageSQL(
		`allocation_id, source_ref, source_minor, currency, rule_ref,
		        unallocated_minor, version, allocated_at, corrects, recorded_at, portions`, source), plan.PageArgs...)
	if err != nil {
		return fail(err)
	}
	defer rows.Close()

	entries := make([]ports.CostAllocationCatalogueRow, 0, limit)
	for rows.Next() {
		var (
			row          ports.CostAllocationCatalogueRow
			allocatedAt  time.Time
			corrects     *string
			recordedAt   time.Time
			portionsJSON []byte
		)
		if err := rows.Scan(
			&row.Allocation, &row.Source, &row.SourceMinor, &row.Currency, &row.Rule,
			&row.UnallocatedMinor, &row.Version, &allocatedAt, &corrects, &recordedAt,
			&portionsJSON,
		); err != nil {
			return fail(err)
		}
		row.AllocatedAt = allocatedAt.UTC()
		row.Corrects = catalogueText(corrects)
		row.RecordedAt = recordedAt.UTC()

		// 词形复用写侧的 portionRow，理由同组成集那句。
		var documents []portionRow
		if err := json.Unmarshal(portionsJSON, &documents); err != nil {
			return fail(fmt.Errorf("份额集解码：%w", err))
		}
		portions := make([]ports.AllocationPortionEntry, 0, len(documents))
		for _, document := range documents {
			portions = append(portions, ports.AllocationPortionEntry{
				Target:      document.Target,
				AmountMinor: document.AmountMinor,
			})
		}
		row.Portions = portions
		entries = append(entries, row)
	}
	if err := rows.Err(); err != nil {
		return fail(err)
	}
	page, err := cataloguepage.Finish(query, entries, limit, total,
		func(row ports.CostAllocationCatalogueRow, sortField string) cataloguepage.Position {
			position := cataloguepage.Position{Value: row.Allocation, Identity: []string{row.Allocation}}
			if sortField == "recordedAt" {
				position.Value = cataloguepage.FormatInstant(row.RecordedAt)
			}
			return position
		})
	if err != nil {
		return fail(err)
	}
	return page, nil
}

func (catalogue *OperatingCatalogue) OperatingBasisAdoption(
	ctx context.Context,
	tenant domain.TenantID,
) (ports.OperatingBasisAdoptionAnswer, error) {
	querier, err := catalogue.db.ReadExecutor(ctx)
	if err != nil {
		return ports.OperatingBasisAdoptionAnswer{}, fmt.Errorf("operating basis adoption: %w", err)
	}
	var estimated, confirmed bool
	err = querier.QueryRow(ctx,
		`SELECT adopt_estimated, adopt_confirmed
		   FROM settlement_accounting.operating_basis_adoption
		  WHERE tenant_id = $1`,
		tenant.String(),
	).Scan(&estimated, &confirmed)
	if errors.Is(err, pgx.ErrNoRows) {
		return ports.OperatingBasisAdoptionAnswer{}, nil
	}
	if err != nil {
		return ports.OperatingBasisAdoptionAnswer{}, fmt.Errorf("operating basis adoption: %w", err)
	}
	return ports.OperatingBasisAdoptionAnswer{Configured: true, Estimated: estimated, Confirmed: confirmed}, nil
}

func (catalogue *OperatingCatalogue) ListDirectOperatingDispositions(
	ctx context.Context,
	tenant domain.TenantID,
	visible domain.CustomerVisibility,
	filter ports.DirectOperatingDispositionFilter,
) ([]ports.DirectOperatingDispositionRecord, error) {
	querier, err := catalogue.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("list direct operating dispositions: %w", err)
	}
	// 检索词用 strpos 比字面包含，与快照那边 ILIKE 的字面包含同义，又不用转义通配符。
	condition, args := cutToVisible(`tenant_id = $1
		    AND (cardinality($2::text[]) = 0 OR scope_ref = ANY($2))
		    AND (cardinality($3::text[]) = 0 OR basis = ANY($3))
		    AND ($4 = '' OR strpos(lower(scope_ref), lower($4)) > 0)`,
		[]any{tenant.String(), nonNilStrings(filter.Scopes), nonNilStrings(filter.Bases), filter.Keyword},
		visible, visibleParcelScope("scope_ref"))
	rows, err := querier.Query(ctx,
		`SELECT scope_ref, basis, disposition, reason, segments, recorded_at
		   FROM settlement_accounting.direct_operating_disposition
		  WHERE `+condition+`
		  ORDER BY scope_ref, basis`,
		args...,
	)
	if err != nil {
		return nil, fmt.Errorf("list direct operating dispositions: %w", err)
	}
	defer rows.Close()
	records := []ports.DirectOperatingDispositionRecord{}
	for rows.Next() {
		var record ports.DirectOperatingDispositionRecord
		var segments []byte
		if err := rows.Scan(&record.Scope, &record.Basis, &record.Disposition, &record.Reason, &segments, &record.RecordedAt); err != nil {
			return nil, fmt.Errorf("list direct operating dispositions: %w", err)
		}
		if record.Segments, err = segmentGapsFrom(segments); err != nil {
			return nil, fmt.Errorf("list direct operating dispositions: segments: %w", err)
		}
		record.RecordedAt = record.RecordedAt.UTC()
		records = append(records, record)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list direct operating dispositions: %w", err)
	}
	return records, nil
}

// nonNilStrings 让空筛选落成空数组而不是 NULL：cardinality(NULL) 是 NULL，整条条件就不成立了。
func nonNilStrings(values []string) []string {
	if values == nil {
		return []string{}
	}
	return values
}
