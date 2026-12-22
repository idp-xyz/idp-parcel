package main

import (
	"encoding/json"
	"testing"

	nrpostgres "go.idp.xyz/idp-parcel/internal/networkrouting/adapters/postgres"
	nrdomain "go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	nrports "go.idp.xyz/idp-parcel/internal/networkrouting/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
)

// 本文件对真实 PostgreSQL 经生产路由表证「没定出路线」的重驱：初始路由停在候选成本待判断，原因与头一处缺口（依据指名的
// 演示成本卡不在册）落未形成登记；之后照演示种子登那张卡，计价「参数已登记」信封经生产路由表扇到 NR 的重驱门，按受理那一拍
// 原样再跑——同一封接受决定、同一份地理投影——包裹定出路线、交出初始路由意图，「没定出路线」册与重驱队列都不再列它。

// TestARegisteredCostCardRedrivesTheNotFormedInitialRouteThroughProductionRoutes 是上面那条的派发取证。
func TestARegisteredCostCardRedrivesTheNotFormedInitialRouteThroughProductionRoutes(t *testing.T) {
	fixture := newSYNVerticalFixture(t)
	acceptDemoParcelWithGeoAndWeight(t, fixture)
	seedSYNPCEligibility(t, fixture)
	registerDemoNetworkSeeds(t, fixture.db)
	seedWiringCustomsCatalog(t, fixture.db, demoTenant, true)
	registerDemoZoneCatalogue(t, fixture.db)

	if _, err := fixture.beat.DispatchOnce(t.Context()); err != nil {
		t.Fatalf("第一拍：%v", err)
	}
	if status := outboxStatus(t, fixture.db, synV0DecisionID); status != "PUBLISHED" {
		t.Fatalf("接受信封 status = %q、失败码 %q, want PUBLISHED", status, recordedFailureCode(t, fixture.db, synV0DecisionID))
	}
	if reason := notFormedReasonOf(t, fixture, "SYN-PARCEL-01"); reason != "CANDIDATE_COSTS_PENDING" {
		t.Fatalf("未形成原因 = %q, want CANDIDATE_COSTS_PENDING（演示成本卡还没登）", reason)
	}
	fixture.assertNoInitialRoute(t)

	routes, err := nrpostgres.NewInitialRoutes(fixture.db)
	if err != nil {
		t.Fatalf("构造初始路由库：%v", err)
	}
	tenant := mustNR(t, nrdomain.NewTenantID, demoTenant)
	listed, err := routes.ListInitialRoutesNotFormed(t.Context(), tenant, customerscope.All(), 10, firstNotFormedPage(t))
	if err != nil || len(listed.Rows) != 1 {
		t.Fatalf("「没定出路线」册 = %+v err = %v, want 一件", listed.Rows, err)
	}
	gaps := listed.Rows[0].PendingCosts
	if len(gaps) != 1 || gaps[0].Cause != string(nrports.CostPendingPlanNotRegistered) || gaps[0].Plan == "" {
		raw, _ := json.Marshal(gaps)
		t.Fatalf("头一处缺口 = %s, want 依据指名的方案不在册、带方案引用", raw)
	}

	registerDemoCostCard(t, fixture.db)
	if n := fixture.countOutboxOfType(t, "parcel-pricing.pricing-parameter.registered"); n != 1 {
		t.Fatalf("计价参数已登记信封 %d 封, want 1", n)
	}
	if _, err := fixture.beat.DispatchOnce(t.Context()); err != nil {
		t.Fatalf("第二拍：%v", err)
	}
	if n := fixture.countSQL(t, `SELECT count(*) FROM `+migrate.SchemaBento+`.outbox
		WHERE event_type = 'parcel-pricing.pricing-parameter.registered' AND status = 'PUBLISHED'`); n != 1 {
		t.Fatalf("计价参数已登记信封定稿 %d 封, want 1", n)
	}
	if n := fixture.countInitialRoutes(t); n != 1 {
		t.Fatalf("initial_route 行数 = %d, want 1——重驱之后定出路线", n)
	}
	if n := fixture.countOutboxOfType(t, synV0InitialRouteType); n != 1 {
		t.Fatalf("初始路由信封 %d 封, want 1", n)
	}
	if n := fixture.countRouteHandoffLogs(t); n != 1 {
		t.Fatalf("route_handoff_log 行数 = %d, want 1——重驱按原交接关联重放，不另立一份交接", n)
	}
	if listed, err := routes.ListInitialRoutesNotFormed(t.Context(), tenant, customerscope.All(), 10, firstNotFormedPage(t)); err != nil || len(listed.Rows) != 0 {
		t.Fatalf("定出路线之后「没定出路线」册 = %+v err = %v, want 空", listed.Rows, err)
	}
	if queued, err := routes.ListRedrivableNotFormed(t.Context(), tenant, nil, 10); err != nil || len(queued) != 0 {
		t.Fatalf("定出路线之后重驱队列 = %+v err = %v, want 空", queued, err)
	}
}

// firstNotFormedPage 解出「没定出路线」册的第一页查询。
func firstNotFormedPage(t *testing.T) cataloguepage.Query {
	t.Helper()
	query, err := nrports.InitialRouteNotFormedPages.Decode(nil)
	if err != nil {
		t.Fatalf("解出第一页查询：%v", err)
	}
	return query
}
