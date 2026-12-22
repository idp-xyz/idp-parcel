package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	"go.idp.xyz/idp-parcel/internal/networkrouting/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// 本文件是 NetworkCatalog 的运营查阅上列半边（ports.OperationsCatalogRead，ADR-0077）：
// 上列读的就是这份目录库，不是第二份数据（先例：visibilityexception 的 Projections
// 同一适配器一并实现运营读面）。
//
// 与 LoadDefinitionsAt 的分工：那边按 asOf 选版、拒歧义、带修订，是判断依据的取数口；
// 这边按族列版本行**原文**——含已闭区间的历史版、尚未生效的未来版与整条调整历史链，
// 不选版不折叠，两版区间重叠在这里不是错误（上列如实透出，修目录的人正需要看见它们）。
// 修订行不参与：「登记过与否」的分辨器属证据端口语义（ADR-0052），目录上列这一格
// 空表本身就是内容（ADR-0077 Decision 四），空族如实答空列表。
//
// 翻页、排序与筛选照 ADR-0144：按「排序维值 + 行标识」取游标之后的行，决胜键是主键里租户之后的列、
// 与排序同向；缺省序与其理由写在 ports 的各族声明上。total 与本页用同一组筛选与 q 条件另数一次。
// q 在各族的这些列上做不分大小写的字面包含匹配：节点 node_code、display_name（没登名称的行只按代码匹配）；连接 connection_code、
// from_node_code、to_node_code；线路 line_code；服务区域 area_code；服务日历 target_code；
// 调整 adjustment_code、target_code、source；路由策略 strategy_code。limit 非正是调用方编程
// 错误——静默答一页会把「忘了传」变成一个没人决定过的页大小。
var _ ports.OperationsCatalogRead = (*NetworkCatalog)(nil)

func (catalog *NetworkCatalog) ListNodeVersions(
	ctx context.Context,
	tenant domain.TenantID,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.NodeDefinitionVersion], error) {
	return listPage(ctx, catalog, nodeFamily, tenant, limit, query)
}

func (catalog *NetworkCatalog) ListConnectionVersions(
	ctx context.Context,
	tenant domain.TenantID,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.ConnectionDefinitionVersion], error) {
	return listPage(ctx, catalog, connectionFamily, tenant, limit, query)
}

func (catalog *NetworkCatalog) ListLineVersions(
	ctx context.Context,
	tenant domain.TenantID,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.LineDefinitionVersion], error) {
	return listPage(ctx, catalog, lineFamily, tenant, limit, query)
}

func (catalog *NetworkCatalog) ListServiceAreaVersions(
	ctx context.Context,
	tenant domain.TenantID,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.ServiceAreaDefinitionVersion], error) {
	return listPage(ctx, catalog, serviceAreaFamily, tenant, limit, query)
}

func (catalog *NetworkCatalog) ListServiceCalendarVersions(
	ctx context.Context,
	tenant domain.TenantID,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.ServiceCalendarDefinitionVersion], error) {
	return listPage(ctx, catalog, serviceCalendarFamily, tenant, limit, query)
}

func (catalog *NetworkCatalog) ListAvailabilityAdjustments(
	ctx context.Context,
	tenant domain.TenantID,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.AvailabilityAdjustmentStatement], error) {
	return listPage(ctx, catalog, adjustmentFamily, tenant, limit, query)
}

func (catalog *NetworkCatalog) ListRouteStrategyVersions(
	ctx context.Context,
	tenant domain.TenantID,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.RouteStrategyDefinitionVersion], error) {
	return listPage(ctx, catalog, routeStrategyFamily, tenant, limit, query)
}

// catalogFamily 把一族在 ports 里的查询声明落到它那张版本表上（pages）：答复体字段名对到列，行标识对到主键里
// 租户之后的列（与声明的 Identity 同序同形）。
type catalogFamily[Row any] struct {
	operation string
	table     string
	selection string
	pages     *cataloguepage.Binding
	scan      func(pgx.Rows) (Row, error)
	// sortValues 与 identityOf 给出一行在各可排维上的值与它的标识，都按声明的 ValueKind 规整；本页末行的游标
	// 从这里取。取的是 scan 从 ORDER BY 那几列原样读进行里的值：换成精度或写法不同的副本，键集比较会重出或漏行。
	sortValues func(Row) map[string]string
	identityOf func(Row) []string
}

