package postgres_test

import (
	"context"
	"errors"
	"testing"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
	adapter "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// Covers: 人工登记的交接留痕只在事务里写，交接册上列时说出那一版是谁照哪份原件录的；设备报来的那一版不带这一格。
func TestManualControlFactEntriesRefuseToRunOutsideATransaction(t *testing.T) {
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	entries, err := adapter.NewManualControlFactEntries(db)
	if err != nil {
		t.Fatal(err)
	}
	if err := entries.RecordManualHandover(t.Context(), ports.TransportHandoverKey{}, ports.ManualControlFactEntry{}); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatalf("事务外记交接留痕：%v，want ErrTransactionRequired", err)
	}
	if err := entries.RecordManualDeliveryAttempt(t.Context(), ports.DeliveryAttemptKey{}, ports.ManualControlFactEntry{}); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatalf("事务外记派送尝试留痕：%v，want ErrTransactionRequired", err)
	}
	if err := entries.RecordManualEffectiveDelivery(t.Context(), ports.EffectiveDeliveryKey{}, domain.DeliveryResultVersion{}, ports.ManualControlFactEntry{}); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatalf("事务外记有效交付留痕：%v，want ErrTransactionRequired", err)
	}
}

func TestReviewCatalogueSaysWhoEnteredAManualHandover(t *testing.T) {
	stores := newReviewCatalogueStores(t)
	ctx := t.Context()
	tenant := deliveryValue(t, domain.NewTenantID, "tenant-1")
	entries, err := adapter.NewManualControlFactEntries(stores.db)
	if err != nil {
		t.Fatal(err)
	}

	manual := handedOverRecord(t, "handover-v1")
	mustSaveHandover(t, stores.transactor, ctx, stores.handovers, manual)
	mustSaveHandover(t, stores.transactor, ctx, stores.handovers, refusedRecord(t, "handover-v2"))
	if err := stores.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		return entries.RecordManualHandover(txCtx, manual.Key, ports.ManualControlFactEntry{
			EnteredBy: "https://id.syn.example#SYN-CLERK", Original: "SYN-HANDOVER-NOTE-01", EnteredAt: handoverJudgedAtFixture,
		})
	}); err != nil {
		t.Fatalf("记人工登记留痕：%v", err)
	}

	rows, err := rowsOf(stores.catalogue.ListTransportHandovers(ctx, tenant, customerscope.All(), 10, firstPage(t, ports.TransportHandoverPages)))
	if err != nil {
		t.Fatalf("上列交接册：%v", err)
	}
	notes := map[string]*ports.ManualEntryNote{}
	for _, row := range rows {
		notes[row.Version] = row.ManualEntry
	}
	if note := notes["handover-v1"]; note == nil || note.EnteredBy != "https://id.syn.example#SYN-CLERK" || note.Original != "SYN-HANDOVER-NOTE-01" ||
		!note.EnteredAt.Equal(handoverJudgedAtFixture) {
		t.Fatalf("人工登记那一版的留痕 = %+v", note)
	}
	if note, present := notes["handover-v2"]; !present || note != nil {
		t.Fatalf("设备报来的那一版不该带留痕：%+v（在册 %v）", note, present)
	}
}
