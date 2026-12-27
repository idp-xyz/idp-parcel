package postgres

import "context"

type CurrencyReferences struct {
	Accounts, Payables, Ceilings map[string]int
	Conversions                  []ConversionSeries
}

type ConversionSeries struct{ From, To, Series string }

// 经营核算换算关系直接给出币种对与序列，无需猜测序列名称。
func (repository *SettlementAccounts) CurrencyUsage(ctx context.Context, tenant string) (CurrencyReferences, error) {
	var result CurrencyReferences
	result.Accounts = make(map[string]int)
	result.Payables = make(map[string]int)
	result.Ceilings = make(map[string]int)
	db, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return result, err
	}
	rows, err := db.Query(ctx, `
 SELECT currency,count(*),0,0,'','' FROM settlement_accounting.settlement_account WHERE tenant_id=$1 GROUP BY currency
 UNION ALL SELECT currency,0,count(*),0,'','' FROM settlement_accounting.supplier_payable_account WHERE tenant_id=$1 GROUP BY currency
 UNION ALL SELECT currency,0,0,count(*),'','' FROM settlement_accounting.audit_escalation_ceiling_current WHERE tenant_id=$1 GROUP BY currency
 UNION ALL SELECT from_currency,0,0,0,reporting_currency,series_id FROM settlement_accounting.operating_conversion WHERE tenant_id=$1
 ORDER BY 1,5,6`, tenant)
	if err != nil {
		return result, err
	}
	defer rows.Close()
	for rows.Next() {
		var code, to, series string
		var accounts, payables, ceilings int
		if err := rows.Scan(&code, &accounts, &payables, &ceilings, &to, &series); err != nil {
			return result, err
		}
		result.Accounts[code] += accounts
		result.Payables[code] += payables
		result.Ceilings[code] += ceilings
		if series != "" {
			result.Conversions = append(result.Conversions, ConversionSeries{code, to, series})
		}
	}
	return result, rows.Err()
}
