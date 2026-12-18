package postgres

import (
	"context"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

type CurrencyReferences struct {
	Companies, Capitals, Parties, Policies map[string]int
}

// 按对象最新资料查收款币种与注册资本，银行账号和金额不出读库层。政策保留所有版本的引用。
func (repository *ReferenceEnablements) CurrencyReferences(ctx context.Context, tenant domain.TenantID) (CurrencyReferences, error) {
	result := CurrencyReferences{make(map[string]int), make(map[string]int), make(map[string]int), make(map[string]int)}
	db, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return result, err
	}
	rows, err := db.Query(ctx, `
 WITH profiles AS (
   (SELECT DISTINCT ON (legal_entity_id) 'company' AS kind,legal_entity_id AS id,snapshot
    FROM party_commercial.legal_entity_profile_revision WHERE tenant_id=$1 ORDER BY legal_entity_id,revision DESC)
   UNION ALL
   (SELECT DISTINCT ON (party_id) 'party',party_id,snapshot
    FROM party_commercial.business_party_profile_revision WHERE tenant_id=$1 ORDER BY party_id,revision DESC)
 ), refs AS (
   SELECT kind,id,account->>'currency' AS code FROM profiles,
    LATERAL jsonb_array_elements(NULLIF(snapshot->'bankAccounts','null'::jsonb)) AS account
   UNION ALL
   SELECT 'capital',id,snapshot#>>'{companyFacts,registeredCapital,currency}' FROM profiles WHERE kind='company'
 )
 SELECT code,count(DISTINCT id) FILTER(WHERE kind='company'),count(DISTINCT id) FILTER(WHERE kind='capital'),
        count(DISTINCT id) FILTER(WHERE kind='party'),0
 FROM refs WHERE code IS NOT NULL AND code<>'' GROUP BY code
 UNION ALL
 SELECT currency_code,0,0,0,count(*) FROM party_commercial.commercial_settlement_policy
 WHERE tenant_id=$1 GROUP BY currency_code`, tenant.String())
	if err != nil {
		return result, err
	}
	defer rows.Close()
	for rows.Next() {
		var code string
		var company, capital, party, policy int
		if err := rows.Scan(&code, &company, &capital, &party, &policy); err != nil {
			return result, err
		}
		result.Companies[code] += company
		result.Capitals[code] += capital
		result.Parties[code] += party
		result.Policies[code] += policy
	}
	return result, rows.Err()
}
