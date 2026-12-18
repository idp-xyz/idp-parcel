package postgres

import "context"

// 只报可见客户的分户账数量，不读取余额和流水。
func (store *SubledgerStore) CurrencyUsage(ctx context.Context, tenant string, all bool, customers []string) (map[string]int, error) {
	db, err := store.db.ReadExecutor(ctx)
	if err != nil {
		return nil, err
	}
	rows, err := db.Query(ctx, `SELECT currency,count(*) FROM collection_remittance.subledger
    WHERE tenant_id=$1 AND ($2 OR customer_ref=ANY($3::text[])) GROUP BY currency`, tenant, all, customers)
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
