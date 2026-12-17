package postgres_test

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	adapter "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// 本文件对真实 PostgreSQL 证「运营余额或信用状况已上调」与推进余额的那一笔同生共死：收款映射头一回立起余额行时交一封
// （账户级映射另交信用状况那一封），退回往下推不交，映射回滚则行与信都不留；不在事务里入队被框架拒。消费侧认的类型串与本口
// 写的是不是同一个，由 cmd/parcel-dispatch 那条走生产路由表的用例证。

const operationalPositionRaisedType = "settlement-accounting.operational-position.raised"

func raisedFundsHandler(
	t *testing.T,
	db *bentopg.DB,
	clock ports.Clock,
) (*application.MapExternalFundsHandler, *adapter.OutboxOperationalPositionRaisedHandoff) {
	t.Helper()
	store, err := outbox.NewStore(db)
	if err != nil {
		t.Fatalf("构造 Outbox Store：%v", err)
	}
	raised, err := adapter.NewOutboxOperationalPositionRaisedHandoff(db, store, clock)
	if err != nil {
		t.Fatalf("构造上调交接：%v", err)
	}
	postings, applications := mustReceiptPostings(t, db), mustApplications(t, db)
	handler, err := application.NewMapExternalFundsHandler(application.MapExternalFundsDeps{
		Facts: mustFundsFacts(t, db), Mappings: mustFundsMappings(t, db), Applications: applications,
		Downstream: nopHandoff{}, FactHandoff: nopHandoff{}, Clock: clock,
		Books: postings, Balances: postings, Standings: postings, PositionRaised: raised,
		ClaimTargets: absentClaimTargets{}, Recoveries: absentRecoveries{}, FactLocks: applications,
	})
	if err != nil {
		t.Fatal(err)
	}
	return handler, raised
}

// raisedKinds 按入队先后列出这一类信封的 registrationKind。
func raisedKinds(t *testing.T, pool *pgxpool.Pool) []string {
	t.Helper()
	rows, err := pool.Query(t.Context(),
		`SELECT payload FROM `+migrate.SchemaBento+`.outbox WHERE event_type = $1 ORDER BY recorded_at, event_id`,
		operationalPositionRaisedType)
	if err != nil {
		t.Fatalf("读信封：%v", err)
	}
	defer rows.Close()
	var kinds []string
	for rows.Next() {
		var payload []byte
		if err := rows.Scan(&payload); err != nil {
			t.Fatalf("读载荷：%v", err)
		}
		var body map[string]string
		if err := json.Unmarshal(payload, &body); err != nil {
			t.Fatalf("译载荷：%v", err)
		}
		if body["tenantId"] != "tenant-receipt" || body["account"] != "acct-1" {
			t.Fatalf("payload = %v, want tenant-receipt / acct-1", body)
		}
		kinds = append(kinds, body["registrationKind"])
	}
	return kinds
}

