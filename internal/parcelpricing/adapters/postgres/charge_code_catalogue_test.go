package postgres_test

import (
	"context"
	"errors"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
	"go.idp.xyz/idp-parcel/migrations"
)

func chargeCodeStore(t *testing.T) (*postgres.ChargeCodes, *bentopg.DB) {
	t.Helper()
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatal(err)
	}
	codes, err := postgres.NewChargeCodes(db)
	if err != nil {
		t.Fatal(err)
	}
	return codes, db
}

func chargeCodeRegistration(t *testing.T, code, name string) domain.ChargeCodeRegistration {
	t.Helper()
	parsed, err := domain.NewChargeCode(code)
	if err != nil {
		t.Fatal(err)
	}
	named, err := domain.NewChargeCodeName(name)
	if err != nil {
		t.Fatal(err)
	}
	registration, err := domain.NewChargeCodeRegistration(parsed, named)
	if err != nil {
		t.Fatal(err)
	}
	return registration
}

// Covers: 计价费用代码目录按代码排版次——新代码落第一版，与最新一版同名是重放，换名追加一版；读口只交最新一版；不在目录的码
// 照给定次序交回，租户各管各的。
func TestChargeCodeCatalogueAppendsARevisionPerRenameAndReadsTheLatest(t *testing.T) {
	codes, db := chargeCodeStore(t)
	tenant, err := domain.NewTenantID("SYN-TENANT-CC-" + strings.ReplaceAll(t.Name(), "/", "-"))
	if err != nil {
		t.Fatal(err)
	}
	other, err := domain.NewTenantID("SYN-TENANT-CC-OTHER-" + strings.ReplaceAll(t.Name(), "/", "-"))
	if err != nil {
		t.Fatal(err)
	}
	at := time.Date(2026, 12, 18, 2, 0, 0, 0, time.UTC)
	save := func(tenant domain.TenantID, code, name string, want ports.ChargeCodeSaveOutcome) {
		t.Helper()
		if err := db.Transactor().WithinTransaction(t.Context(), func(ctx context.Context) error {
			got, err := codes.SaveChargeCode(ctx, tenant, chargeCodeRegistration(t, code, name), at)
			if err != nil {
				return err
			}
			if got != want {
				return errors.New(string(got) + " != " + string(want))
			}
			return nil
		}); err != nil {
			t.Fatalf("登 %s %s：%v", code, name, err)
		}
	}
	save(tenant, "BASE_FREIGHT", "基础运费", ports.ChargeCodeRegistered)
	save(tenant, "BASE_FREIGHT", "基础运费", ports.ChargeCodeReplayed)
	save(tenant, "BASE_FREIGHT", "首重运费", ports.ChargeCodeRegistered)
	save(tenant, "FUEL_SURCHARGE", "燃油附加费", ports.ChargeCodeRegistered)
	save(other, "PEAK_SURCHARGE", "旺季附加费", ports.ChargeCodeRegistered)
	// 照着的已不是最新一版的不追加；同名的照样是重放。
	for name, want := range map[string]ports.ChargeCodeSaveOutcome{"别的名称": ports.ChargeCodeConflict, "首重运费": ports.ChargeCodeReplayed} {
		seen, err := domain.NewChargeCodeSeenRevision(1)
		if err != nil {
			t.Fatal(err)
		}
		if err := db.Transactor().WithinTransaction(t.Context(), func(ctx context.Context) error {
			got, err := codes.SaveChargeCode(ctx, tenant, chargeCodeRegistration(t, "BASE_FREIGHT", name).Seeing(seen), at)
			if err != nil {
				return err
			}
			if got != want {
				return errors.New(string(got) + " != " + string(want))
			}
			return nil
		}); err != nil {
			t.Fatalf("照着第 1 版登 %s：%v", name, err)
		}
	}

	listed, err := codes.ListChargeCodes(t.Context(), tenant)
	if err != nil {
		t.Fatal(err)
	}
	if len(listed) != 2 || listed[0].Code != "BASE_FREIGHT" || listed[0].Name != "首重运费" || listed[0].Revision != 2 ||
		!listed[0].RegisteredAt.Equal(at) || listed[1].Code != "FUEL_SURCHARGE" {
		t.Fatalf("读口 = %+v", listed)
	}
	missing, err := codes.UncataloguedChargeCodes(t.Context(), tenant, []string{"PEAK_SURCHARGE", "BASE_FREIGHT", "OVERSIZE_SURCHARGE"})
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(missing, []string{"PEAK_SURCHARGE", "OVERSIZE_SURCHARGE"}) {
		t.Fatalf("不在目录 = %v", missing)
	}
}

