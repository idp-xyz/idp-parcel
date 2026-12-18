package postgres

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
)

type CurrencyReferences struct {
	Cards, AmountSeries map[string]int
	ExchangeSeries      map[string][]string
}

// 版本数包含历史。汇率缺口只看当前可选价卡实际绑定的序列，沿用选卡的截止和退役判据。
func (cards *PriceCards) CurrencyUsage(ctx context.Context, tenant string, at time.Time) (CurrencyReferences, error) {
	result := CurrencyReferences{make(map[string]int), make(map[string]int), make(map[string][]string)}
	db, err := cards.db.ReadExecutor(ctx)
	if err != nil {
		return result, err
	}
	counts, err := db.Query(ctx, `
 SELECT snapshot#>>'{plan,rateTable,currency}',count(*),0 FROM parcel_pricing.price_card_version
 WHERE tenant_id=$1 GROUP BY 1
 UNION ALL
 SELECT snapshot->>'currency',0,count(*) FROM parcel_pricing.reference_series_version
 WHERE tenant_id=$1 AND snapshot ? 'currency' GROUP BY 1`, tenant)
	if err != nil {
		return result, err
	}
	defer counts.Close()
	for counts.Next() {
		var code string
		var n, m int
		if err := counts.Scan(&code, &n, &m); err != nil {
			return result, err
		}
		result.Cards[code] += n
		result.AmountSeries[code] += m
	}
	if err := counts.Err(); err != nil {
		return result, err
	}
	rows, err := db.Query(ctx, `
 SELECT v.snapshot#>>'{plan,rateTable,currency}',b->>'seriesId',v.effective_from,v.effective_to,`+priceCardClosureColumns+`
 FROM parcel_pricing.price_card_version v,
 LATERAL jsonb_array_elements(v.snapshot#>'{plan,referenceSeries}') b
 WHERE v.tenant_id=$1 AND b->>'kind'=$2 AND v.effective_from<=$3
 AND (v.effective_to IS NULL OR v.effective_to>$3) ORDER BY 1,2`, tenant, domain.ReferenceSeriesExchangeRate.String(), at)
	if err != nil {
		return result, err
	}
	defer rows.Close()
	for rows.Next() {
		var row selectablePriceCardRow
		var code, id string
		if err := rows.Scan(&code, &id, &row.effectiveFrom, &row.effectiveTo, &row.latestCutEnd, &row.retired); err != nil {
			return result, err
		}
		selected, err := row.selectsAt(at)
		if err != nil {
			return result, err
		}
		ids := result.ExchangeSeries[code]
		if selected && (len(ids) == 0 || ids[len(ids)-1] != id) {
			result.ExchangeSeries[code] = append(ids, id)
		}
	}
	return result, rows.Err()
}
