package postgres_test

import (
	"context"
	"errors"
	"testing"
	"time"

	bentoapp "go.idp.xyz/idp-bento-go/application"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	adapter "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

func labelDocumentBodyFixture(t *testing.T) (*adapter.LabelDocumentBodies, bentoapp.Transactor, domain.TenantID) {
	t.Helper()
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	store, err := adapter.NewLabelDocumentBodies(db)
	if err != nil {
		t.Fatal(err)
	}
	tenant, err := domain.NewTenantID("tenant-a")
	if err != nil {
		t.Fatal(err)
	}
	return store, db.Transactor(), tenant
}

// Covers: 存放口与载荷记录同一条事务纪律——无事务上下文不得落本体。
func TestLabelDocumentBodiesRefuseToStoreOutsideATransaction(t *testing.T) {
	store, _, tenant := labelDocumentBodyFixture(t)
	format, _ := domain.NewLabelDocumentFormat("PDF")
	_, err := store.StoreLabelDocument(t.Context(), tenant, ports.LabelDocumentBody{Format: format, MediaType: "application/pdf", Bytes: []byte("%PDF-1.4")},
		ports.LabelDocumentProvenance{StoredAt: time.Now()})
	if !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务存放应返回 ErrTransactionRequired，实得：%v", err)
	}
}

// Covers: 本体按（租户，摘要）落下并原样读回；同一份字节再存答同一个定位符、不另占一份；来历两格一起落；别的租户读不到。
func TestLabelDocumentBodiesRoundTripByDigestAndDeduplicate(t *testing.T) {
	store, transactor, tenant := labelDocumentBodyFixture(t)
	format, _ := domain.NewLabelDocumentFormat("PDF")
	body := ports.LabelDocumentBody{Format: format, MediaType: "application/pdf", Bytes: []byte("%PDF-1.4 synthetic label")}
	storedAt := time.Date(2026, 12, 1, 9, 0, 0, 0, time.UTC)
	ctx := t.Context()

	var first, second ports.StoredLabelDocument
	if err := transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		var err error
		first, err = store.StoreLabelDocument(txCtx, tenant, body, ports.LabelDocumentProvenance{EnteredBy: "OPERATOR/SYN-OPERATOR-01", Original: "USPS-PORTAL/ORDER-7", StoredAt: storedAt})
		if err != nil {
			return err
		}
		second, err = store.StoreLabelDocument(txCtx, tenant, body, ports.LabelDocumentProvenance{StoredAt: storedAt.Add(time.Hour)})
		return err
	}); err != nil {
		t.Fatalf("存放：%v", err)
	}
	expected, _ := domain.DigestLabelDocumentBody(body.Bytes)
	if first.Digest != expected || first.Locator != second.Locator || first.Locator.String() != "pg:label_document_body/"+expected.String() {
		t.Fatalf("first = %+v, second = %+v", first, second)
	}

	read, found, err := store.FindLabelDocument(ctx, tenant, expected)
	if err != nil || !found {
		t.Fatalf("读回：found=%v err=%v", found, err)
	}
	if string(read.Bytes) != string(body.Bytes) || read.MediaType != "application/pdf" || read.Format.String() != "PDF" {
		t.Fatalf("读回的本体 = %+v", read)
	}

	other, _ := domain.NewTenantID("tenant-b")
	if _, found, err := store.FindLabelDocument(ctx, other, expected); err != nil || found {
		t.Fatalf("别的租户读到了本体：found=%v err=%v", found, err)
	}
	missing, _ := domain.NewLabelDocumentDigest("sha256:none")
	if _, found, err := store.FindLabelDocument(ctx, tenant, missing); err != nil || found {
		t.Fatalf("不在册应答 found=false：found=%v err=%v", found, err)
	}
}

// Covers: 来历只给一半在存放口就拒，不到库上的 CHECK。
func TestLabelDocumentBodiesRejectHalfProvenance(t *testing.T) {
	store, transactor, tenant := labelDocumentBodyFixture(t)
	format, _ := domain.NewLabelDocumentFormat("PNG")
	err := transactor.WithinTransaction(t.Context(), func(txCtx context.Context) error {
		_, err := store.StoreLabelDocument(txCtx, tenant, ports.LabelDocumentBody{Format: format, MediaType: "image/png", Bytes: []byte{1, 2, 3}},
			ports.LabelDocumentProvenance{EnteredBy: "OPERATOR/SYN-OPERATOR-01", StoredAt: time.Now()})
		return err
	})
	if err == nil {
		t.Fatal("只给录入人不给原件应被拒")
	}
}
