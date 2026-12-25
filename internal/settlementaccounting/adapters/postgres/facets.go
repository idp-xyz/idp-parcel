package postgres

import (
	"context"
	"fmt"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"github.com/jackc/pgx/v5"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// countFacets 按一次查询把本册点名的各分面维各数一遍：数的条件不带那一维自己选着的词，筛着哪一步都看得到别的步各有几笔。
func countFacets(ctx context.Context, querier bentopg.Querier, binding *cataloguepage.Binding, query cataloguepage.Query, base string, args []any, source string) (cataloguepage.Facets, error) {
	plans, err := binding.FacetPlans(query, base, args)
	if err != nil {
		return nil, err
	}
	facets := make(cataloguepage.Facets, len(plans))
	for _, plan := range plans {
		rows, err := querier.Query(ctx, plan.SQL(source), plan.Args...)
		if err != nil {
			return nil, fmt.Errorf("count %s: %w", plan.Dimension, err)
		}
		found := make(map[string]int64)
		var value string
		var count int64
		if _, err := pgx.ForEachRow(rows, []any{&value, &count}, func() error {
			found[value] = count
			return nil
		}); err != nil {
			return nil, fmt.Errorf("count %s: %w", plan.Dimension, err)
		}
		facets[plan.Dimension] = plan.Counts(found)
	}
	return facets, nil
}