// 「已截止」一维落成的布尔文本（cataloguepage.BooleanVocabulary）：版本区间的终点已到即截止，终点缺席即没截止。停运与恢复
// 不按区间接替——同一调整编码的当前陈述是版本最大的那一版（LoadDefinitionsAt 同此），所以被更大版本接替的旧版也算已截止，
// 否则「先登停运、再登一版写上解除时间」之后，默认列表会藏起新版、只留旧版，把已解除的停运说成还在停。比的是数据库此刻的
// 时钟，与读口其余各维同一次取页。
const (
	versionEnded     = "(effective_to IS NOT NULL AND effective_to <= now())::text"
	adjustmentLifted = "((lifted_at IS NOT NULL AND lifted_at <= now()) OR version < (SELECT max(newer.version) " +
		"FROM network_routing.availability_adjustment AS newer WHERE newer.tenant_id = availability_adjustment.tenant_id " +
		"AND newer.adjustment_code = availability_adjustment.adjustment_code))::text"
)

func codeVersion(code string, version int32) []string {
	return []string{code, cataloguepage.FormatInteger(int64(version))}
}

var nodeFamily = catalogFamily[ports.NodeDefinitionVersion]{
	operation: "list node versions",
	table:     "network_routing.logistics_node_version",
	selection: "node_code, version, business_timezone, effective_from, effective_to, basis_ref, display_name",
	pages: ports.NodeVersionCatalogue.MustBind(cataloguepage.Columns{
		Sorts:    map[string]string{"code": "node_code", "effectiveFrom": "effective_from"},
		Identity: []string{"node_code", "version"},
		Filters:  map[string]string{"code": "node_code", "ended": versionEnded},
		Keyword:  []string{"node_code", "display_name"},
	}),
	scan: func(rows pgx.Rows) (ports.NodeDefinitionVersion, error) {
		var row ports.NodeDefinitionVersion
		var effectiveTo *time.Time
		var basis, displayName *string
		if err := rows.Scan(&row.Code, &row.Version, &row.BusinessTimezone,
			&row.EffectiveFrom, &effectiveTo, &basis, &displayName); err != nil {
			return row, err
		}
		row.EffectiveTo, row.HasEffectiveTo = timeOf(effectiveTo), effectiveTo != nil
		var err error
		if row.Basis, err = basisOf(basis); err != nil {
			return row, err
		}
		row.DisplayName, err = nodeDisplayNameOf(displayName)
		return row, err
	},
	sortValues: func(row ports.NodeDefinitionVersion) map[string]string {
		return map[string]string{"code": row.Code, "effectiveFrom": cataloguepage.FormatInstant(row.EffectiveFrom)}
	},
	identityOf: func(row ports.NodeDefinitionVersion) []string { return codeVersion(row.Code, row.Version) },
}

var connectionFamily = catalogFamily[ports.ConnectionDefinitionVersion]{
	operation: "list connection versions",
	table:     "network_routing.network_connection_version",
	selection: "connection_code, version, from_node_code, to_node_code, business_timezone, effective_from, effective_to, basis_ref",
	pages: ports.ConnectionVersionCatalogue.MustBind(cataloguepage.Columns{
		Sorts: map[string]string{
			"code": "connection_code", "fromNode": "from_node_code", "toNode": "to_node_code",
			"effectiveFrom": "effective_from",
		},
		Identity: []string{"connection_code", "version"},
		Filters:  map[string]string{"code": "connection_code", "fromNode": "from_node_code", "toNode": "to_node_code", "ended": versionEnded},
		Keyword:  []string{"connection_code", "from_node_code", "to_node_code"},
	}),
	scan: func(rows pgx.Rows) (ports.ConnectionDefinitionVersion, error) {
		var row ports.ConnectionDefinitionVersion
		var effectiveTo *time.Time
		var basis *string
		if err := rows.Scan(&row.Code, &row.Version, &row.FromNode, &row.ToNode,
			&row.BusinessTimezone, &row.EffectiveFrom, &effectiveTo, &basis); err != nil {
			return row, err
		}
		row.EffectiveTo, row.HasEffectiveTo = timeOf(effectiveTo), effectiveTo != nil
		var err error
		row.Basis, err = basisOf(basis)
		return row, err
	},
	sortValues: func(row ports.ConnectionDefinitionVersion) map[string]string {
		return map[string]string{
			"code": row.Code, "fromNode": row.FromNode, "toNode": row.ToNode,
			"effectiveFrom": cataloguepage.FormatInstant(row.EffectiveFrom),
		}
	},
	identityOf: func(row ports.ConnectionDefinitionVersion) []string { return codeVersion(row.Code, row.Version) },
}

