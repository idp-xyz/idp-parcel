package postgres_test

import (
	"context"
	"reflect"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"

	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
	"go.idp.xyz/idp-parcel/migrations"
)

// Covers: 迁移 settlement_accounting/0078 施加在存有旧答案的库上——存着按包裹直接成本毛利行（账期词 DIRECT）或答不出毛利那一行
// 的户各记一份 PENDING 的整户重算请求，从 PARCELS 起、游标为空、已重算 0；已走完的旧请求重置回起点；只有对账单账期上经营
// 结果的户与什么都没有的户不记。
func TestTheSegmentGapReleaseQueuesARederiveForEveryTenantWithStoredAnswers(t *testing.T) {
	ctx := t.Context()
	conn, err := pgx.Connect(ctx, pgtest.FreshDatabase(t))
	if err != nil {
		t.Fatalf("连空库：%v", err)
	}
	defer conn.Close(context.WithoutCancel(ctx))
	if _, err := conn.Exec(ctx, `CREATE SCHEMA settlement_accounting`); err != nil {
		t.Fatalf("建 schema：%v", err)
	}
	assets, err := migrations.SettlementAccounting()
	if err != nil {
		t.Fatalf("读迁移：%v", err)
	}
	const target = "0078_direct_operating_rederive_after_segment_gaps"
	var queue *migrations.Asset
	for index := range assets {
		if assets[index].Name == target {
			queue = &assets[index]
			break
		}
		if _, err := conn.Exec(ctx, assets[index].SQL); err != nil {
			t.Fatalf("施加 %s：%v", assets[index].Name, err)
		}
	}
	if queue == nil {
		t.Fatalf("没有找到迁移 %s", target)
	}
	if _, err := conn.Exec(ctx, `
		INSERT INTO settlement_accounting.operating_result
			(tenant_id, scope_ref, period_ref, basis, currency, components, margin_minor, version, as_of, content_digest, recorded_at)
		VALUES ('SYN-TENANT-01', 'SYN-PARCEL-0005', 'DIRECT', 'ESTIMATED', 'CNY', '[{"side":"REVENUE"}]', 1200, 'v1', now(), 'SYN-DIGEST-1', now()),
		       ('SYN-TENANT-03', 'SYN-SCOPE-03', '2026-10', 'ESTIMATED', 'CNY', '[{"side":"REVENUE"}]', 800, 'v1', now(), 'SYN-DIGEST-3', now());
		INSERT INTO settlement_accounting.direct_operating_disposition (tenant_id, scope_ref, basis, disposition, recorded_at)
		VALUES ('SYN-TENANT-02', 'SYN-PARCEL-0007', 'CONFIRMED', 'PENDING_JUDGMENT', now());
		INSERT INTO settlement_accounting.direct_operating_rederive_request
			(tenant_id, requested_at, state, phase, after_parcel, after_occurrence, after_occurrence_version, rederived, finished_at)
		VALUES ('SYN-TENANT-02', now() - interval '1 day', 'DONE', 'OCCURRENCES', 'SYN-PARCEL-0009', 'SYN-OCC-1', 'v2', 40, now() - interval '1 hour')`); err != nil {
		t.Fatalf("落旧答案：%v", err)
	}
	if _, err := conn.Exec(ctx, queue.SQL); err != nil {
		t.Fatalf("施加 %s：%v", target, err)
	}

	rows, err := conn.Query(ctx, `SELECT tenant_id || '|' || state || '|' || phase || '|' || coalesce(after_parcel, '-') || '|' ||
			coalesce(after_occurrence, '-') || '|' || coalesce(after_occurrence_version, '-') || '|' || rederived || '|' ||
			(finished_at IS NULL) || '|' || (requested_at > now() - interval '1 minute')
		  FROM settlement_accounting.direct_operating_rederive_request ORDER BY tenant_id`)
	if err != nil {
		t.Fatal(err)
	}
	got, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		t.Fatal(err)
	}
	want := []string{
		"SYN-TENANT-01|PENDING|PARCELS|-|-|-|0|true|true",
		"SYN-TENANT-02|PENDING|PARCELS|-|-|-|0|true|true",
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("重算请求 = %v\nwant %v", got, want)
	}
}

