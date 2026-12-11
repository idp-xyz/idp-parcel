package postgres_test

import (
	"context"
	"slices"
	"testing"

	"github.com/jackc/pgx/v5"

	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
	"go.idp.xyz/idp-parcel/migrations"
)

// Covers: 迁移 0041——线路与路由策略版本的适用范围由一格改成一组，存量行原样搬成一项、含义不变；库面守形：至少一项、项不
// 空、不重复。从空库按序施加本上下文的迁移，停在 0041 之前各落一行，再施加 0041。
func TestMigration0041MovesEachScopeIntoAOneItemSetAndGuardsTheShape(t *testing.T) {
	ctx := t.Context()
	conn, err := pgx.Connect(ctx, pgtest.FreshDatabase(t))
	if err != nil {
		t.Fatalf("连空库：%v", err)
	}
	defer conn.Close(context.WithoutCancel(ctx))
	if _, err := conn.Exec(ctx, `CREATE SCHEMA network_routing`); err != nil {
		t.Fatalf("建 schema：%v", err)
	}
	assets, err := migrations.NetworkRouting()
	if err != nil {
		t.Fatalf("读迁移：%v", err)
	}
	const target = "0041_product_scoped_catalog"
	var scoped *migrations.Asset
	for index := range assets {
		if assets[index].Name == target {
			scoped = &assets[index]
			break
		}
		if _, err := conn.Exec(ctx, assets[index].SQL); err != nil {
			t.Fatalf("施加 %s：%v", assets[index].Name, err)
		}
	}
	if scoped == nil {
		t.Fatalf("没有找到迁移 %s", target)
	}
	if _, err := conn.Exec(ctx, `INSERT INTO network_routing.line_version
		(tenant_id, line_code, version, segments, sole_node, business_timezone, applicable_scope, effective_from)
		VALUES ('SYN-TENANT-NR41', 'SYN-LINE-NR41', 1, '[]'::jsonb, 'SYN-NODE-NR41', 'Asia/Singapore', 'NETWORK_SERVICE',
		        '2026-01-01T00:00:00Z')`); err != nil {
		t.Fatalf("落 0041 之前的线路版本：%v", err)
	}
	if _, err := conn.Exec(ctx, `INSERT INTO network_routing.route_strategy_version
		(tenant_id, strategy_code, version, applicable_scope, effective_from)
		VALUES ('SYN-TENANT-NR41', 'SYN-RS-NR41', 1, 'NETWORK_SERVICE', '2026-01-01T00:00:00Z')`); err != nil {
		t.Fatalf("落 0041 之前的路由策略版本：%v", err)
	}

	if _, err := conn.Exec(ctx, scoped.SQL); err != nil {
		t.Fatalf("施加 %s：%v", target, err)
	}
	for table, code := range map[string]string{"line_version": "line_code", "route_strategy_version": "strategy_code"} {
		var scopes []string
		if err := conn.QueryRow(ctx, `SELECT applicable_scopes FROM network_routing.`+table+
			` WHERE tenant_id = 'SYN-TENANT-NR41'`).Scan(&scopes); err != nil {
			t.Fatalf("%s 读适用范围：%v", table, err)
		}
		if !slices.Equal(scopes, []string{"NETWORK_SERVICE"}) {
			t.Fatalf("%s 存量行的适用范围 = %v，want 原样一项", table, scopes)
		}
		for name, scopes := range map[string]string{
			"空组": `'{}'`, "空白项": `ARRAY['NETWORK_SERVICE', ' ']`, "重复项": `ARRAY['SYN-PRODUCT-EXPRESS', 'SYN-PRODUCT-EXPRESS']`,
		} {
			if _, err := conn.Exec(ctx, `UPDATE network_routing.`+table+` SET applicable_scopes = `+scopes+
				` WHERE `+code+` LIKE 'SYN-%NR41'`); err == nil {
				t.Fatalf("%s 收下了%s", table, name)
			}
		}
		if _, err := conn.Exec(ctx, `UPDATE network_routing.`+table+
			` SET applicable_scopes = ARRAY['NETWORK_SERVICE', 'SYN-PRODUCT-EXPRESS'] WHERE tenant_id = 'SYN-TENANT-NR41'`); err != nil {
			t.Fatalf("%s 拒了一组合法的服务目的与产品：%v", table, err)
		}
	}
}