var lineFamily = catalogFamily[ports.LineDefinitionVersion]{
	operation: "list line versions",
	table:     "network_routing.line_version",
	selection: "line_code, version, segments, sole_node, business_timezone, applicable_scopes, effective_from, effective_to, basis_ref",
	pages: ports.LineVersionCatalogue.MustBind(cataloguepage.Columns{
		Sorts:    map[string]string{"code": "line_code", "effectiveFrom": "effective_from"},
		Identity: []string{"line_code", "version"},
		Filters:  map[string]string{"code": "line_code", "ended": versionEnded},
		Keyword:  []string{"line_code"},
	}),
	scan: func(rows pgx.Rows) (ports.LineDefinitionVersion, error) {
		var row ports.LineDefinitionVersion
		var segmentsRaw []byte
		var soleNode *string
		var effectiveTo *time.Time
		var basis *string
		if err := rows.Scan(&row.Code, &row.Version, &segmentsRaw, &soleNode, &row.BusinessTimezone,
			&row.ApplicableScopes, &row.EffectiveFrom, &effectiveTo, &basis); err != nil {
			return row, err
		}
		if err := json.Unmarshal(segmentsRaw, &row.Segments); err != nil {
			return row, fmt.Errorf("译回段链：%w", err)
		}
		row.SoleNode = stringOf(soleNode)
		row.EffectiveTo, row.HasEffectiveTo = timeOf(effectiveTo), effectiveTo != nil
		var err error
		row.Basis, err = basisOf(basis)
		return row, err
	},
	sortValues: func(row ports.LineDefinitionVersion) map[string]string {
		return map[string]string{"code": row.Code, "effectiveFrom": cataloguepage.FormatInstant(row.EffectiveFrom)}
	},
	identityOf: func(row ports.LineDefinitionVersion) []string { return codeVersion(row.Code, row.Version) },
}

var serviceAreaFamily = catalogFamily[ports.ServiceAreaDefinitionVersion]{
	operation: "list service area versions",
	table:     "network_routing.service_area_version",
	selection: "area_code, version, effective_from, effective_to, " +
		"coverage_country, coverage_postal_prefixes, origin_node_codes, destination_node_codes, basis_ref",
	pages: ports.ServiceAreaVersionCatalogue.MustBind(cataloguepage.Columns{
		Sorts:    map[string]string{"code": "area_code", "effectiveFrom": "effective_from"},
		Identity: []string{"area_code", "version"},
		Filters:  map[string]string{"code": "area_code", "ended": versionEnded},
		Keyword:  []string{"area_code"},
	}),
	scan: func(rows pgx.Rows) (ports.ServiceAreaDefinitionVersion, error) {
		var row areaVersionRow
		var prefixes, origin, destination []byte
		var basis *string
		if err := rows.Scan(&row.Code, &row.Version, &row.EffectiveFrom, &row.EffectiveTo,
			&row.CoverageCountry, &prefixes, &origin, &destination, &basis); err != nil {
			return ports.ServiceAreaDefinitionVersion{}, err
		}
		for _, column := range []struct {
			raw    []byte
			target *[]string
		}{{prefixes, &row.PostalPrefixes}, {origin, &row.OriginNodes}, {destination, &row.DestinationNodes}} {
			if column.raw == nil {
				continue
			}
			if err := json.Unmarshal(column.raw, column.target); err != nil {
				return ports.ServiceAreaDefinitionVersion{}, fmt.Errorf("译回服务区域覆盖：%w", err)
			}
		}
		definition := row.definition()
		var err error
		definition.Basis, err = basisOf(basis)
		return definition, err
	},
	sortValues: func(row ports.ServiceAreaDefinitionVersion) map[string]string {
		return map[string]string{"code": row.Code, "effectiveFrom": cataloguepage.FormatInstant(row.EffectiveFrom)}
	},
	identityOf: func(row ports.ServiceAreaDefinitionVersion) []string { return codeVersion(row.Code, row.Version) },
}

