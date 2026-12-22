package postgres_test

import (
	"context"
	"testing"
	"time"

	adapter "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// 本文件对真实 PostgreSQL 证往来单位通讯录读面。
//
//	SYN-BOOK-1  第二版已生效、换了人，第三版还没到生效时点——此刻是第二版的那两位
//	SYN-BOOK-2  有生效资料、一位联系人都没登
//	SYN-BOOK-3  只有还没到生效时点的一版，不在列
//	SYN-BOOK-4  是一家公司主体所在的单位，这本册上留着的旧资料不作数，不在列
//	SYN-BOOK-5  与 SYN-BOOK-1 同一位财务联系人，供翻页与检索
//	另一个租户登了同编码的一家，读不到
func TestBusinessPartyContactBookListsTheEffectiveContactsOfOutsideParties(t *testing.T) {
	profiles, db := newBusinessPartyProfiles(t)
	identities, err := adapter.NewPartyIdentityRegistrations(db)
	if err != nil {
		t.Fatal(err)
	}
	ctx, transactor := t.Context(), db.Transactor()
	past, future := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC), time.Now().UTC().AddDate(1, 0, 0)
	contact := func(name, phone string, purposes ...domain.ContactPurpose) domain.LegalEntityContact {
		built, err := domain.NewLegalEntityContactWithDetails(name, "", phone, domain.LegalEntityContactDetails{Purposes: purposes, PrimaryFor: purposes})
		if err != nil {
			t.Fatal(err)
		}
		return built
	}
	save := func(tenant, party string, revision int, from time.Time, contacts ...domain.LegalEntityContact) {
		t.Helper()
		content, err := domain.NewBusinessPartyProfileContent(domain.BusinessPartyProfileParts{
			Names: []domain.LocalizedPartyName{{Language: "en", Name: "SYN " + party}}, Contacts: contacts,
			BankAccounts: []domain.LegalEntityBankAccount{{HolderName: "合成单位", BankName: "SYN 银行", AccountNumber: "6222000000000001", Currency: "CNY"}},
		})
		if err != nil {
			t.Fatal(err)
		}
		built, err := domain.NewBusinessPartyProfileRevision(pcTenant(t, tenant), pcValue(t, domain.NewPartyID, party), revision,
			pcValue(t, domain.NewBusinessPartyProfileBasisReference, "SYN-PROFILE-BASIS"), from, content)
		if err != nil {
			t.Fatal(err)
		}
		mustWithinPublicationTransaction(t, transactor, ctx, func(txCtx context.Context) error {
			_, err := profiles.SaveBusinessPartyProfile(txCtx, built)
			return err
		})
	}
	finance := contact("SYN 林悦", "021-0000-0201", domain.ContactFinance)
	save(identityPageTenant, "SYN-BOOK-1", 1, past, contact("SYN 旧人", "021-0000-0100"))
	save(identityPageTenant, "SYN-BOOK-1", 2, past.AddDate(0, 1, 0), contact("SYN 周一", "021-0000-0202", domain.ContactOperations), finance)
	save(identityPageTenant, "SYN-BOOK-1", 3, future, contact("SYN 明年的人", "021-0000-0300"))
	save(identityPageTenant, "SYN-BOOK-2", 1, past)
	save(identityPageTenant, "SYN-BOOK-3", 1, future, contact("SYN 还没来的人", "021-0000-0400"))
	save(identityPageTenant, "SYN-BOOK-4", 1, past, contact("SYN 我方旧资料", "021-0000-0500"))
	save(identityPageTenant, "SYN-BOOK-5", 1, past, finance)
	save("SYN-TENANT-02", "SYN-BOOK-1", 1, past, contact("SYN 别家的人", "021-0000-0600"))
	mustSavePartyIdentity(t, transactor, func(txCtx context.Context) (ports.PartyRegistrySaveOutcome, error) {
		return identities.SaveBusinessParty(txCtx, synPartyFixture(t, "SYN-BOOK-4", "SYN 我方单位", past))
	})
	mustSavePartyIdentity(t, transactor, func(txCtx context.Context) (ports.PartyRegistrySaveOutcome, error) {
		return identities.SaveLegalEntity(txCtx, synLegalEntityFixture(t, "SYN-BOOK-LE-4", "SYN-BOOK-4"))
	})

	list := func(query cataloguepage.Query, limit int) (cataloguepage.Result[ports.BusinessPartyContactRow], error) {
		return profiles.ListBusinessPartyContacts(ctx, pcTenant(t, identityPageTenant), limit, query)
	}
	idOf := func(row ports.BusinessPartyContactRow) string { return row.PartyID }
	page, err := list(firstPage(t, ports.BusinessPartyContactPages), 50)
	if err != nil {
		t.Fatal(err)
	}
	if got := joinedBy(page.Rows, idOf); got != "SYN-BOOK-1,SYN-BOOK-2,SYN-BOOK-5" || page.Total != 3 || page.Next != "" {
		t.Fatalf("通讯录 = %s（共 %d，next %q）", got, page.Total, page.Next)
	}
	first := page.Rows[0]
	if first.ProfileRevision != 2 || len(first.Contacts) != 2 || first.Contacts[0].Name() != "SYN 周一" || first.Contacts[1].Phone() != "021-0000-0201" ||
		len(first.Names) != 1 || first.Names[0].Name != "SYN SYN-BOOK-1" {
		t.Fatalf("SYN-BOOK-1 = %+v", first)
	}
	if second := page.Rows[1]; second.ProfileRevision != 1 || len(second.Contacts) != 0 {
		t.Fatalf("SYN-BOOK-2 = %+v", second)
	}

	head, err := list(firstPage(t, ports.BusinessPartyContactPages), 2)
	if err != nil || joinedBy(head.Rows, idOf) != "SYN-BOOK-1,SYN-BOOK-2" || head.Total != 3 {
		t.Fatalf("第一页 = %s（共 %d，%v）", joinedBy(head.Rows, idOf), head.Total, err)
	}
	tail, err := list(nextPage(t, ports.BusinessPartyContactPages, "", head.Next), 2)
	if err != nil || joinedBy(tail.Rows, idOf) != "SYN-BOOK-5" || tail.Next != "" {
		t.Fatalf("第二页 = %s（next %q，%v）", joinedBy(tail.Rows, idOf), tail.Next, err)
	}
	assertFilteredPages(t, "通讯录", ports.BusinessPartyContactPages, list, idOf, []pageCase{
		{query: "q=%E6%9E%97%E6%82%A6", want: "SYN-BOOK-1,SYN-BOOK-5"},
		{query: "q=021-0000-0202", want: "SYN-BOOK-1"},
		{query: "q=%E6%98%8E%E5%B9%B4%E7%9A%84%E4%BA%BA", want: ""},
		{query: "sort=-partyId", want: "SYN-BOOK-5,SYN-BOOK-2,SYN-BOOK-1"},
	})
	assertEmptyCatalogue(t, "通讯录", ports.BusinessPartyContactPages, func(query cataloguepage.Query, limit int) (cataloguepage.Result[ports.BusinessPartyContactRow], error) {
		return profiles.ListBusinessPartyContacts(ctx, pcTenant(t, "SYN-TENANT-03"), limit, query)
	})
}