// Covers: 对账单收款映射头一回立起余额行，同事务交一封 OPERATIONAL_BALANCE；退回把余额往下推，不交；映射回滚，行与信都不留。
func TestAReceiptThatOpensTheBalanceAnnouncesItAndARollbackLeavesNothing(t *testing.T) {
	db, pool := receiptPostingDB(t)
	ctx := t.Context()
	seedCustomerReceiptScope(t, pool)
	clock := &movingClock{at: time.Date(2026, 12, 10, 8, 0, 0, 0, time.UTC)}
	handler, _ := raisedFundsHandler(t, db, clock)
	tenant := receiptTenant(t)

	rollback := errors.New("回滚")
	if err := db.Transactor().WithinTransaction(ctx, func(txCtx context.Context) error {
		if _, err := handler.AdoptFact(txCtx, receiptFact(tenant, "SYN-RECEIPT-ROLLBACK", domain.FundsReceiptConfirmed, 10_000, "v1")); err != nil {
			return err
		}
		if _, err := handler.Map(txCtx, receiptMap(tenant, "SYN-MAP-ROLLBACK", "SYN-RECEIPT-ROLLBACK", domain.TargetStatement, "stmt-1")); err != nil {
			return err
		}
		return rollback
	}); !errors.Is(err, rollback) {
		t.Fatalf("事务应以回滚错误结束，实得：%v", err)
	}
	if kinds := raisedKinds(t, pool); len(kinds) != 0 {
		t.Fatalf("回滚后信封 = %v, want 无", kinds)
	}
	if _, err := mustBalances(t, db).LoadBalance(ctx, tenant, receiptScope(t)); !errors.Is(err, ports.ErrOperationalBalanceNotRegistered) {
		t.Fatalf("回滚后余额行仍在：%v", err)
	}

	saWithin(t, db.Transactor(), ctx, func(txCtx context.Context) error {
		if _, err := handler.AdoptFact(txCtx, receiptFact(tenant, "SYN-RECEIPT-1", domain.FundsReceiptConfirmed, 10_000, "v1")); err != nil {
			return err
		}
		_, err := handler.Map(txCtx, receiptMap(tenant, "SYN-MAP-1", "SYN-RECEIPT-1", domain.TargetStatement, "stmt-1"))
		return err
	})
	if kinds := raisedKinds(t, pool); len(kinds) != 1 || kinds[0] != "OPERATIONAL_BALANCE" {
		t.Fatalf("立起余额后信封 = %v, want [OPERATIONAL_BALANCE]", kinds)
	}

	clock.at = clock.at.Add(time.Hour)
	saWithin(t, db.Transactor(), ctx, func(txCtx context.Context) error {
		if _, err := handler.AdoptFact(txCtx, receiptFact(tenant, "SYN-RETURN-1", domain.FundsReturned, 4_000, "v1")); err != nil {
			return err
		}
		_, err := handler.Map(txCtx, receiptMap(tenant, "SYN-MAP-RETURN", "SYN-RETURN-1", domain.TargetStatement, "stmt-1"))
		return err
	})
	assertPosted(t, pool, 6_000, 0, 0)
	if kinds := raisedKinds(t, pool); len(kinds) != 1 {
		t.Fatalf("退回之后信封 = %v, want 仍为一封——往下推解不开任何等待", kinds)
	}

	clock.at = clock.at.Add(time.Hour)
	saWithin(t, db.Transactor(), ctx, func(txCtx context.Context) error {
		if _, err := handler.AdoptFact(txCtx, receiptFact(tenant, "SYN-RECEIPT-2", domain.FundsReceiptConfirmed, 1_000, "v1")); err != nil {
			return err
		}
		_, err := handler.Map(txCtx, receiptMap(tenant, "SYN-MAP-2", "SYN-RECEIPT-2", domain.TargetStatement, "stmt-1"))
		return err
	})
	if kinds := raisedKinds(t, pool); len(kinds) != 2 || kinds[1] != "OPERATIONAL_BALANCE" {
		t.Fatalf("再进一笔钱之后信封 = %v, want 两封 OPERATIONAL_BALANCE", kinds)
	}
}

// Covers: 账户级映射头一回同时立起余额行与信用状况行，各交一封；不在事务里入队被拒——信封只能落在推进余额的那一笔里。
func TestAnAccountMappingAnnouncesBothPositionsAndOnlyInsideATransaction(t *testing.T) {
	db, pool := receiptPostingDB(t)
	ctx := t.Context()
	seedCustomerReceiptScope(t, pool)
	clock := &movingClock{at: time.Date(2026, 12, 10, 8, 0, 0, 0, time.UTC)}
	handler, raised := raisedFundsHandler(t, db, clock)
	tenant := receiptTenant(t)

	saWithin(t, db.Transactor(), ctx, func(txCtx context.Context) error {
		if _, err := handler.AdoptFact(txCtx, receiptFact(tenant, "SYN-RECEIPT-ACCT", domain.FundsReceiptConfirmed, 5_000, "v1")); err != nil {
			return err
		}
		_, err := handler.Map(txCtx, receiptMap(tenant, "SYN-MAP-ACCT", "SYN-RECEIPT-ACCT", domain.TargetAccount, "acct-1"))
		return err
	})
	kinds := raisedKinds(t, pool)
	if len(kinds) != 2 || kinds[0] == kinds[1] {
		t.Fatalf("账户级映射信封 = %v, want OPERATIONAL_BALANCE 与 CREDIT_STANDING 各一封", kinds)
	}
	if err := raised.HandOffOperationalPositionRaised(ctx, ports.OperationalPositionRaisedIntent{
		Tenant: tenant, Scope: receiptScope(t), Kind: ports.OperationalBalancePosition, AsOf: clock.at,
	}); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatalf("无事务入队应返回 ErrTransactionRequired，实得：%v", err)
	}
}
