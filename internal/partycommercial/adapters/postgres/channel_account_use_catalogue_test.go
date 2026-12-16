package postgres_test

import (
	"net/url"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	adapter "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// 目录行是各笔授权的最新修订：撤销后的那一笔上列为`已撤销`并带撤销时刻与依据，前一修订不另成一行；他租户的授权不上列；
// 按渠道、账号、被授权人筛与 q 各自生效。
func TestChannelAccountUseCatalogueListsTheLatestRevisionOfEachAuthorization(t *testing.T) {
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	registry, err := adapter.NewChannelAccountUseAuthorizations(db)
	if err != nil {
		t.Fatalf("构造登记册：%v", err)
	}
	catalogue, err := adapter.NewOperationsCatalogue(db)
	if err != nil {
		t.Fatalf("构造目录读面：%v", err)
	}
	transactor := db.Transactor()

	first := channelUseFixture(t, "tenant-1", "cauth-1", "ACCT-1", "operator-1", 1)
	mustSaveChannelAccountUse(t, transactor, registry, first)
	revoked, err := first.Authorization().Revoke(
		pcValue(t, domain.NewChannelAccountRevocationBasisReference, "holder-notice-1"),
		time.Date(2026, 3, 1, 0, 0, 0, 0, time.UTC),
	)
	if err != nil {
		t.Fatalf("revoke: %v", err)
	}
	second, err := first.Succeed(revoked)
	if err != nil {
		t.Fatalf("succeed: %v", err)
	}
	mustSaveChannelAccountUse(t, transactor, registry, second)
	mustSaveChannelAccountUse(t, transactor, registry, channelUseFixture(t, "tenant-1", "cauth-2", "ACCT-2", "operator-2", 1))
	mustSaveChannelAccountUse(t, transactor, registry, channelUseFixture(t, "tenant-2", "cauth-9", "ACCT-9", "operator-9", 1))

	list := func(values url.Values) []ports.ChannelAccountUseRow {
		t.Helper()
		rows, err := rowsOf(catalogue.ListChannelAccountUses(t.Context(), pcTenant(t, "tenant-1"), 10,
			pageQuery(t, ports.ChannelAccountUsePages, values)))
		if err != nil {
			t.Fatalf("上列授权：%v", err)
		}
		return rows
	}

	rows := list(url.Values{"sort": {"authorizationId"}})
	if len(rows) != 2 || rows[0].AuthorizationID != "cauth-1" || rows[1].AuthorizationID != "cauth-2" {
		t.Fatalf("上列 = %#v，want cauth-1、cauth-2 各一行", rows)
	}
	revokedRow := rows[0]
	if revokedRow.Revision != 2 || revokedRow.Status != "REVOKED" || !revokedRow.HasRevocation ||
		revokedRow.RevocationBasis != "holder-notice-1" || revokedRow.ChannelProductID != "CH-SG-POST" {
		t.Fatalf("撤销后的那一笔 = %#v", revokedRow)
	}
	if rows[1].Status != "PUBLISHED" || rows[1].HasRevocation || rows[1].HasEffectiveEnd {
		t.Fatalf("未撤销的那一笔 = %#v", rows[1])
	}

	// 修订链把两笔都交回、旧的在前：撤销只是链上的后一笔，前一笔照旧是当时有效的样子。
	revisions, err := catalogue.ListChannelAccountUseRevisions(t.Context(), pcTenant(t, "tenant-1"), pcValue(t, domain.NewChannelAccountUseAuthorizationID, "cauth-1"))
	if err != nil {
		t.Fatalf("修订链：%v", err)
	}
	if len(revisions) != 2 || revisions[0].Revision != 1 || revisions[0].Status != "PUBLISHED" || revisions[0].HasRevocation || revisions[1] != revokedRow {
		t.Fatalf("修订链 = %#v", revisions)
	}
	if absent, err := catalogue.ListChannelAccountUseRevisions(t.Context(), pcTenant(t, "tenant-2"), pcValue(t, domain.NewChannelAccountUseAuthorizationID, "cauth-1")); err != nil || len(absent) != 0 {
		t.Fatalf("别的租户读到了修订链：%#v %v", absent, err)
	}

	for label, values := range map[string]url.Values{
		"按账号":     {"accountId": {"ACCT-2"}},
		"按被授权人":   {"granteeId": {"operator-2"}},
		"q 搜被授权人": {"q": {"operator-2"}},
	} {
		if rows := list(values); len(rows) != 1 || rows[0].AuthorizationID != "cauth-2" {
			t.Fatalf("%s：%#v", label, rows)
		}
	}
	if rows := list(url.Values{"channelProductId": {"CH-OTHER"}}); len(rows) != 0 {
		t.Fatalf("按渠道筛到了别的渠道：%#v", rows)
	}
}
