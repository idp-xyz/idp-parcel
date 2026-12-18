package postgres

import "context"

type ReferenceVisibility struct {
	AllWarehouses, AllCustomers bool
	Warehouses, Customers       []string
}

// 先按授权限制仓和货主，再取每个仓与商品的最新版本，避免用汇总绕过可见范围。
func (repository *Warehouses) CountryUsage(ctx context.Context, tenant string, scope ReferenceVisibility) (map[string]int, map[string]int, error) {
	db, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return nil, nil, err
	}
	rows, err := db.Query(ctx, `
 WITH wh AS (
 SELECT DISTINCT ON (warehouse_code) country_code FROM warehouse_fulfillment.warehouse_revision
 WHERE tenant_id=$1 AND ($2 OR warehouse_code=ANY($3::text[])) ORDER BY warehouse_code,revision DESC
 ), goods AS (
 SELECT DISTINCT ON (owner_account_id,goods_code) declared_origin_country FROM warehouse_fulfillment.goods_revision
 WHERE tenant_id=$1 AND ($4 OR owner_account_id=ANY($5::text[])) ORDER BY owner_account_id,goods_code,revision DESC
 )
 SELECT country_code,count(*),0 FROM wh WHERE country_code IS NOT NULL GROUP BY country_code
 UNION ALL SELECT declared_origin_country,0,count(*) FROM goods WHERE declared_origin_country IS NOT NULL GROUP BY declared_origin_country`,
		tenant, scope.AllWarehouses, scope.Warehouses, scope.AllCustomers, scope.Customers)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	warehouses, goods := make(map[string]int), make(map[string]int)
	for rows.Next() {
		var code string
		var w, g int
		if err = rows.Scan(&code, &w, &g); err != nil {
			return nil, nil, err
		}
		warehouses[code] += w
		goods[code] += g
	}
	return warehouses, goods, rows.Err()
}
