package postgres_test

import (
	"context"
	"errors"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	adapter "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// Covers: 运单代录留痕（迁移 0040、0041）——代录人与所凭原件按（租户、命令种类、请求键、包裹）落一行；同一把键重放不写
// 第二行、先落的原件不被换掉；撤回、补充与取消、取消的两件包裹各是各的行；缺原件、撤回或补充却指了包裹、取消没指包裹的
// 记录不落。
func TestOnBehalfRecordsAreWrittenOncePerKey(t *testing.T) {
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	records, err := adapter.NewOnBehalfRecords(db)
	if err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()
	at := time.Date(2026, 12, 1, 8, 0, 0, 0, time.UTC)
	record := func(kind domain.OnBehalfCommandKind, key, parcel, original string) ports.OnBehalfRecord {
		return ports.OnBehalfRecord{
			TenantID: mustBuild(t, domain.NewTenantID, "tenant-1"), Kind: kind, RequestKey: key, Parcel: parcel,
			ShipmentRequestID: mustBuild(t, domain.NewShipmentRequestID, "REQ-1"),
			CustomerAccount:   mustBuild(t, domain.NewCustomerAccountID, "customer-1"),
			RecordedBy:        "https://issuer#alice", Original: original, RecordedAt: at,
		}
	}
	write := func(item ports.OnBehalfRecord) error {
		return db.Transactor().WithinTransaction(ctx, func(txCtx context.Context) error {
			return records.RecordOnBehalf(txCtx, item)
		})
	}
	for _, item := range []ports.OnBehalfRecord{
		record(domain.OnBehalfWithdrawal, "withdrawal-on-behalf:REQ-1", "", "SYN-MAIL-1"),
		record(domain.OnBehalfWithdrawal, "withdrawal-on-behalf:REQ-1", "", "SYN-MAIL-OTHER"),
		record(domain.OnBehalfParcelCancellation, "key-1", "parcel-1", "SYN-TICKET-1"),
		record(domain.OnBehalfParcelCancellation, "key-1", "parcel-2", "SYN-TICKET-1"),
		record(domain.OnBehalfSupplement, "supplement-on-behalf:REQ-1:VERSION-1", "", "SYN-TICKET-2"),
	} {
		if err := write(item); err != nil {
			t.Fatalf("落留痕 %s/%s：%v", item.Kind, item.Parcel, err)
		}
	}
	for name, bad := range map[string]ports.OnBehalfRecord{
		"缺原件":     record(domain.OnBehalfWithdrawal, "key-9", "", "  "),
		"撤回指了包裹":  record(domain.OnBehalfWithdrawal, "key-9", "parcel-1", "SYN-MAIL-1"),
		"补充指了包裹":  record(domain.OnBehalfSupplement, "key-9", "parcel-1", "SYN-MAIL-1"),
		"取消没指包裹":  record(domain.OnBehalfParcelCancellation, "key-9", "", "SYN-MAIL-1"),
		"命令种类不成立": record(domain.OnBehalfCommandKindInvalid, "key-9", "", "SYN-MAIL-1"),
	} {
		if err := write(bad); err == nil {
			t.Errorf("%s的留痕落了库", name)
		}
	}

	var rows int
	var original string
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM parcel_shipment.on_behalf_record`).Scan(&rows); err != nil || rows != 4 {
		t.Fatalf("留痕 %d 行 err=%v, want 4（重放不写第二行）", rows, err)
	}
	if err := pool.QueryRow(ctx, `SELECT original FROM parcel_shipment.on_behalf_record
	      WHERE command_kind = 'WITHDRAWAL' AND request_key = 'withdrawal-on-behalf:REQ-1'`).Scan(&original); err != nil || original != "SYN-MAIL-1" {
		t.Fatalf("重放换掉了先落的原件：%q err=%v", original, err)
	}
}

// Covers: PBC-08——代录留痕只经框架事务：它要与所记的那个决定同生共死，拿不到事务句柄时答 ErrTransactionRequired，不改用连接池。
func TestOnBehalfRecordsRefuseToRunOutsideATransaction(t *testing.T) {
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	records, err := adapter.NewOnBehalfRecords(db)
	if err != nil {
		t.Fatal(err)
	}
	err = records.RecordOnBehalf(t.Context(), ports.OnBehalfRecord{
		TenantID: mustBuild(t, domain.NewTenantID, "tenant-1"), Kind: domain.OnBehalfWithdrawal, RequestKey: "withdrawal-on-behalf:REQ-1",
		ShipmentRequestID: mustBuild(t, domain.NewShipmentRequestID, "REQ-1"),
		CustomerAccount:   mustBuild(t, domain.NewCustomerAccountID, "customer-1"),
		RecordedBy:        "https://issuer#alice", Original: "SYN-MAIL-1", RecordedAt: time.Date(2026, 12, 1, 8, 0, 0, 0, time.UTC),
	})
	if !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatalf("无事务落留痕：err = %v, want ErrTransactionRequired", err)
	}
	var rows int
	if err := pool.QueryRow(t.Context(), `SELECT count(*) FROM parcel_shipment.on_behalf_record`).Scan(&rows); err != nil || rows != 0 {
		t.Fatalf("被拒的留痕落了 %d 行 err=%v", rows, err)
	}
}
