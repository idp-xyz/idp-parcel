package main

import (
	"sync"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	networkapp "go.idp.xyz/idp-parcel/internal/networkrouting/application"
	networkdomain "go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	networkports "go.idp.xyz/idp-parcel/internal/networkrouting/ports"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// 本文件对真实 PostgreSQL 证网络目录在线登记的重放：同一身份的同一版再交，生产装配答具名的 `ALREADY_REGISTERED`，
// 不是没形成答案；一行不动、目录修订不再推、「网络定义已登记」不再交。两笔同时登同一版，后一笔等前一笔提交之后照样答
// 已在册，不撞主键。离线登记口走同一登记用例，答案相同。输入是隔离合成，只记 `S`。

// Covers: `/network-catalog-*-registrations` 同一版再交答已在册（节点与服务日历两种身份形状），以及同时两笔。
func TestTheWiredNetworkCatalogRegistrationAnswersAReplayAsAlreadyRegistered(t *testing.T) {
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	registration, err := buildNetworkCatalogRegistrationOrchestration(db)
	if err != nil {
		t.Fatalf("装配网络目录登记编排：%v", err)
	}
	ctx := t.Context()
	const tenantID = "SYN-TENANT-API-NR-REPLAY"
	tenant, err := networkdomain.NewTenantID(tenantID)
	if err != nil {
		t.Fatalf("构造租户：%v", err)
	}
	effective := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	node := networkapp.RegisterNodeVersionCommand{TenantID: tenant, Node: networkports.NodeDefinitionVersion{
		Code: "SYN-API-NODE-REPLAY", Version: 1, BusinessTimezone: "Asia/Shanghai", EffectiveFrom: effective,
	}}
	processing := 120
	calendar := networkapp.RegisterServiceCalendarVersionCommand{TenantID: tenant, Calendar: networkports.ServiceCalendarDefinitionVersion{
		TargetKind: networkports.TargetNode, TargetCode: "SYN-API-NODE-REPLAY", Version: 1, EffectiveFrom: effective,
		ProcessingMinutes: &processing,
	}}
	count := func(query string) int {
		t.Helper()
		var rows int
		if err := pool.QueryRow(ctx, query, tenantID).Scan(&rows); err != nil {
			t.Fatalf("数行 %q：%v", query, err)
		}
		return rows
	}
	revision := func() int {
		return count(`SELECT COALESCE(max(revision), 0)::int FROM network_routing.network_catalog_revision WHERE tenant_id = $1`)
	}
	envelopes := func() int {
		return count(`SELECT count(*)::int FROM bento.outbox WHERE scope = $1 AND event_type = 'network-routing.network-definition.registered'`)
	}
	expect := func(what string, result networkapp.RegisterCatalogResult, err error, want networkapp.RegisterCatalogOutcome) {
		t.Helper()
		if err != nil {
			t.Fatalf("%s：没形成答案：%v", what, err)
		}
		if result.Outcome() != want {
			t.Fatalf("%s：outcome = %s（refusal %s），想要 %s", what, result.Outcome(), result.RefusalReason(), want)
		}
	}

	result, err := registration.RegisterNodeVersion(ctx, node)
	expect("节点首登", result, err, networkapp.CatalogRegistered)
	result, err = registration.RegisterServiceCalendarVersion(ctx, calendar)
	expect("日历首登", result, err, networkapp.CatalogRegistered)
	if revision() != 2 || envelopes() != 2 {
		t.Fatalf("首登两笔之后：修订 %d、信 %d，想要 2 与 2", revision(), envelopes())
	}

	result, err = registration.RegisterNodeVersion(ctx, node)
	expect("节点同一版再交", result, err, networkapp.CatalogAlreadyRegistered)
	if result.Outcome().String() != "ALREADY_REGISTERED" {
		t.Fatalf("已在册的线上名 = %q", result.Outcome().String())
	}
	// 内容换了、版本号没换，照样是这一版已在册：册只增不改，要变得另起版本号，先登的那一行一格不动。
	changed := node
	changed.Node.BusinessTimezone = "Asia/Singapore"
	result, err = registration.RegisterNodeVersion(ctx, changed)
	expect("节点同一版换内容再交", result, err, networkapp.CatalogAlreadyRegistered)
	result, err = registration.RegisterServiceCalendarVersion(ctx, calendar)
	expect("日历同一版再交", result, err, networkapp.CatalogAlreadyRegistered)
	if revision() != 2 || envelopes() != 2 {
		t.Fatalf("再交之后：修订 %d、信 %d，想要照旧 2 与 2", revision(), envelopes())
	}
	var timezone string
	if err := pool.QueryRow(ctx, `SELECT business_timezone FROM network_routing.logistics_node_version
		WHERE tenant_id = $1 AND node_code = 'SYN-API-NODE-REPLAY' AND version = 1`, tenantID).Scan(&timezone); err != nil || timezone != "Asia/Shanghai" {
		t.Fatalf("先登的那一行应一格不动：时区 %q err=%v", timezone, err)
	}

	// 两笔同时登同一身份的同一版：恰一笔已登记、另一笔已在册，都不报错。
	racing := networkapp.RegisterNodeVersionCommand{TenantID: tenant, Node: networkports.NodeDefinitionVersion{
		Code: "SYN-API-NODE-RACE", Version: 1, BusinessTimezone: "Asia/Shanghai", EffectiveFrom: effective,
	}}
	outcomes := make([]networkapp.RegisterCatalogOutcome, 2)
	failures := make([]error, 2)
	var group sync.WaitGroup
	for index := range outcomes {
		group.Add(1)
		go func() {
			defer group.Done()
			answer, err := registration.RegisterNodeVersion(ctx, racing)
			outcomes[index], failures[index] = answer.Outcome(), err
		}()
	}
	group.Wait()
	registered, already := 0, 0
	for index, outcome := range outcomes {
		if failures[index] != nil {
			t.Fatalf("同时登的一笔没形成答案：%v", failures[index])
		}
		switch outcome {
		case networkapp.CatalogRegistered:
			registered++
		case networkapp.CatalogAlreadyRegistered:
			already++
		}
	}
	if registered != 1 || already != 1 {
		t.Fatalf("同时两笔：已登记 %d、已在册 %d，想要各 1（%v）", registered, already, outcomes)
	}
}
