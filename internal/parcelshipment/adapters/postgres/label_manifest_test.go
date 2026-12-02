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
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// 本文件对真实 PostgreSQL 16 证渠道交接清单的持久化：清单与各行往返不丢格、定局只落一次、按读回时的状态保存、占用只算
// 没被拒绝的清单、租户隔离由 SQL 条件承担。

func newLabelManifests(t *testing.T) (*adapter.LabelManifests, bentoapp.Transactor) {
	t.Helper()
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	repository, err := adapter.NewLabelManifests(db)
	if err != nil {
		t.Fatalf("构造清单仓储：%v", err)
	}
	return repository, db.Transactor()
}

func manifestEntry(t *testing.T, transaction, parcel, identifier string) domain.LabelManifestEntry {
	t.Helper()
	entry, err := domain.NewLabelManifestEntry(mustBuild(t, domain.NewLabelTransactionID, transaction),
		mustBuild(t, domain.NewDeclaredParcelID, parcel), mustBuild(t, domain.NewChannelParcelIdentifier, identifier))
	if err != nil {
		t.Fatal(err)
	}
	return entry
}

func establishedManifest(t *testing.T, tenant, id string, establishedAt time.Time, entries ...domain.LabelManifestEntry) domain.LabelManifest {
	t.Helper()
	manifest, err := domain.EstablishLabelManifest(domain.EstablishLabelManifestSpec{
		Tenant: mustBuild(t, domain.NewTenantID, tenant), ID: mustBuild(t, domain.NewLabelManifestID, id),
		ChannelAccount:  mustBuild(t, domain.NewChannelAccountReference, "channel-account-1"),
		ServiceProvider: mustBuild(t, domain.NewChannelServiceProviderReference, "party-channel-1"),
		Entries:         entries, HandoverDate: "2026-12-03", EntryPostalCode: "90745",
		Origin:        domain.LabelManifestOrigin{Street: "1 SYN Hub Rd", City: "Carson", Region: "CA", PostalCode: "90745"},
		EstablishedAt: establishedAt,
	})
	if err != nil {
		t.Fatalf("建立清单：%v", err)
	}
	return manifest
}

func mustInsertManifest(t *testing.T, repository *adapter.LabelManifests, transactor bentoapp.Transactor, manifest domain.LabelManifest) {
	t.Helper()
	if !insertManifest(t, repository, transactor, manifest) {
		t.Fatalf("清单 %s 没插进去", manifest.ID())
	}
}

// insertManifest 在一笔事务里插一张清单，交回插没插进去。
func insertManifest(t *testing.T, repository *adapter.LabelManifests, transactor bentoapp.Transactor, manifest domain.LabelManifest) bool {
	t.Helper()
	var inserted bool
	mustWithinTransaction(t, transactor, t.Context(), func(txCtx context.Context) error {
		var err error
		inserted, err = repository.Insert(txCtx, manifest)
		return err
	})
	return inserted
}

func mustSaveManifest(t *testing.T, repository *adapter.LabelManifests, transactor bentoapp.Transactor, manifest domain.LabelManifest, from domain.LabelManifestState) bool {
	t.Helper()
	var saved bool
	mustWithinTransaction(t, transactor, t.Context(), func(txCtx context.Context) error {
		var err error
		saved, err = repository.Save(txCtx, manifest, from)
		return err
	})
	return saved
}

