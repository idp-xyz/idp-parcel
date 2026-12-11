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

	adapter "go.idp.xyz/idp-parcel/internal/networkrouting/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/networkrouting/application"
	"go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	"go.idp.xyz/idp-parcel/internal/networkrouting/ports"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/outboxintent"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// 本文件对真实 PostgreSQL 证「网络定义已登记」那封信与版本行同生共死：登记口的事务壳提交，行与信各一；回滚，两样都不留；
// 同一版重放只有一封；不在事务里入队被框架拒。消费侧认的类型串与本口写的是不是同一个，由 cmd/parcel-dispatch 那条走
// 生产路由表的用例证。

const networkDefinitionTenant = "SYN-TENANT-NETDEF"

var networkDefinitionEffective = time.Date(2026, 9, 1, 0, 0, 0, 0, time.UTC)

func newNetworkDefinitionFixture(t *testing.T) (*application.NetworkCatalogRegistration, *adapter.OutboxNetworkDefinitionRegisteredHandoff, *bentopg.DB, *pgxpool.Pool) {
	t.Helper()
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	store, err := outbox.NewStore(db)
	if err != nil {
		t.Fatalf("构造 Outbox Store：%v", err)
	}
	handoff, err := adapter.NewOutboxNetworkDefinitionRegisteredHandoff(db, store, handoffTestClock{at: networkDefinitionEffective})
	if err != nil {
		t.Fatalf("构造交接：%v", err)
	}
	catalog, err := adapter.NewNetworkCatalog(db)
	if err != nil {
		t.Fatalf("构造网络目录：%v", err)
	}
	registration, err := application.NewNetworkCatalogRegistration(catalog)
	if err != nil {
		t.Fatalf("构造登记用例：%v", err)
	}
	return registration.WithRegisteredHandoff(handoff), handoff, db, pool
}

func networkDefinitionEventID(family, identity, version string) string {
	return string(outboxintent.FingerprintEventID("network-definition", networkDefinitionTenant, family, identity, version))
}

func syntheticStrategy(code string) application.RegisterRouteStrategyVersionCommand {
	return application.RegisterRouteStrategyVersionCommand{
		TenantID: domain.TenantID{},
		Strategy: ports.RouteStrategyDefinitionVersion{
			Code: code, Version: 1, ApplicableScopes: []string{"NETWORK_SERVICE"}, EffectiveFrom: networkDefinitionEffective,
		},
	}
}

// Covers: 登路线策略那一笔提交时 Outbox 恰好一封「网络定义已登记」，载荷两键是消费门要读的租户与种类；回滚那一笔
// 行与信都不留（信封不能比登记活得久，否则会叫醒一份等着一版根本不存在的策略的委托）。
func TestARouteStrategyRegistrationLeavesItsEnvelopeOnlyWhenItCommits(t *testing.T) {
	registration, _, db, pool := newNetworkDefinitionFixture(t)
	ctx := t.Context()
	tenant := scalar(t, domain.NewTenantID, networkDefinitionTenant)

	committed := syntheticStrategy("SYN-STRATEGY-NETDEF-1")
	committed.TenantID = tenant
	within(t, db.Transactor(), ctx, func(txCtx context.Context) error {
		result, err := registration.RegisterRouteStrategyVersion(txCtx, committed)
		if err == nil && result.Outcome() != application.CatalogRegistered {
			t.Fatalf("登记被拒：%s", result.RefusalReason())
		}
		return err
	})
	id := networkDefinitionEventID("route-strategy", "SYN-STRATEGY-NETDEF-1", "1")
	if n := countJudgmentIntents(t, pool, id); n != 1 {
		t.Fatalf("提交后信封 = %d 封, want 1", n)
	}
	var eventType string
	var payload []byte
	if err := pool.QueryRow(ctx,
		`SELECT event_type, payload FROM `+migrate.SchemaBento+`.outbox WHERE event_id = $1`, id,
	).Scan(&eventType, &payload); err != nil {
		t.Fatalf("读回信封：%v", err)
	}
	if eventType != "network-routing.network-definition.registered" {
		t.Fatalf("event type = %q", eventType)
	}
	var body map[string]any
	if err := json.Unmarshal(payload, &body); err != nil {
		t.Fatalf("译载荷：%v", err)
	}
	if body["tenantId"] != networkDefinitionTenant || body["registrationKind"] != "route-strategy" {
		t.Fatalf("payload = %v, want tenantId %s / registrationKind route-strategy", body, networkDefinitionTenant)
	}

	rolledBack := syntheticStrategy("SYN-STRATEGY-NETDEF-ROLLBACK")
	rolledBack.TenantID = tenant
	rollback := errors.New("回滚")
	if err := db.Transactor().WithinTransaction(ctx, func(txCtx context.Context) error {
		if _, err := registration.RegisterRouteStrategyVersion(txCtx, rolledBack); err != nil {
			return err
		}
		return rollback
	}); !errors.Is(err, rollback) {
		t.Fatalf("事务应以回滚错误结束，实得：%v", err)
	}
	if n := countJudgmentIntents(t, pool, networkDefinitionEventID("route-strategy", "SYN-STRATEGY-NETDEF-ROLLBACK", "1")); n != 0 {
		t.Fatalf("回滚后信封 = %d 封, want 0", n)
	}
	var rows int
	if err := pool.QueryRow(ctx,
		`SELECT count(*) FROM network_routing.route_strategy_version WHERE tenant_id = $1 AND strategy_code = $2`,
		networkDefinitionTenant, "SYN-STRATEGY-NETDEF-ROLLBACK",
	).Scan(&rows); err != nil {
		t.Fatalf("数版本行：%v", err)
	}
	if rows != 0 {
		t.Fatalf("回滚后版本行 = %d, want 0", rows)
	}
}

// Covers: 同一版重放只有一封（ID 由租户、族、身份、版本派生）；不在事务里入队被拒——信封只能落在登记的那一笔里。
func TestTheSameVersionAnnouncesOnceAndOnlyInsideATransaction(t *testing.T) {
	_, handoff, db, pool := newNetworkDefinitionFixture(t)
	ctx := t.Context()
	intent := ports.NetworkDefinitionRegisteredIntent{
		Tenant:   scalar(t, domain.NewTenantID, networkDefinitionTenant),
		Family:   ports.NodeDefinitionFamily,
		Identity: "SYN-NODE-NETDEF",
		Version:  1,
	}
	for range 2 {
		within(t, db.Transactor(), ctx, func(txCtx context.Context) error {
			return handoff.HandOffNetworkDefinitionRegistered(txCtx, intent)
		})
	}
	if n := countJudgmentIntents(t, pool, networkDefinitionEventID("node", "SYN-NODE-NETDEF", "1")); n != 1 {
		t.Fatalf("重放后信封 = %d 封, want 1", n)
	}
	if err := handoff.HandOffNetworkDefinitionRegistered(ctx, intent); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatalf("无事务入队应返回 ErrTransactionRequired，实得：%v", err)
	}
	blank := intent
	blank.Family = ports.NetworkDefinitionFamilyInvalid
	if err := db.Transactor().WithinTransaction(ctx, func(txCtx context.Context) error {
		return handoff.HandOffNetworkDefinitionRegistered(txCtx, blank)
	}); err == nil {
		t.Fatal("没有族的意图却入了队")
	}
}