// Covers: 迁移 settlement_accounting/0085 施加在存有单元答案的库上——「读不到服务产品形态」那一种答案整个删掉，别的答案不动；
// 存过这一种答案的户各记一份从起点开始的整户重算，真包裹上的同样答案由重算写回；没有这一种答案的户不记。
func TestForgettingUnitAnswersQueuesARederiveForTheTenantsThatHeldThem(t *testing.T) {
	ctx := t.Context()
	conn, err := pgx.Connect(ctx, pgtest.FreshDatabase(t))
	if err != nil {
		t.Fatalf("连空库：%v", err)
	}
	defer conn.Close(context.WithoutCancel(ctx))
	if _, err := conn.Exec(ctx, `CREATE SCHEMA settlement_accounting`); err != nil {
		t.Fatalf("建 schema：%v", err)
	}
	assets, err := migrations.SettlementAccounting()
	if err != nil {
		t.Fatalf("读迁移：%v", err)
	}
	const target = "0085_direct_operating_forget_unit_answers"
	var forget *migrations.Asset
	for index := range assets {
		if assets[index].Name == target {
			forget = &assets[index]
			break
		}
		if _, err := conn.Exec(ctx, assets[index].SQL); err != nil {
			t.Fatalf("施加 %s：%v", assets[index].Name, err)
		}
	}
	if forget == nil {
		t.Fatalf("没有找到迁移 %s", target)
	}
	if _, err := conn.Exec(ctx, `
		INSERT INTO settlement_accounting.direct_operating_disposition (tenant_id, scope_ref, basis, disposition, reason, recorded_at)
		VALUES ('SYN-TENANT-01', 'SYN-CU-01', 'CONFIRMED', 'INCOMPLETE_COST', 'SERVICE_FORM_UNOBSERVED', now()),
		       ('SYN-TENANT-01', 'SYN-PARCEL-01', 'ESTIMATED', 'INCOMPLETE_COST', 'NOT_FINAL', now()),
		       ('SYN-TENANT-02', 'SYN-CU-02', 'ESTIMATED', 'INCOMPLETE_COST', 'SERVICE_FORM_UNOBSERVED', now()),
		       ('SYN-TENANT-03', 'SYN-PARCEL-03', 'ESTIMATED', 'INCOMPLETE_COST', 'NOT_FINAL', now());
		INSERT INTO settlement_accounting.direct_operating_rederive_request
			(tenant_id, requested_at, state, phase, after_parcel, after_occurrence, after_occurrence_version, rederived, finished_at)
		VALUES ('SYN-TENANT-02', now() - interval '1 day', 'DONE', 'OCCURRENCES', 'SYN-PARCEL-0009', 'SYN-OCC-1', 'v2', 40, now() - interval '1 hour')`); err != nil {
		t.Fatalf("落旧答案：%v", err)
	}
	if _, err := conn.Exec(ctx, forget.SQL); err != nil {
		t.Fatalf("施加 %s：%v", target, err)
	}

	collect := func(sql string) []string {
		t.Helper()
		rows, err := conn.Query(ctx, sql)
		if err != nil {
			t.Fatal(err)
		}
		got, err := pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil {
			t.Fatal(err)
		}
		return got
	}
	if got, want := collect(`SELECT tenant_id || '|' || scope_ref FROM settlement_accounting.direct_operating_disposition ORDER BY 1`),
		[]string{"SYN-TENANT-01|SYN-PARCEL-01", "SYN-TENANT-03|SYN-PARCEL-03"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("留下的答案 = %v\nwant %v", got, want)
	}
	if got, want := collect(`SELECT tenant_id || '|' || state || '|' || phase || '|' || coalesce(after_parcel, '-') || '|' || rederived || '|' ||
			(finished_at IS NULL) || '|' || (requested_at > now() - interval '1 minute')
		  FROM settlement_accounting.direct_operating_rederive_request ORDER BY tenant_id`),
		[]string{"SYN-TENANT-01|PENDING|PARCELS|-|0|true|true", "SYN-TENANT-02|PENDING|PARCELS|-|0|true|true"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("重算请求 = %v\nwant %v", got, want)
	}
}