// Covers: 清单往返——建立的内容（渠道账号、渠道服务方、各行与次序、交接日期、邮编、发件地址）原样读回；同一标识再插答
// 已有、不改；发往渠道与受理各落一步，受理的清单号、文件摘要与格式、录入人与原件、落定时刻读得回；按过期的状态保存答
// 没存上、库里不动；别的租户读不到；查看口按建立时刻从新到旧。
func TestALabelManifestRoundTripsThroughItsSteps(t *testing.T) {
	repository, transactor := newLabelManifests(t)
	tenant := mustBuild(t, domain.NewTenantID, "tenant-a")
	id := mustBuild(t, domain.NewLabelManifestID, "manifest-1")
	manifest := establishedManifest(t, "tenant-a", "manifest-1", labelEstablishedAt,
		manifestEntry(t, "label-txn-1", "parcel-2", "CH-0002"), manifestEntry(t, "label-txn-1", "parcel-1", "CH-0001"))
	mustWithinTransaction(t, transactor, t.Context(), func(txCtx context.Context) error {
		return repository.LockChannelAccount(txCtx, manifest.Tenant(), manifest.ChannelAccount())
	})
	mustInsertManifest(t, repository, transactor, manifest)

	found, exists, err := repository.FindByID(t.Context(), tenant, id)
	if err != nil || !exists {
		t.Fatalf("读回：exists = %v, err = %v", exists, err)
	}
	entries := found.Entries()
	if found.State() != domain.LabelManifestEstablished || found.ChannelAccount().String() != "channel-account-1" ||
		found.ServiceProvider().String() != "party-channel-1" || found.HandoverDate() != "2026-12-03" || found.EntryPostalCode() != "90745" ||
		found.Origin() != (domain.LabelManifestOrigin{Street: "1 SYN Hub Rd", City: "Carson", Region: "CA", PostalCode: "90745"}) ||
		!found.EstablishedAt().Equal(labelEstablishedAt) || len(entries) != 2 ||
		entries[0].Parcel().String() != "parcel-2" || entries[0].Identifier().String() != "CH-0002" || entries[1].Parcel().String() != "parcel-1" {
		t.Fatalf("读回的清单 = %+v / %+v", found, entries)
	}
	if _, settled := found.Settlement(); settled {
		t.Fatal("刚建立的清单读回带着定局")
	}
	duplicate := establishedManifest(t, "tenant-a", "manifest-1", labelEstablishedAt.Add(time.Hour), manifestEntry(t, "label-txn-9", "parcel-9", "CH-0009"))
	if insertManifest(t, repository, transactor, duplicate) {
		t.Fatal("同一标识再插却插进去了")
	}
	if _, exists, _ := repository.FindByID(t.Context(), mustBuild(t, domain.NewTenantID, "tenant-b"), id); exists {
		t.Fatal("别的租户读到了这张清单")
	}

	submitted, err := found.SubmitToChannel(labelEstablishedAt.Add(time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	if !mustSaveManifest(t, repository, transactor, submitted, domain.LabelManifestEstablished) {
		t.Fatal("发往渠道那一步没存上")
	}
	if mustSaveManifest(t, repository, transactor, submitted, domain.LabelManifestEstablished) {
		t.Fatal("按过期的状态保存却存上了")
	}
	digest, _ := domain.DigestLabelDocumentBody([]byte("%PDF-SYN"))
	accepted, err := submitted.Accept(domain.LabelManifestSettlement{
		Reference: mustBuild(t, domain.NewLabelManifestChannelReference, "SYN-MANIFEST-1"), DocumentDigest: digest,
		DocumentFormat: mustBuild(t, domain.NewLabelDocumentFormat, "PDF"), EnteredBy: "SYN-OPERATOR", Original: "SYN-RECEIPT-1",
		SettledAt: labelEstablishedAt.Add(2 * time.Minute),
	})
	if err != nil {
		t.Fatal(err)
	}
	if !mustSaveManifest(t, repository, transactor, accepted, domain.LabelManifestSubmittedToChannel) {
		t.Fatal("受理那一步没存上")
	}
	settledManifest, _, err := repository.FindByID(t.Context(), tenant, id)
	if err != nil {
		t.Fatal(err)
	}
	settlement, settled := settledManifest.Settlement()
	submittedAt, wasSubmitted := settledManifest.SubmittedAt()
	if !settled || !wasSubmitted || !submittedAt.Equal(labelEstablishedAt.Add(time.Minute)) || settledManifest.State() != domain.LabelManifestAccepted ||
		settlement.Reference.String() != "SYN-MANIFEST-1" || settlement.DocumentDigest != digest || settlement.DocumentFormat.String() != "PDF" ||
		settlement.EnteredBy != "SYN-OPERATOR" || settlement.Original != "SYN-RECEIPT-1" || !settlement.SettledAt.Equal(labelEstablishedAt.Add(2*time.Minute)) {
		t.Fatalf("定局读回 = %+v（settled = %v）", settlement, settled)
	}

	mustInsertManifest(t, repository, transactor, establishedManifest(t, "tenant-a", "manifest-2", labelEstablishedAt.Add(time.Hour), manifestEntry(t, "label-txn-2", "parcel-3", "CH-0003")))
	listed, err := repository.List(t.Context(), wholeTenantScope(tenant), 10)
	if err != nil || len(listed) != 2 || listed[0].Manifest.ID().String() != "manifest-2" || listed[1].Manifest.ID().String() != "manifest-1" ||
		len(listed[1].Visible) != 2 || listed[1].Partial {
		t.Fatalf("查看 = %d 张 %v", len(listed), err)
	}
}

// Covers: 占用——一张面单列在没被拒绝的清单上即被占；清单被拒绝之后放出来；别的租户的清单不占。
func TestALabelIsOccupiedByAnyManifestThatWasNotRejected(t *testing.T) {
	repository, transactor := newLabelManifests(t)
	tenant := mustBuild(t, domain.NewTenantID, "tenant-a")
	wanted := []domain.LabelManifestEntry{manifestEntry(t, "label-txn-1", "parcel-1", "CH-0001"), manifestEntry(t, "label-txn-1", "parcel-2", "CH-0002")}
	manifest := establishedManifest(t, "tenant-a", "manifest-1", labelEstablishedAt, wanted[0])
	mustInsertManifest(t, repository, transactor, manifest)
	mustInsertManifest(t, repository, transactor, establishedManifest(t, "tenant-b", "manifest-b", labelEstablishedAt, wanted[1]))

	occupied, err := repository.ListOccupied(t.Context(), tenant, wanted)
	if err != nil || len(occupied) != 1 || occupied[0].Parcel.String() != "parcel-1" || occupied[0].Manifest.String() != "manifest-1" {
		t.Fatalf("占用 = %+v %v", occupied, err)
	}
	rejected, err := manifest.Reject("SYN-DATE-NOT-ACCEPTED", "", "", labelEstablishedAt.Add(time.Minute))
	if err != nil {
		t.Fatal(err)
	}
	if !mustSaveManifest(t, repository, transactor, rejected, domain.LabelManifestEstablished) {
		t.Fatal("拒绝那一步没存上")
	}
	if occupied, err = repository.ListOccupied(t.Context(), tenant, wanted); err != nil || len(occupied) != 0 {
		t.Fatalf("被拒绝的清单仍占着面单：%+v %v", occupied, err)
	}
}

func TestLabelManifestWritesRefuseToRunOutsideATransaction(t *testing.T) {
	repository, _ := newLabelManifests(t)
	manifest := establishedManifest(t, "tenant-a", "manifest-1", labelEstablishedAt, manifestEntry(t, "label-txn-1", "parcel-1", "CH-0001"))
	if _, err := repository.Insert(t.Context(), manifest); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务建立应返回 ErrTransactionRequired，实得：%v", err)
	}
	if _, err := repository.Save(t.Context(), manifest, domain.LabelManifestEstablished); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务保存应返回 ErrTransactionRequired，实得：%v", err)
	}
	if err := repository.LockChannelAccount(t.Context(), manifest.Tenant(), manifest.ChannelAccount()); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务取锁应返回 ErrTransactionRequired，实得：%v", err)
	}
}
