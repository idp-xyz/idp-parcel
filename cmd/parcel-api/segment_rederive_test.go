package main

import (
	"context"
	"testing"

	bentopg "go.idp.xyz/idp-bento-go/postgres"
)

// segmentRederiveRequested 答按段的重算请求册上有没有这一段：采用、解除、关段成立的那一笔应当记下它，答不成立的不记。
func segmentRederiveRequested(t *testing.T, db *bentopg.DB, tenant, segment string) bool {
	t.Helper()
	querier, err := db.ReadExecutor(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	var count int
	if err := querier.QueryRow(t.Context(),
		`SELECT count(*) FROM settlement_accounting.direct_operating_rederive_segment WHERE tenant_id = $1 AND segment_ref = $2`,
		tenant, segment).Scan(&count); err != nil {
		t.Fatal(err)
	}
	return count == 1
}

// clearSegmentRederives 清掉请求册，像派发那一拍已经把它们重算完。
func clearSegmentRederives(t *testing.T, db *bentopg.DB) {
	t.Helper()
	if err := db.Transactor().WithinTransaction(t.Context(), func(txCtx context.Context) error {
		executor, err := db.RequireExecutor(txCtx)
		if err != nil {
			return err
		}
		_, err = executor.Exec(txCtx, `DELETE FROM settlement_accounting.direct_operating_rederive_segment`)
		return err
	}); err != nil {
		t.Fatal(err)
	}
}