// Covers: 迁移 settlement_accounting/0086 把目录建起来之前散在参数册与费用里的编码收进目录作第一版、名称留空：每个租户
// 每个编码一行，没登费用项目的 BUY 触发不收；读口照编码交回、名称为空。
func TestTheFeeItemCatalogueMigrationCollectsTheCodesAlreadyInUse(t *testing.T) {
	ctx := t.Context()
	conn, err := pgx.Connect(ctx, pgtest.FreshDatabase(t))
	if err != nil {
		t.Fatalf("连空库：%v", err)
	}
	defer conn.Close(context.WithoutCancel(ctx))
	if _, err := conn.Exec(ctx, `CREATE SCHEMA settlement_accounting`); err != nil {
		t.Fatalf("建 schema：%v", err)
	}
	assets, err := migrations.SettlementAccounting()
	if err != nil {
		t.Fatalf("读迁移：%v", err)
	}
	const target = "0086_fee_item_catalogue"
	var catalogue *migrations.Asset
	for index := range assets {
		if assets[index].Name == target {
			catalogue = &assets[index]
			break
		}
		if _, err := conn.Exec(ctx, assets[index].SQL); err != nil {
			t.Fatalf("施加 %s：%v", assets[index].Name, err)
		}
	}
	if catalogue == nil {
		t.Fatalf("没有找到迁移 %s", target)
	}
	if _, err := conn.Exec(ctx, `
		INSERT INTO settlement_accounting.fee_item_mapping (tenant_id, pricing_charge_code, fee_item, basis_ref, registered_at)
		VALUES ('SYN-TENANT-01', 'BASE_FREIGHT', 'SYN-FEE-FREIGHT', 'SYN-CLAUSE-1', now()),
		       ('SYN-TENANT-01', 'MINIMUM_CHARGE', 'SYN-FEE-FREIGHT', 'SYN-CLAUSE-2', now()),
		       ('SYN-TENANT-02', 'BASE_FREIGHT', 'SYN-FEE-FREIGHT', 'SYN-CLAUSE-1', now());
		INSERT INTO settlement_accounting.buy_evaluation_trigger (tenant_id, occurrence_reason, moment, fee_item_ref, registered_at, revision)
		VALUES ('SYN-TENANT-01', 'ACTUAL_FULFILLMENT', 'OCCURRENCE_FORMED', NULL, now(), 1),
		       ('SYN-TENANT-01', 'ACTUAL_FULFILLMENT', 'OCCURRENCE_FORMED', 'SYN-FEE-LINEHAUL', now(), 2);
		INSERT INTO settlement_accounting.charge_confirmation_condition (tenant_id, fee_item, required_basis_kind, registered_at)
		VALUES ('SYN-TENANT-01', 'SYN-FEE-WH', 'WAREHOUSE_WORK_OCCURRED', now());
		INSERT INTO settlement_accounting.allocation_fee_item_rule (tenant_id, fee_item, rule_version, registered_at)
		VALUES ('SYN-TENANT-02', 'SYN-FEE-SHARED', 'SYN-ALLOC-RULE-01@1', now())`); err != nil {
		t.Fatalf("落旧参数：%v", err)
	}
	if _, err := conn.Exec(ctx, catalogue.SQL); err != nil {
		t.Fatalf("施加 %s：%v", target, err)
	}
	rows, err := conn.Query(ctx, `
		SELECT tenant_id || '/' || fee_item || '/' || revision || '/' || COALESCE(name, '∅')
		  FROM settlement_accounting.fee_item_current ORDER BY 1`)
	if err != nil {
		t.Fatal(err)
	}
	got, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		t.Fatal(err)
	}
	want := []string{
		"SYN-TENANT-01/SYN-FEE-FREIGHT/1/∅", "SYN-TENANT-01/SYN-FEE-LINEHAUL/1/∅", "SYN-TENANT-01/SYN-FEE-WH/1/∅",
		"SYN-TENANT-02/SYN-FEE-FREIGHT/1/∅", "SYN-TENANT-02/SYN-FEE-SHARED/1/∅",
	}
	if strings.Join(got, ",") != strings.Join(want, ",") {
		t.Fatalf("目录 = %v\nwant %v", got, want)
	}
}
