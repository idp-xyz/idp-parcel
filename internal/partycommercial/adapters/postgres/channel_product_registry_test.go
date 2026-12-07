package postgres_test

import (
	"context"
	"errors"
	"testing"
	"time"

	bentoapp "go.idp.xyz/idp-bento-go/application"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	adapter "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// 本文件对真实 PostgreSQL 证渠道产品登记册（0056）：往返重建（承运商可缺、止期可缺）、撞键重放与冲突、跨租户读不到、
// 目录上列最新修订并按服务方与承运商筛、修订链按修订号升序。

var channelProductStartsAt = time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)

func newChannelProducts(t *testing.T) (*adapter.ChannelProducts, *adapter.OperationsCatalogue, bentoapp.Transactor) {
	t.Helper()
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	channels, err := adapter.NewChannelProducts(db)
	if err != nil {
		t.Fatalf("构造渠道产品登记册：%v", err)
	}
	catalogue, err := adapter.NewOperationsCatalogue(db)
	if err != nil {
		t.Fatalf("构造目录读口：%v", err)
	}
	return channels, catalogue, db.Transactor()
}

func channelProductFixture(t *testing.T, tenant, channel string, revision int, provider, carrier string, endsAt time.Time) domain.ChannelProductRegistration {
	t.Helper()
	effective, err := domain.NewEffectiveInterval(channelProductStartsAt, endsAt)
	if err != nil {
		t.Fatalf("new interval: %v", err)
	}
	spec := domain.ChannelProductSpec{
		Name:      pcValue(t, domain.NewChannelProductName, channel+" 名称"),
		Provider:  pcValue(t, domain.NewPartyID, provider),
		Effective: effective,
		Basis:     pcValue(t, domain.NewChannelProductBasisReference, "SYN-BASIS-"+channel),
	}
	if carrier != "" {
		spec.Carrier = pcValue(t, domain.NewPartyID, carrier)
	}
	registration, err := domain.NewChannelProductRegistration(pcTenant(t, tenant), pcValue(t, domain.NewChannelProductReference, channel), revision, spec)
	if err != nil {
		t.Fatalf("new channel product registration: %v", err)
	}
	return registration
}

func saveChannelProduct(t *testing.T, transactor bentoapp.Transactor, channels *adapter.ChannelProducts, registration domain.ChannelProductRegistration) ports.ChannelProductSaveOutcome {
	t.Helper()
	var outcome ports.ChannelProductSaveOutcome
	mustWithinPublicationTransaction(t, transactor, t.Context(), func(txCtx context.Context) error {
		var err error
		outcome, err = channels.SaveChannelProduct(txCtx, registration)
		return err
	})
	return outcome
}

// Covers: 往返重建与撞键代数；跨租户读不到。
func TestChannelProductRegistryRoundTripsAndNeverOverwrites(t *testing.T) {
	channels, _, transactor := newChannelProducts(t)
	ctx := t.Context()
	first := channelProductFixture(t, "SYN-TENANT-01", "SYN-CH-MERIDIAN-USPS", 1, "SYN-PARTY-MERIDIAN", "SYN-PARTY-USPS", time.Time{})
	if outcome := saveChannelProduct(t, transactor, channels, first); outcome != ports.ChannelProductSaved {
		t.Fatalf("首笔 outcome = %s", outcome)
	}
	if outcome := saveChannelProduct(t, transactor, channels, first); outcome != ports.ChannelProductAlreadyRegistered {
		t.Fatalf("重放 outcome = %s", outcome)
	}
	conflicting := channelProductFixture(t, "SYN-TENANT-01", "SYN-CH-MERIDIAN-USPS", 1, "SYN-PARTY-OTHER", "", time.Time{})
	if outcome := saveChannelProduct(t, transactor, channels, conflicting); outcome != ports.ChannelProductContentConflict {
		t.Fatalf("同修订异内容 outcome = %s", outcome)
	}

	endsAt := time.Date(2026, 12, 31, 0, 0, 0, 0, time.UTC)
	second := channelProductFixture(t, "SYN-TENANT-01", "SYN-CH-MERIDIAN-USPS", 2, "SYN-PARTY-MERIDIAN", "", endsAt)
	if outcome := saveChannelProduct(t, transactor, channels, second); outcome != ports.ChannelProductSaved {
		t.Fatalf("第二笔 outcome = %s", outcome)
	}

	var latest domain.ChannelProductRegistration
	var found bool
	mustWithinPublicationTransaction(t, transactor, ctx, func(txCtx context.Context) error {
		var err error
		latest, found, err = channels.LoadLatestChannelProduct(txCtx, pcTenant(t, "SYN-TENANT-01"), pcValue(t, domain.NewChannelProductReference, "SYN-CH-MERIDIAN-USPS"))
		return err
	})
	if !found || latest.Revision() != 2 || latest.Provider().String() != "SYN-PARTY-MERIDIAN" {
		t.Fatalf("最新修订 = found %v revision %d provider %s", found, latest.Revision(), latest.Provider())
	}
	if _, declared := latest.Carrier(); declared {
		t.Fatal("修订 2 没声明承运商，读回却有")
	}
	if got, bounded := latest.Effective().EndsAt(); !bounded || !got.Equal(endsAt) {
		t.Fatalf("止期 = %v(%v), want %v", got, bounded, endsAt)
	}
	if !latest.CoversStartOf(first.Effective()) {
		t.Fatal("修订 2 的有效期应覆盖 2026-01-01")
	}

	mustWithinPublicationTransaction(t, transactor, ctx, func(txCtx context.Context) error {
		_, found, err := channels.LoadLatestChannelProduct(txCtx, pcTenant(t, "SYN-TENANT-02"), pcValue(t, domain.NewChannelProductReference, "SYN-CH-MERIDIAN-USPS"))
		if found {
			t.Fatal("别的租户读到了这笔渠道产品")
		}
		return err
	})
}

