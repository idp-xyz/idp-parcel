package postgres_test

import (
	"context"
	"reflect"
	"testing"

	"github.com/jackc/pgx/v5"

	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
	"go.idp.xyz/idp-parcel/migrations"
)

// Covers: 迁移 settlement_accounting/0079 施加在已有承运商调整的库上——旧的一笔原样留着，它指的那一件成了只有一件的清单；施加之后
// 承运商调整多指一件、报关费不指批次、服务费没有发生时刻，库里各拒一次。
func TestTheManualCostMigrationKeepsExistingAdjustmentsOnTheirParcel(t *testing.T) {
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
	const target = "0079_manual_expected_cost_for_services"
	var widen *migrations.Asset
	for index := range assets {
		if assets[index].Name == target {
			widen = &assets[index]
			break
		}
		if _, err := conn.Exec(ctx, assets[index].SQL); err != nil {
			t.Fatalf("施加 %s：%v", assets[index].Name, err)
		}
	}
	if widen == nil {
		t.Fatalf("没有找到迁移 %s", target)
	}
	if _, err := conn.Exec(ctx, `INSERT INTO settlement_accounting.supplier_cost_adjustment
		(tenant_id, version, supplier_ref, parcel_id, fee_item, kind, basis, currency, amount_minor, original, entered_by, registered_at)
		VALUES ('SYN-TENANT-01', 'ADJ/SYN-OLD', 'SYN-CARRIER', 'SYN-PARCEL-OLD', 'SYN-FEE', 'SURCHARGE', 'residential', 'USD', 550, 'SYN-NOTICE', 'OPERATOR/SYN-CLERK', now())`); err != nil {
		t.Fatalf("落旧的一笔：%v", err)
	}
	if _, err := conn.Exec(ctx, widen.SQL); err != nil {
		t.Fatalf("施加 %s：%v", target, err)
	}
	var parcels []string
	var untouched bool
	if err := conn.QueryRow(ctx, `SELECT parcel_ids, declaration_ref IS NULL AND incurred_at IS NULL AND amount_minor = 550 AND kind = 'SURCHARGE'
		FROM settlement_accounting.supplier_cost_adjustment WHERE version = 'ADJ/SYN-OLD'`).Scan(&parcels, &untouched); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(parcels, []string{"SYN-PARCEL-OLD"}) || !untouched {
		t.Fatalf("旧的一笔 = %v untouched=%v", parcels, untouched)
	}
	const insert = `INSERT INTO settlement_accounting.supplier_cost_adjustment
		(tenant_id, version, supplier_ref, parcel_ids, declaration_ref, incurred_at, fee_item, kind, basis, currency, amount_minor, original, entered_by, registered_at)
		VALUES ('SYN-TENANT-01', $1, 'SYN-CARRIER', $2, $3, CASE WHEN $4 THEN now() END, 'SYN-FEE', $5, 'basis', 'USD', 100, 'SYN-NOTICE', 'OPERATOR/SYN-CLERK', now())`
	unit := "SYN-DU"
	for name, row := range map[string]struct {
		parcels     []string
		declaration *string
		incurred    bool
		kind        string
		accepted    bool
	}{
		"整月仓租不落在包裹上":  {[]string{}, nil, true, "SERVICE_FEE", true},
		"报关费落在一批上":    {[]string{"P1", "P2"}, &unit, true, "CUSTOMS_FEE", true},
		"承运商调整指两件":    {[]string{"P1", "P2"}, nil, false, "SURCHARGE", false},
		"报关费不指批次":     {[]string{"P1"}, nil, true, "CUSTOMS_FEE", false},
		"服务费没有发生时刻":   {[]string{"P1"}, nil, false, "SERVICE_FEE", false},
		"指了批次却没有包裹":   {[]string{}, &unit, true, "SERVICE_FEE", false},
		"集外的种类":       {[]string{"P1"}, nil, true, "RENT", false},
		"包裹清单里混进空的一格": {[]string{"P1", ""}, nil, true, "SERVICE_FEE", false},
	} {
		_, err := conn.Exec(ctx, insert, "ADJ/"+name, row.parcels, row.declaration, row.incurred, row.kind)
		if (err == nil) != row.accepted {
			t.Fatalf("%s：err=%v，want 收下 %v", name, err, row.accepted)
		}
	}
	if _, err := conn.Exec(ctx, insert, "ADJ/SYN-SECOND", []string{"P1", "P2"}, &unit, true, "CUSTOMS_FEE"); err == nil {
		t.Fatal("同一批收下了第二笔报关费")
	}
}