func TestChargeCodesRefuseToSaveOutsideATransaction(t *testing.T) {
	codes, _ := chargeCodeStore(t)
	tenant, err := domain.NewTenantID("SYN-TENANT-01")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := codes.SaveChargeCode(t.Context(), tenant, chargeCodeRegistration(t, "BASE_FREIGHT", "基础运费"), time.Now()); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatalf("事务外 Save 应答 ErrTransactionRequired，实得：%v", err)
	}
}

// Covers: 迁移把已发布的卡、草稿与仓储计费方案上用到的码都收进目录作第一版：标准代码带产品的参考名称，别的名称留空；
// 内置的最低收费不收；租户各收各的。
func TestTheChargeCodeCatalogueMigrationCollectsTheCodesAlreadyOnCards(t *testing.T) {
	ctx := t.Context()
	conn, err := pgx.Connect(ctx, pgtest.FreshDatabase(t))
	if err != nil {
		t.Fatalf("连空库：%v", err)
	}
	defer conn.Close(context.WithoutCancel(ctx))
	if _, err := conn.Exec(ctx, `CREATE SCHEMA parcel_pricing`); err != nil {
		t.Fatalf("建 schema：%v", err)
	}
	assets, err := migrations.ParcelPricing()
	if err != nil {
		t.Fatalf("读迁移：%v", err)
	}
	const target = "0020_charge_code_catalogue"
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
		INSERT INTO parcel_pricing.price_card_version (tenant_id, plan_id, plan_version, direction, purpose, scope, rate_table_id,
		    rate_table_version, effective_from, canonicalization, content_digest, source_file_name, source_file_sha256,
		    authorization_id, authorization_version, publication_approver, snapshot)
		VALUES ('SYN-TENANT-01', 'SYN-PLAN-1', 'v1', 'SELL', 'CUSTOMER_CHARGE', 'SYN-SCOPE', 'SYN-TABLE', 'v1', now(), 'PPC-1', 'd',
		    'card.xlsx', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'SYN-AUTH', 'v1', 'SYN-APPROVER',
		    '{"plan": {"baseChargeCode": "BASE_FREIGHT", "rules": [{"code": "SYN_HANDLING"}],
		      "surchargeRules": [{"code": "FUEL_SURCHARGE"}],
		      "chargeDependencies": [{"code": "FUEL_SURCHARGE", "includes": ["BASE_FREIGHT", "MINIMUM_CHARGE"]}]}}');
		INSERT INTO parcel_pricing.price_card_draft (tenant_id, plan_id, plan_version, status, source_file_name, source_file_sha256,
		    content_document, submitter, submitted_at)
		VALUES ('SYN-TENANT-02', 'SYN-PLAN-2', 'v1', 'DRAFT', 'card.xlsx', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
		    '{"plan": {"baseChargeCode": "LINEHAUL_FREIGHT", "rules": [{"code": "SYN_DRAFT_ONLY"}]}}', 'SYN-SUBMITTER', now()),
		       ('SYN-TENANT-02', 'SYN-PLAN-3', 'v1', 'DRAFT', 'broken.xlsx', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', '{"problems": []}', 'SYN-SUBMITTER', now());
		INSERT INTO parcel_pricing.warehouse_plan (tenant_id, plan_id, version, scope, currency, effective_from, content_digest, document)
		VALUES ('SYN-TENANT-02', 'SYN-WH-PLAN', '1', 'SYN-WH-SCOPE', 'CNY', now(), 'd', '{"Rules": [{"Code": "INBOUND_PIECE"}]}')`); err != nil {
		t.Fatalf("落旧卡：%v", err)
	}
	if _, err := conn.Exec(ctx, catalogue.SQL); err != nil {
		t.Fatalf("施加 %s：%v", target, err)
	}
	rows, err := conn.Query(ctx, `
		SELECT tenant_id || '/' || charge_code || '/' || revision || '/' || COALESCE(name, '∅')
		  FROM parcel_pricing.charge_code_current ORDER BY 1`)
	if err != nil {
		t.Fatal(err)
	}
	got, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		t.Fatal(err)
	}
	want := []string{
		"SYN-TENANT-01/BASE_FREIGHT/1/基础运费", "SYN-TENANT-01/FUEL_SURCHARGE/1/燃油附加费", "SYN-TENANT-01/SYN_HANDLING/1/∅",
		"SYN-TENANT-02/INBOUND_PIECE/1/∅", "SYN-TENANT-02/LINEHAUL_FREIGHT/1/干线运费", "SYN-TENANT-02/SYN_DRAFT_ONLY/1/∅",
	}
	if strings.Join(got, ",") != strings.Join(want, ",") {
		t.Fatalf("目录 = %v\nwant %v", got, want)
	}
}
