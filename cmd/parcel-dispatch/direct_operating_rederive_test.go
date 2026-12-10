package main

import (
	"context"
	"testing"
	"time"

	sapostgres "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// Covers: dox/contexts/settlement-accounting.md「调整、分摊与经营结果」——登记口记下的重算请求由派发进程在旁拍里推进：生产装配
// 交回的那一拍带着这只旁拍，派发那一拍不碰请求；旁拍拍到这户没有存量可算时两拍就走完。
func TestTheRederiveSideBeatAdvancesARequestTheDispatchBeatLeaves(t *testing.T) {
	ctx := t.Context()
	beat, db, _ := wiredBeat(t)
	beside, has := beat.(besideDispatch)
	if !has {
		t.Fatal("生产装配交回的那一拍没有带旁拍")
	}
	rederive, found := beside.SideBeats()["direct operating rederive"]
	if !found {
		t.Fatal("旁拍里没有直接成本毛利的分批重算")
	}
	requests, err := sapostgres.NewDirectOperatingRederives(db)
	if err != nil {
		t.Fatal(err)
	}
	tenant, err := sadomain.NewTenantID("SYN-TENANT-RD")
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Transactor().WithinTransaction(ctx, func(txCtx context.Context) error {
		return requests.RequestDirectOperatingRederive(txCtx, tenant, time.Now().UTC())
	}); err != nil {
		t.Fatal(err)
	}
	state := func() string {
		t.Helper()
		querier, err := db.ReadExecutor(ctx)
		if err != nil {
			t.Fatal(err)
		}
		var got string
		if err := querier.QueryRow(ctx,
			`SELECT state FROM settlement_accounting.direct_operating_rederive_request WHERE tenant_id = $1`,
			tenant.String()).Scan(&got); err != nil {
			t.Fatal(err)
		}
		return got
	}
	if _, err := beat.DispatchOnce(ctx); err != nil {
		t.Fatal(err)
	}
	if got := state(); got != "PENDING" {
		t.Fatalf("派发那一拍不该推进重算请求：%s", got)
	}
	for range 2 {
		if _, err := rederive.DispatchOnce(ctx); err != nil {
			t.Fatal(err)
		}
	}
	if got := state(); got != "DONE" {
		t.Fatalf("没有存量的户两拍应走完：%s", got)
	}
}