// Covers: 目录上列各渠道产品的最新修订，按服务方、承运商筛，q 命中名称与依据；修订链升序，不在册答空切片。
func TestChannelProductCatalogueListsLatestRevisionsAndFilters(t *testing.T) {
	channels, catalogue, transactor := newChannelProducts(t)
	ctx := t.Context()
	for _, registration := range []domain.ChannelProductRegistration{
		channelProductFixture(t, "SYN-TENANT-01", "SYN-CH-A", 1, "SYN-PARTY-MERIDIAN", "SYN-PARTY-USPS", time.Time{}),
		channelProductFixture(t, "SYN-TENANT-01", "SYN-CH-B", 1, "SYN-PARTY-MERIDIAN", "SYN-PARTY-UPS", time.Time{}),
		channelProductFixture(t, "SYN-TENANT-01", "SYN-CH-C", 1, "SYN-PARTY-ONTRAC", "", time.Time{}),
		channelProductFixture(t, "SYN-TENANT-01", "SYN-CH-A", 2, "SYN-PARTY-MERIDIAN", "SYN-PARTY-USPS", time.Date(2027, 1, 1, 0, 0, 0, 0, time.UTC)),
	} {
		if outcome := saveChannelProduct(t, transactor, channels, registration); outcome != ports.ChannelProductSaved {
			t.Fatalf("登记 %s r%d：%s", registration.Channel(), registration.Revision(), outcome)
		}
	}
	tenant := pcTenant(t, "SYN-TENANT-01")
	assertFilteredPages(t, "渠道产品", ports.ChannelProductPages,
		func(query cataloguepage.Query, limit int) (cataloguepage.Result[ports.ChannelProductRow], error) {
			return catalogue.ListChannelProducts(ctx, tenant, limit, query)
		},
		func(row ports.ChannelProductRow) string { return row.ChannelProductID },
		[]pageCase{
			{"", "SYN-CH-A,SYN-CH-C,SYN-CH-B"},
			{"sort=channelProductId", "SYN-CH-A,SYN-CH-B,SYN-CH-C"},
			{"sort=channelProductId&providerId=SYN-PARTY-MERIDIAN", "SYN-CH-A,SYN-CH-B"},
			{"sort=channelProductId&carrierId=SYN-PARTY-UPS", "SYN-CH-B"},
			{"sort=channelProductId&q=ontrac", "SYN-CH-C"},
			{"sort=channelProductId&q=SYN-BASIS-SYN-CH-B", "SYN-CH-B"},
		})

	page, err := catalogue.ListChannelProducts(ctx, tenant, 10, rawPageQuery(t, ports.ChannelProductPages, "sort=channelProductId"))
	if err != nil {
		t.Fatal(err)
	}
	if row := page.Rows[0]; row.Revision != 2 || !row.HasEffectiveEnd || row.CarrierPartyID != "SYN-PARTY-USPS" {
		t.Fatalf("SYN-CH-A 行 = %+v, want 修订 2、有止期、承运商 USPS", row)
	}
	if row := page.Rows[2]; row.CarrierPartyID != "" {
		t.Fatalf("SYN-CH-C 没声明承运商，行上却是 %q", row.CarrierPartyID)
	}

	revisions, err := catalogue.ListChannelProductRevisions(ctx, tenant, pcValue(t, domain.NewChannelProductReference, "SYN-CH-A"))
	if err != nil || len(revisions) != 2 || revisions[0].Revision != 1 || revisions[1].Revision != 2 {
		t.Fatalf("修订链 = %+v err %v", revisions, err)
	}
	absent, err := catalogue.ListChannelProductRevisions(ctx, tenant, pcValue(t, domain.NewChannelProductReference, "SYN-CH-ABSENT"))
	if err != nil || absent == nil || len(absent) != 0 {
		t.Fatalf("不在册 = %#v err %v, want 空切片", absent, err)
	}
}

func TestChannelProductWritesRefuseToRunOutsideATransaction(t *testing.T) {
	channels, _, _ := newChannelProducts(t)
	if _, err := channels.SaveChannelProduct(t.Context(),
		channelProductFixture(t, "tenant-1", "SYN-CH-A", 1, "SYN-PARTY-PROVIDER", "", time.Time{}),
	); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务 SaveChannelProduct 应返回 ErrTransactionRequired，实得：%v", err)
	}
}
