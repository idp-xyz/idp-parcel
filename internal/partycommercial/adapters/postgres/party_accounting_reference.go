package postgres

import (
	"context"
	"fmt"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
)

var _ ports.PartyAccountingReferences = (*OperationsCatalogue)(nil)

// PartyAccountingReferences 读每家最新一版登记上的名称与外部编码。
func (catalogue *OperationsCatalogue) PartyAccountingReferences(
	ctx context.Context, tenant domain.TenantID, system string, parties []string,
) (map[string]ports.PartyAccountingReference, error) {
	querier, err := catalogue.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("party accounting references: %w", err)
	}
	rows, err := querier.Query(ctx, `
		SELECT party.party_id, party.party_name,
		       COALESCE(max(reference.entry ->> 'code') FILTER (WHERE reference.entry ->> 'purpose' = 'CUSTOMER'),
		                max(reference.entry ->> 'code') FILTER (WHERE reference.entry ->> 'purpose' = 'PARTY'), ''),
		       COALESCE(max(reference.entry ->> 'code') FILTER (WHERE reference.entry ->> 'purpose' = 'SUPPLIER'),
		                max(reference.entry ->> 'code') FILTER (WHERE reference.entry ->> 'purpose' = 'PARTY'), '')
		  FROM (SELECT DISTINCT ON (party_id) party_id, party_name, external_references
		          FROM party_commercial.business_party_registration
		         WHERE tenant_id = $1 AND party_id = ANY($3::text[])
		         ORDER BY party_id, revision DESC) AS party
		  LEFT JOIN LATERAL jsonb_array_elements(COALESCE(party.external_references, '[]'::jsonb)) AS reference(entry)
		    ON reference.entry ->> 'system' = $2
		 GROUP BY party.party_id, party.party_name`,
		tenant.String(), system, parties)
	if err != nil {
		return nil, fmt.Errorf("party accounting references: %w", err)
	}
	defer rows.Close()
	references := make(map[string]ports.PartyAccountingReference, len(parties))
	for rows.Next() {
		var party string
		var reference ports.PartyAccountingReference
		if err := rows.Scan(&party, &reference.Name, &reference.CustomerCode, &reference.SupplierCode); err != nil {
			return nil, fmt.Errorf("party accounting references: %w", err)
		}
		references[party] = reference
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("party accounting references: %w", err)
	}
	return references, nil
}
