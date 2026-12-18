package postgres

import (
	"context"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

// 停用不追改旧资料。按对象的最新登记统计潜在引用，同一对象多处使用同一国家只计一次。
type CountryReferences struct {
	Companies, Parties, Types map[string]int
}

func (repository *ReferenceEnablements) CountryReferences(ctx context.Context, tenant domain.TenantID) (CountryReferences, error) {
	counts := CountryReferences{make(map[string]int), make(map[string]int), make(map[string]int)}
	db, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return counts, err
	}
	rows, err := db.Query(ctx, `
 WITH companies AS (
  SELECT DISTINCT ON (legal_entity_id) legal_entity_id, registration_country FROM party_commercial.legal_entity_registration
  WHERE tenant_id=$1 ORDER BY legal_entity_id,revision DESC
 ), parties AS (
  SELECT DISTINCT ON (party_id) party_id,registration_country FROM party_commercial.business_party_registration
  WHERE tenant_id=$1 ORDER BY party_id,revision DESC
 ), profiles AS (
  (SELECT DISTINCT ON (legal_entity_id) 'company' AS kind,legal_entity_id AS id,snapshot FROM party_commercial.legal_entity_profile_revision
   WHERE tenant_id=$1 ORDER BY legal_entity_id,revision DESC)
  UNION ALL
  (SELECT DISTINCT ON (party_id) 'party',party_id,snapshot FROM party_commercial.business_party_profile_revision
   WHERE tenant_id=$1 ORDER BY party_id,revision DESC)
 ), refs(kind,id,code) AS (
  SELECT 'company',legal_entity_id,registration_country FROM companies
  UNION ALL SELECT 'party',party_id,registration_country FROM parties
  UNION ALL SELECT 'type',type_code,country_code FROM party_commercial.registration_number_type_registration WHERE tenant_id=$1
  UNION ALL SELECT kind,id,unnest(ARRAY[snapshot#>>'{address,country}',snapshot#>>'{registeredAddress,country}',
   snapshot#>>'{officeAddress,country}',snapshot#>>'{correspondenceAddress,country}']) FROM profiles
  UNION ALL SELECT kind,id,n->>'countryCode' FROM profiles,
   LATERAL jsonb_array_elements(NULLIF(snapshot->'taxRegistrationNumbers','null'::jsonb)) AS n
 )
 SELECT code, count(DISTINCT id) FILTER (WHERE kind='company'),count(DISTINCT id) FILTER (WHERE kind='party'),
 count(DISTINCT id) FILTER (WHERE kind='type') FROM refs WHERE code IS NOT NULL AND code<>'' GROUP BY code`, tenant.String())
	if err != nil {
		return counts, err
	}
	defer rows.Close()
	for rows.Next() {
		var code string
		var companies, parties, types int
		if err = rows.Scan(&code, &companies, &parties, &types); err != nil {
			return counts, err
		}
		counts.Companies[code] = companies
		counts.Parties[code] = parties
		counts.Types[code] = types
	}
	return counts, rows.Err()
}
