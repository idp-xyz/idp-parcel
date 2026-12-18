package postgres

import "context"

// 仅统计最新一版服务区域，不把历史版本重复计入。
func (catalog *NetworkCatalog) CountryAreaCounts(ctx context.Context, tenant string) (map[string]int, error) {
	db, err := catalog.db.ReadExecutor(ctx)
	if err != nil {
		return nil, err
	}
	rows, err := db.Query(ctx, `SELECT coverage_country,count(*) FROM (
 SELECT DISTINCT ON (area_code) coverage_country FROM network_routing.service_area_version
 WHERE tenant_id=$1 ORDER BY area_code,version DESC
 ) latest WHERE coverage_country IS NOT NULL AND coverage_country<>'' GROUP BY coverage_country`, tenant)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	counts := make(map[string]int)
	for rows.Next() {
		var code string
		var n int
		if err = rows.Scan(&code, &n); err != nil {
			return nil, err
		}
		counts[code] = n
	}
	return counts, rows.Err()
}
