package postgres

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
)

// pageSources 是一册取页用的取数来源与取列。数总数可以少连几张表：只为本页多带几格的左联与侧联每行至多补一行、不增不减
// 行数，数总数时不连它们；但筛选维与 q 用到的列在两个来源上都得在场，total 才与本页出自同一组条件（ADR-0144 决定五）。
type pageSources struct {
	count     string
	page      string
	selection string
}

// readPage 按一册的落列声明取一页：先在同一组条件下数总数，再取游标之后的一页，由 cataloguepage.Finish 切出本页与下一游标。
// tenantCondition 是以 $1 为租户的固定条件（ADR-0003）。scan 把一行读成本册的行；position 从行上 ORDER BY 用的那几格取游标
// 位置，所以那几格必须照列原值读回，不经领域重建。limit 非正是调用方编程错误，静默答一页会把「忘了传」变成一个没人决定过的
// 页大小。
func readPage[Row any](
	ctx context.Context,
	db *bentopg.DB,
	binding *cataloguepage.Binding,
	query cataloguepage.Query,
	tenant domain.TenantID,
	tenantCondition string,
	limit int,
	sources pageSources,
	scan func(pgx.Rows) (Row, error),
	position func(row Row, sortField string) cataloguepage.Position,
) (cataloguepage.Result[Row], error) {
	return readVisiblePage(ctx, db, binding, query, tenant, tenantCondition, customerscope.All(), "", limit, sources, scan, position)
}

// readVisiblePage 同 readPage，另按 visible 把这一册收到 customers 看得见的那些行：本页、总数与分面同收。
func readVisiblePage[Row any](
	ctx context.Context,
	db *bentopg.DB,
	binding *cataloguepage.Binding,
	query cataloguepage.Query,
	tenant domain.TenantID,
	tenantCondition string,
	customers customerscope.Visibility,
	visible string,
	limit int,
	sources pageSources,
	scan func(pgx.Rows) (Row, error),
	position func(row Row, sortField string) cataloguepage.Position,
) (cataloguepage.Result[Row], error) {
	if limit < 1 {
		return cataloguepage.Result[Row]{}, fmt.Errorf("limit must be positive, got %d", limit)
	}
	base, args := customers.Cut(tenantCondition, []any{tenant.String()}, visible)
	plan, err := binding.Plan(query, base, args, limit)
	if err != nil {
		return cataloguepage.Result[Row]{}, err
	}
	querier, err := db.ReadExecutor(ctx)
	if err != nil {
		return cataloguepage.Result[Row]{}, err
	}

	var total int64
	if err := querier.QueryRow(ctx, plan.CountSQL(sources.count), plan.Args...).Scan(&total); err != nil {
		return cataloguepage.Result[Row]{}, err
	}
	rows, err := querier.Query(ctx, plan.PageSQL(sources.selection, sources.page), plan.PageArgs...)
	if err != nil {
		return cataloguepage.Result[Row]{}, err
	}
	defer rows.Close()

	var fetched []Row
	for rows.Next() {
		row, err := scan(rows)
		if err != nil {
			return cataloguepage.Result[Row]{}, err
		}
		fetched = append(fetched, row)
	}
	if err := rows.Err(); err != nil {
		return cataloguepage.Result[Row]{}, err
	}
	rows.Close()
	finished, err := cataloguepage.Finish(query, fetched, limit, total, position)
	if err != nil {
		return cataloguepage.Result[Row]{}, err
	}
	finished.Facets, err = countFacets(ctx, querier, binding, query, base, args, sources.count)
	if err != nil {
		return cataloguepage.Result[Row]{}, err
	}
	return finished, nil
}

// countFacets 数本册点名的各分面维（ADR-0378 决定五），来源与数总数的是同一个；没点名的册一句都不发，交回 nil。
func countFacets(
	ctx context.Context,
	querier bentopg.Querier,
	binding *cataloguepage.Binding,
	query cataloguepage.Query,
	base string,
	args []any,
	source string,
) (cataloguepage.Facets, error) {
	plans, err := binding.FacetPlans(query, base, args)
	if err != nil || len(plans) == 0 {
		return nil, err
	}
	facets := make(cataloguepage.Facets, len(plans))
	for _, plan := range plans {
		rows, err := querier.Query(ctx, plan.SQL(source), plan.Args...)
		if err != nil {
			return nil, err
		}
		found := make(map[string]int64)
		var value string
		var count int64
		if _, err := pgx.ForEachRow(rows, []any{&value, &count}, func() error {
			found[value] = count
			return nil
		}); err != nil {
			return nil, err
		}
		facets[plan.Dimension] = plan.Counts(found)
	}
	return facets, nil
}
