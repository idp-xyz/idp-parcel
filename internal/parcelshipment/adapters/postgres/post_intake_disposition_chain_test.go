package postgres_test

import (
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	adapter "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// Covers: 改去向前按包裹号读出的处置决定链——版本小的在前，各份的去向、来源、理由照记；操作者看不见那位客户时答空链，
// 与没有决定的包裹一样，不说它在不在。
func TestTheVisibleDispositionChainListsEveryDecisionInVersionOrder(t *testing.T) {
	pool := pgtest.Pool(t)
	_, repository, transactor := newShipmentRequestViewsOn(t, pool)
	ctx := t.Context()
	mustInsert(t, transactor, ctx, repository,
		scopedSubmittedRequest(t, "tenant-1", "customer-1", "view-k1", "REQ-K1", submittedAtFixture))
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatal(err)
	}
	dispositions, err := adapter.NewPostIntakeDispositions(db)
	if err != nil {
		t.Fatal(err)
	}
	at := time.Date(2026, 12, 9, 5, 27, 0, 0, time.UTC)
	for _, decision := range []struct {
		version   int
		direction string
	}{{1, "RETURN"}, {2, "CONTINUE"}} {
		var supersedes any
		if decision.version > 1 {
			supersedes = decision.version - 1
		}
		if _, err := pool.Exec(ctx, `INSERT INTO parcel_shipment.post_intake_disposition_decision
		      (tenant_id, parcel_id, version, supersedes_version, direction, source, responsibility_start,
		       decided_by, decision_basis, decided_at)
		      VALUES ('tenant-1', 'parcel-1', $1, $2, $3, 'OPERATOR_INITIATED', 'INTAKEV-1', 'https://id.syn.example#alice',
		              'SYN-BASIS', $4)`,
			decision.version, supersedes, decision.direction, at.Add(time.Duration(decision.version)*time.Minute)); err != nil {
			t.Fatalf("写第 %d 份处置决定：%v", decision.version, err)
		}
	}
	parcel := mustBuild(t, domain.NewDeclaredParcelID, "parcel-1")

	chain, err := dispositions.ListVisiblePostIntakeDispositionChain(ctx, viewScope(t, "tenant-1", "customer-1"), parcel)
	if err != nil {
		t.Fatal(err)
	}
	if len(chain) != 2 || chain[0].Version() != 1 || chain[0].Direction() != domain.PostIntakeReturn ||
		chain[1].Version() != 2 || chain[1].Direction() != domain.PostIntakeContinue || chain[1].Basis().String() != "SYN-BASIS" {
		t.Fatalf("链 = %+v, want 第 1 份退运、第 2 份继续", chain)
	}

	for name, scope := range map[string]domain.ShipmentReadScope{
		"别的客户": viewScope(t, "tenant-1", "customer-2"),
		"别的租户": viewScope(t, "tenant-2", "customer-1"),
	} {
		hidden, err := dispositions.ListVisiblePostIntakeDispositionChain(ctx, scope, parcel)
		if err != nil {
			t.Fatal(err)
		}
		if len(hidden) != 0 {
			t.Fatalf("%s看见了这条链：%+v", name, hidden)
		}
	}
}