var serviceCalendarFamily = catalogFamily[ports.ServiceCalendarDefinitionVersion]{
	operation: "list service calendar versions",
	table:     "network_routing.service_calendar_version",
	selection: "target_kind, target_code, version, effective_from, effective_to, basis_ref, " +
		"cutoff_local_minute, processing_minutes, buffer_minutes, delivery_minutes, delivery_departure_local_minute",
	pages: ports.ServiceCalendarVersionCatalogue.MustBind(cataloguepage.Columns{
		Sorts:    map[string]string{"targetKind": "target_kind", "targetCode": "target_code", "effectiveFrom": "effective_from"},
		Identity: []string{"target_kind", "target_code", "version"},
		Filters:  map[string]string{"targetKind": "target_kind", "targetCode": "target_code", "ended": versionEnded},
		Keyword:  []string{"target_code"},
	}),
	scan: func(rows pgx.Rows) (ports.ServiceCalendarDefinitionVersion, error) {
		var row ports.ServiceCalendarDefinitionVersion
		var kindRaw string
		var effectiveTo *time.Time
		var basis *string
		if err := rows.Scan(&kindRaw, &row.TargetCode, &row.Version,
			&row.EffectiveFrom, &effectiveTo, &basis,
			&row.CutoffLocalMinute, &row.ProcessingMinutes, &row.BufferMinutes, &row.DeliveryMinutes,
			&row.DeliveryDepartureLocalMinute); err != nil {
			return row, err
		}
		kind, err := ports.CatalogTargetKindFrom(kindRaw)
		if err != nil {
			return row, err
		}
		row.TargetKind = kind
		row.EffectiveTo, row.HasEffectiveTo = timeOf(effectiveTo), effectiveTo != nil
		row.Basis, err = basisOf(basis)
		return row, err
	},
	sortValues: func(row ports.ServiceCalendarDefinitionVersion) map[string]string {
		return map[string]string{
			"targetKind": row.TargetKind.String(), "targetCode": row.TargetCode,
			"effectiveFrom": cataloguepage.FormatInstant(row.EffectiveFrom),
		}
	},
	identityOf: func(row ports.ServiceCalendarDefinitionVersion) []string {
		return []string{row.TargetKind.String(), row.TargetCode, cataloguepage.FormatInteger(int64(row.Version))}
	},
}

var adjustmentFamily = catalogFamily[ports.AvailabilityAdjustmentStatement]{
	operation: "list availability adjustments",
	table:     "network_routing.availability_adjustment",
	selection: "adjustment_code, version, target_kind, target_code, adjustment_kind, source, effective_at, lifted_at",
	pages: ports.AvailabilityAdjustmentCatalogue.MustBind(cataloguepage.Columns{
		Sorts:    map[string]string{"code": "adjustment_code", "targetCode": "target_code", "effectiveAt": "effective_at"},
		Identity: []string{"adjustment_code", "version"},
		Filters: map[string]string{
			"code": "adjustment_code", "targetKind": "target_kind", "targetCode": "target_code", "kind": "adjustment_kind",
			"ended": adjustmentLifted,
		},
		Keyword: []string{"adjustment_code", "target_code", "source"},
	}),
	scan: func(rows pgx.Rows) (ports.AvailabilityAdjustmentStatement, error) {
		var row ports.AvailabilityAdjustmentStatement
		var targetKindRaw, adjustmentKindRaw string
		var liftedAt *time.Time
		if err := rows.Scan(&row.Code, &row.Version, &targetKindRaw, &row.TargetCode,
			&adjustmentKindRaw, &row.Source, &row.EffectiveAt, &liftedAt); err != nil {
			return row, err
		}
		targetKind, err := ports.CatalogTargetKindFrom(targetKindRaw)
		if err != nil {
			return row, err
		}
		adjustmentKind, err := ports.AvailabilityAdjustmentKindFrom(adjustmentKindRaw)
		if err != nil {
			return row, err
		}
		row.TargetKind, row.Kind = targetKind, adjustmentKind
		row.LiftedAt, row.HasLiftedAt = timeOf(liftedAt), liftedAt != nil
		return row, nil
	},
	sortValues: func(row ports.AvailabilityAdjustmentStatement) map[string]string {
		return map[string]string{
			"code": row.Code, "targetCode": row.TargetCode,
			"effectiveAt": cataloguepage.FormatInstant(row.EffectiveAt),
		}
	},
	identityOf: func(row ports.AvailabilityAdjustmentStatement) []string { return codeVersion(row.Code, row.Version) },
}

