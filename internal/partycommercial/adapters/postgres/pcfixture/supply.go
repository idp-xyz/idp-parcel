// Package pcfixture 提供跨上下文采购决策的最小合成目录投影。
package pcfixture

import (
	"context"
	"testing"

	bentopg "go.idp.xyz/idp-bento-go/postgres"
)

// Supply 只用于隔离库。测试读口的资格联查，身份、法人和关系均由测试指定。
func Supply(t testing.TB, db *bentopg.DB, tenant, entity, supplier string) {
	t.Helper()
	if err := db.Transactor().WithinTransaction(t.Context(), func(ctx context.Context) error {
		return SupplyInTransaction(ctx, db, tenant, entity, supplier)
	}); err != nil {
		t.Fatal(err)
	}
}

func SupplyInTransaction(ctx context.Context, db *bentopg.DB, tenant, entity, supplier string) error {
	e, err := db.RequireExecutor(ctx)
	if err != nil {
		return err
	}
	_, err = e.Exec(ctx, `WITH parties AS (
 INSERT INTO party_commercial.business_party_registration(tenant_id,party_id,revision,party_name,basis_ref,effective_from,content_digest,snapshot)
 SELECT $1,id,1,id,'SYN','2000-01-01','SYN','{}'::jsonb FROM unnest(ARRAY[$2::text||'-BUYER',$3::text]) id ON CONFLICT DO NOTHING
 ), buyer AS (
 INSERT INTO party_commercial.legal_entity_registration(tenant_id,legal_entity_id,revision,party_id,basis_ref,effective_from,content_digest,snapshot)
 VALUES ($1,$2,1,$2||'-BUYER','SYN','2000-01-01','SYN','{}') ON CONFLICT DO NOTHING
 )
 INSERT INTO party_commercial.party_relationship_registration(tenant_id,relationship_id,revision,holder_party_id,counterparty_party_id,role,scope_ref,basis_ref,status,effective_starts_at,approval_ref,approved_at,content_digest,snapshot)
 VALUES ($1,$2||'-'||$3,1,$3,$2||'-BUYER','SUPPLIER','SYN','SYN','EFFECTIVE','2000-01-01','SYN','2000-01-01','SYN','{}') ON CONFLICT DO NOTHING`, tenant, entity, supplier)
	return err
}
