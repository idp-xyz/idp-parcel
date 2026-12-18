package postgres

import "context"

// 按货主授权收窄，再取商品的最新申报资料。
func (repository *Warehouses) CurrencyUsage(ctx context.Context, tenant string, scope ReferenceVisibility) (map[string]int, error) {
	db, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return nil, err
	}
	rows, err := db.Query(ctx, `
 SELECT declared_currency,count(*) FROM (
   SELECT DISTINCT ON (owner_account_id,goods_code) declared_currency FROM warehouse_fulfillment.goods_revision
   WHERE tenant_id=$1 AND ($2 OR owner_account_id=ANY($3::text[]))
   ORDER BY owner_account_id,goods_code,revision DESC
 ) latest WHERE declared_currency IS NOT NULL AND declared_currency<>'' GROUP BY declared_currency`, tenant, scope.AllCustomers, scope.Customers)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := make(map[string]int)
	for rows.Next() {
		var code string
		var n int
		if err := rows.Scan(&code, &n); err != nil {
			return nil, err
		}
		result[code] = n
	}
	return result, rows.Err()
}
