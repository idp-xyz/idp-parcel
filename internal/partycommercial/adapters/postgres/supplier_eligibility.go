package postgres

import (
	"context"
	"fmt"
	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"time"
)

type SupplyQualifications struct{ DB *bentopg.DB }

// 先选最新修订再看角色和双方。撤销、到期与替代保留终止前的依据，
// 不允许通过更正候选后遗留的旧行或另一租户、另一公司的同名供应商取得资格。
func (r SupplyQualifications) SupplierEligibility(ctx context.Context, tenant domain.TenantID, entity domain.LegalEntityReference, supplier domain.PartyID) (domain.SupplierEligibility, error) {
	var e domain.SupplierEligibility
	e.Supplier = supplier.String()
	q, err := r.DB.ReadExecutor(ctx)
	if err != nil {
		return e, err
	}
	rows, err := q.Query(ctx, `WITH buyer AS (
   SELECT party_id,effective_from,deactivated_at FROM party_commercial.legal_entity_registration
   WHERE tenant_id=$1 AND legal_entity_id=$2 ORDER BY revision DESC LIMIT 1
 ), units AS (
   SELECT DISTINCT ON (party_id) party_id,effective_from,deactivated_at FROM party_commercial.business_party_registration
   WHERE tenant_id=$1 AND (party_id=$3 OR party_id=(SELECT party_id FROM buyer)) ORDER BY party_id,revision DESC
 ), latest AS (
   SELECT DISTINCT ON (relationship_id) relationship_id,holder_party_id,counterparty_party_id,role,status,effective_starts_at,effective_ends_at,ended_at
   FROM party_commercial.party_relationship_registration
   WHERE tenant_id=$1 AND relationship_id IN (SELECT relationship_id FROM party_commercial.party_relationship_registration WHERE tenant_id=$1 AND holder_party_id=$3)
   ORDER BY relationship_id,revision DESC
 )
 SELECT COALESCE(b.party_id,''),c.party_id IS NOT NULL,s.party_id IS NOT NULL,
 CASE WHEN a.relationship_id IS NOT NULL THEN greatest(a.effective_starts_at,b.effective_from,c.effective_from,s.effective_from) END,
 least(a.effective_ends_at,a.ended_at,b.deactivated_at,c.deactivated_at,s.deactivated_at)
 FROM (VALUES(1)) base(n) LEFT JOIN buyer b ON true LEFT JOIN units c ON c.party_id=b.party_id LEFT JOIN units s ON s.party_id=$3
 LEFT JOIN latest a ON a.counterparty_party_id=b.party_id AND a.holder_party_id=$3
 AND a.role IN ('SUPPLIER','CARRIER_AGENT') AND (a.status='EFFECTIVE' OR (a.status IN ('EXPIRED','REVOKED','SUPERSEDED') AND a.ended_at IS NOT NULL))`, tenant.String(), entity.String(), supplier.String())
	if err != nil {
		return e, fmt.Errorf("读取签约资格: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var a, b *time.Time
		if err := rows.Scan(&e.Company, &e.CompanyRegistered, &e.SupplierRegistered, &a, &b); err != nil {
			return e, err
		}
		if a != nil {
			w := domain.SupplyWindow{From: *a}
			if b != nil {
				w.Until = *b
			}
			e.Windows = append(e.Windows, w)
		}
	}
	return e, rows.Err()
}
