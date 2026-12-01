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

func manualLabelEntryFixture(t *testing.T, step ports.ManualLabelEntryStep, original string) ports.ManualLabelEntry {
	t.Helper()
	tenant, err := domain.NewTenantID("tenant-a")
	if err != nil {
		t.Fatal(err)
	}
	transaction, err := domain.NewLabelTransactionID("label-txn-1")
	if err != nil {
		t.Fatal(err)
	}
	return ports.ManualLabelEntry{
		Tenant: tenant, Transaction: transaction, Step: step,
		EnteredBy: "OPERATOR/SYN-OPERATOR-01", Original: original, EnteredAt: labelEstablishedAt,
	}
}

// Covers: 手工留痕册的写口与面单交易同一条事务纪律——无事务上下文不得落库。
func TestManualLabelEntriesRefuseToRunOutsideATransaction(t *testing.T) {
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	entries, err := adapter.NewLabelTransactionManualEntries(db)
	if err != nil {
		t.Fatal(err)
	}
	if err := entries.RecordManualLabelEntry(t.Context(), manualLabelEntryFixture(t, ports.ManualLabelEstablishment, "")); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务留痕应返回 ErrTransactionRequired，实得：%v", err)
	}
}

// Covers: 留痕与交易同笔落下并读得回；一笔交易一步至多一条，再记撞键；记录渠道结果缺原件由库上 CHECK 拒。
func TestManualLabelEntriesLandWithTheTransactionAndKeepOnePerStep(t *testing.T) {
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	// 交易仓储与留痕册要共一个 DB：事务归属按 DB 认，各起一个会把同笔写入判成另一个事务主。
	repository, err := adapter.NewLabelTransactions(db)
	if err != nil {
		t.Fatal(err)
	}
	entries, err := adapter.NewLabelTransactionManualEntries(db)
	if err != nil {
		t.Fatal(err)
	}
	transactor := db.Transactor()
	ctx := t.Context()
	if err := transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		if _, err := repository.Insert(txCtx, establishedLabelTransactionFixture(t, "tenant-a", "label-txn-1", "parcel-1")); err != nil {
			return err
		}
		return entries.RecordManualLabelEntry(txCtx, manualLabelEntryFixture(t, ports.ManualLabelEstablishment, ""))
	}); err != nil {
		t.Fatalf("同笔落交易与留痕：%v", err)
	}

	var enteredBy string
	var enteredAt time.Time
	if err := pool.QueryRow(ctx,
		`SELECT entered_by, entered_at FROM parcel_shipment.label_transaction_manual_entry
		  WHERE tenant_id = 'tenant-a' AND label_transaction_id = 'label-txn-1' AND step = 'ESTABLISHMENT'`,
	).Scan(&enteredBy, &enteredAt); err != nil {
		t.Fatalf("读回留痕：%v", err)
	}
	if enteredBy != "OPERATOR/SYN-OPERATOR-01" || !enteredAt.Equal(labelEstablishedAt) {
		t.Fatalf("留痕 = %s @ %v", enteredBy, enteredAt)
	}

	if err := transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		return entries.RecordManualLabelEntry(txCtx, manualLabelEntryFixture(t, ports.ManualLabelEstablishment, ""))
	}); err == nil {
		t.Fatal("同一笔交易同一步再记一条应撞键")
	}
	if err := transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		return entries.RecordManualLabelEntry(txCtx, manualLabelEntryFixture(t, ports.ManualLabelChannelResult, "  "))
	}); err == nil {
		t.Fatal("记录渠道结果没有原件应被库上 CHECK 拒")
	}
}