var routeStrategyFamily = catalogFamily[ports.RouteStrategyDefinitionVersion]{
	operation: "list route strategy versions",
	table:     "network_routing.route_strategy_version",
	selection: "strategy_code, version, applicable_scopes, effective_from, effective_to, ranking_form, auto_reroute_form, auto_reroute_improvement_threshold_minor, basis_ref, comparison_currency, freeze_form, freeze_remaining_segments",
	pages: ports.RouteStrategyVersionCatalogue.MustBind(cataloguepage.Columns{
		Sorts:    map[string]string{"code": "strategy_code", "effectiveFrom": "effective_from"},
		Identity: []string{"strategy_code", "version"},
		Filters:  map[string]string{"code": "strategy_code", "ended": versionEnded},
		Keyword:  []string{"strategy_code"},
	}),
	scan: func(rows pgx.Rows) (ports.RouteStrategyDefinitionVersion, error) {
		var row ports.RouteStrategyDefinitionVersion
		var effectiveTo *time.Time
		var form *string
		var autoForm *string
		var autoThreshold *int
		var basis *string
		var comparison *string
		var freezeForm *string
		var freezeLimit *int
		if err := rows.Scan(&row.Code, &row.Version, &row.ApplicableScopes,
			&row.EffectiveFrom, &effectiveTo, &form, &autoForm, &autoThreshold, &basis, &comparison, &freezeForm, &freezeLimit); err != nil {
			return row, err
		}
		row.EffectiveTo, row.HasEffectiveTo = timeOf(effectiveTo), effectiveTo != nil
		if comparison != nil {
			row.ComparisonCurrency, row.HasComparisonCurrency = *comparison, true
		}
		var err error
		row.FreezeForm, row.FreezeRemainingSegmentLimit, err = freezeOf(freezeForm, freezeLimit)
		if err != nil {
			return row, err
		}
		row.RankingForm, err = rankingFormOf(form)
		if err != nil {
			return row, err
		}
		row.AutoRerouteForm, row.AutoRerouteImprovementThresholdMinor, err = autoRerouteOf(autoForm, autoThreshold)
		if err != nil {
			return row, err
		}
		row.Basis, err = basisOf(basis)
		return row, err
	},
	sortValues: func(row ports.RouteStrategyDefinitionVersion) map[string]string {
		return map[string]string{"code": row.Code, "effectiveFrom": cataloguepage.FormatInstant(row.EffectiveFrom)}
	},
	identityOf: func(row ports.RouteStrategyDefinitionVersion) []string { return codeVersion(row.Code, row.Version) },
}

// listPage 是七族共用的取页：先按筛选与 q 数总数，再按「排序维值 + 标识」取游标之后的 limit+1 行，
// 多出的一行只用来判有没有下一页。
func listPage[Row any](
	ctx context.Context,
	catalog *NetworkCatalog,
	family catalogFamily[Row],
	tenant domain.TenantID,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[Row], error) {
	fail := func(err error) (cataloguepage.Result[Row], error) {
		return cataloguepage.Result[Row]{}, fmt.Errorf("%s: %w", family.operation, err)
	}
	querier, err := catalog.listQuerier(ctx, family.operation, limit)
	if err != nil {
		return cataloguepage.Result[Row]{}, err
	}
	plan, err := family.pages.Plan(query, "tenant_id = $1", []any{tenant.String()}, limit)
	if err != nil {
		return fail(err)
	}

	var total int64
	if err := querier.QueryRow(ctx, plan.CountSQL(family.table), plan.Args...).Scan(&total); err != nil {
		return fail(err)
	}
	rows, err := querier.Query(ctx, plan.PageSQL(family.selection, family.table), plan.PageArgs...)
	if err != nil {
		return fail(err)
	}
	defer rows.Close()

	fetched := make([]Row, 0, limit+1)
	for rows.Next() {
		row, err := family.scan(rows)
		if err != nil {
			return fail(err)
		}
		fetched = append(fetched, row)
	}
	if err := rows.Err(); err != nil {
		return fail(err)
	}

	page, err := cataloguepage.Finish(query, fetched, limit, total, func(row Row, sortField string) cataloguepage.Position {
		return cataloguepage.Position{Value: family.sortValues(row)[sortField], Identity: family.identityOf(row)}
	})
	if err != nil {
		return fail(err)
	}
	return page, nil
}

// listQuerier 是七个上列方法共用的入口检查：limit 门禁加读执行器。
func (catalog *NetworkCatalog) listQuerier(
	ctx context.Context,
	operation string,
	limit int,
) (bentopg.Querier, error) {
	if limit < 1 {
		return nil, fmt.Errorf("%s: limit must be positive, got %d", operation, limit)
	}
	querier, err := catalog.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", operation, err)
	}
	return querier, nil
}
