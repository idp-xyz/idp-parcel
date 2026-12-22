package postgres_test

import (
	"context"
	"reflect"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	adapter "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// 本文件对真实 PostgreSQL 证业务参与方读口行上给名录用的两样：联系人（取自此刻生效的那一版资料）与它担任角色所面对的
// 各方（取自在用的关系）。联系人在资料册的快照里、关系在关系册，目录读面各读一遍，这里把读法钉住。
//
//	SYN-ROW-A  资料登了两位联系人，第二位是财务的主要联系人；对 OUR-1 有两段关系（供应商已生效、承运商代理候选），
//	           对 OUR-2 有一段已生效，对 OUR-3 的那一段已撤销
//	SYN-ROW-B  资料登了一位联系人、没人被标为主要；第二版生效时点未到、换了人——此刻仍是第一版的那一位；没有关系
//	SYN-ROW-C  登过联系人，后一版已生效、一位都不带；没有关系
//	SYN-ROW-D  没登过资料；对 OUR-1 有一段候选的客户关系
//	SYN-ROW-OUR-1 / -2 / -3  相对方，自己不担任角色
func seedPartyRosterRows(t *testing.T) func(raw string) cataloguepage.Result[ports.BusinessPartyRow] {
	t.Helper()
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	registrations, err := adapter.NewPartyIdentityRegistrations(db)
	if err != nil {
		t.Fatal(err)
	}
	catalogue, err := adapter.NewOperationsCatalogue(db)
	if err != nil {
		t.Fatal(err)
	}
	profiles, err := adapter.NewBusinessPartyProfiles(db)
	if err != nil {
		t.Fatal(err)
	}
	transactor := db.Transactor()
	ctx := t.Context()
	tenant := pcTenant(t, identityPageTenant)

	names := map[string]string{
		"A": "SYN 名录单位 A", "B": "SYN 名录单位 B", "C": "SYN 名录单位 C", "D": "SYN 名录单位 D",
		"OUR-1": "SYN 我方乙", "OUR-2": "SYN 我方甲", "OUR-3": "SYN 我方丙",
	}
	for id, name := range names {
		registration := synPartyFixture(t, "SYN-ROW-"+id, name, identityEffectiveFrom)
		mustSavePartyIdentity(t, transactor, func(txCtx context.Context) (ports.PartyRegistrySaveOutcome, error) {
			return registrations.SaveBusinessParty(txCtx, registration)
		})
	}

	contact := func(name, email, phone string, primaryFor ...domain.ContactPurpose) domain.LegalEntityContact {
		built, err := domain.NewLegalEntityContactWithDetails(name, email, phone,
			domain.LegalEntityContactDetails{Purposes: primaryFor, PrimaryFor: primaryFor})
		if err != nil {
			t.Fatalf("contact %s: %v", name, err)
		}
		return built
	}
	profile := func(party string, revision int, effectiveFrom time.Time, contacts ...domain.LegalEntityContact) {
		parts := domain.BusinessPartyProfileParts{Contacts: contacts}
		if party == "SYN-ROW-A" {
			parts.CommonName = "SYN Alias"
			parts.Names = []domain.LocalizedPartyName{{Language: "ja", Name: "SYN 海運"}, {Language: "en-US", Name: "SYN Shipping"}}
			parts.Logo = &domain.ProfileLogo{MediaType: "image/png", Data: "iVBORw0KGgo="}
		}
		content, err := domain.NewBusinessPartyProfileContent(parts)
		if err != nil {
			t.Fatalf("profile content of %s: %v", party, err)
		}
		built, err := domain.NewBusinessPartyProfileRevision(tenant, pcValue(t, domain.NewPartyID, party), revision,
			pcValue(t, domain.NewBusinessPartyProfileBasisReference, "SYN-PROFILE-BASIS"), effectiveFrom, content)
		if err != nil {
			t.Fatalf("profile revision of %s: %v", party, err)
		}
		mustWithinPublicationTransaction(t, transactor, ctx, func(txCtx context.Context) error {
			outcome, err := profiles.SaveBusinessPartyProfile(txCtx, built)
			if err == nil && outcome != ports.BusinessPartyProfileSaved {
				t.Fatalf("save profile %s#%d = %v", party, revision, outcome)
			}
			return err
		})
	}
	past := identityEffectiveFrom
	profile("SYN-ROW-A", 1, past,
		contact("SYN 林一", "lin@example.invalid", "+00-000-0001"),
		contact("SYN 周二", "zhou@example.invalid", "+00-000-0002", domain.ContactFinance))
	profile("SYN-ROW-B", 1, past, contact("SYN 吴三", "", "+00-000-0003"))
	profile("SYN-ROW-B", 2, time.Now().UTC().Add(72*time.Hour), contact("SYN 郑四", "zheng@example.invalid", ""))
	profile("SYN-ROW-C", 1, past, contact("SYN 王五", "wang@example.invalid", ""))
	profile("SYN-ROW-C", 2, past.Add(24*time.Hour))

	for _, id := range []string{"SYN-ROW-OUR-1", "SYN-ROW-OUR-2", "SYN-ROW-OUR-3"} {
		mustSavePartyIdentity(t, transactor, func(ctx context.Context) (ports.PartyRegistrySaveOutcome, error) {
			return registrations.SaveLegalEntity(ctx, legalEntityRegistrationFixture(t, identityPageTenant, "SYN-LE-"+id, id))
		})
	}
	relate := func(id, holder, counterparty string, role domain.PartyRole, approved, revoked bool) {
		relationship := categoryRelationship(t, id, holder, counterparty, role, approved)
		saved := categoryRelationshipRegistration(t, id, 1, relationship)
		mustSavePartyIdentity(t, transactor, func(txCtx context.Context) (ports.PartyRegistrySaveOutcome, error) {
			return registrations.SaveRelationship(txCtx, saved)
		})
		if !revoked {
			return
		}
		ended, err := relationship.Revoke(pcValue(t, domain.NewRelationshipBasisReference, "SYN-REVOKE-"+id), relationshipStartsAt.Add(time.Hour))
		if err != nil {
			t.Fatalf("revoke %s: %v", id, err)
		}
		mustSavePartyIdentity(t, transactor, func(txCtx context.Context) (ports.PartyRegistrySaveOutcome, error) {
			return registrations.SaveRelationship(txCtx, categoryRelationshipRegistration(t, id, 2, ended))
		})
	}
	relate("SYN-ROW-REL-1", "SYN-ROW-A", "SYN-ROW-OUR-1", domain.SupplierRole, true, false)
	relate("SYN-ROW-REL-2", "SYN-ROW-A", "SYN-ROW-OUR-1", domain.CarrierAgentRole, false, false)
	relate("SYN-ROW-REL-3", "SYN-ROW-A", "SYN-ROW-OUR-2", domain.SupplierRole, true, false)
	relate("SYN-ROW-REL-4", "SYN-ROW-A", "SYN-ROW-OUR-3", domain.ResellerRole, true, true)
	relate("SYN-ROW-REL-5", "SYN-ROW-D", "SYN-ROW-OUR-1", domain.CustomerRole, false, false)

	// 历史外部关系仍可查，但不占普通合作角色、待办或合作公司的统计。
	relate("SYN-ROW-OLD", "SYN-ROW-B", "SYN-ROW-C", domain.SupplierRole, true, false)
	legacy, err := catalogue.ListPartyRelationships(ctx, tenant, 50, rawPageQuery(t, ports.PartyRelationshipPages, "category=LEGACY"))
	if err != nil || len(legacy.Rows) != 1 || legacy.Rows[0].RelationshipID != "SYN-ROW-OLD" || legacy.Rows[0].Category != "LEGACY" {
		t.Fatalf("历史外部关系 %v %v", legacy, err)
	}

	internal := categoryRelationship(t, "SYN-ROW-INTER", "SYN-ROW-OUR-1", "SYN-ROW-OUR-2", domain.SupplierRole, true)
	// 另建内部合作并校验它可单独筛选，再结束以保留原名录中的在用关系计数。
	savedInternal := categoryRelationshipRegistration(t, "SYN-ROW-INTER", 1, internal)
	mustSavePartyIdentity(t, transactor, func(tx context.Context) (ports.PartyRegistrySaveOutcome, error) {
		return registrations.SaveRelationship(tx, savedInternal)
	})
	onlyInternal, err := catalogue.ListPartyRelationships(ctx, tenant, 50, rawPageQuery(t, ports.PartyRelationshipPages, "category=INTERNAL"))
	if err != nil || len(onlyInternal.Rows) != 1 || onlyInternal.Rows[0].Category != "INTERNAL" {
		t.Fatalf("内部合作 %v %v", onlyInternal, err)
	}
	endedInternal, err := internal.Revoke(pcValue(t, domain.NewRelationshipBasisReference, "SYN-END"), relationshipStartsAt.Add(time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	mustSavePartyIdentity(t, transactor, func(tx context.Context) (ports.PartyRegistrySaveOutcome, error) {
		return registrations.SaveRelationship(tx, categoryRelationshipRegistration(t, "SYN-ROW-INTER", 2, endedInternal))
	})

	return func(raw string) cataloguepage.Result[ports.BusinessPartyRow] {
		t.Helper()
		page, err := catalogue.ListBusinessParties(ctx, tenant, 50, rawPageQuery(t, ports.BusinessPartyPages, raw))
		if err != nil {
			t.Fatalf("list %q: %v", raw, err)
		}
		return page
	}
}

// Covers: 行上的联系人取此刻生效的那一版资料——有人被标为主要联系人就是那一位，否则是登记次序的头一位；未到生效时点的
// 修订不算，已生效的空修订把它撤下，没登过资料的没有。位数是那一版登的全部。
func TestBusinessPartyRowsCarryTheLeadContactOfTheEffectiveProfile(t *testing.T) {
	list := seedPartyRosterRows(t)
	type contact struct {
		lead  ports.PartyLeadContact
		has   bool
		count int
	}
	got := map[string]contact{}
	for _, row := range list("sort=partyId").Rows {
		got[row.PartyID] = contact{lead: row.LeadContact, has: row.HasLeadContact, count: row.ContactCount}
	}
	want := map[string]contact{
		"SYN-ROW-A":     {lead: ports.PartyLeadContact{Name: "SYN 周二", Email: "zhou@example.invalid", Phone: "+00-000-0002"}, has: true, count: 2},
		"SYN-ROW-B":     {lead: ports.PartyLeadContact{Name: "SYN 吴三", Phone: "+00-000-0003"}, has: true, count: 1},
		"SYN-ROW-C":     {},
		"SYN-ROW-D":     {},
		"SYN-ROW-OUR-1": {},
		"SYN-ROW-OUR-2": {},
		"SYN-ROW-OUR-3": {},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("联系人 = %+v, want %+v", got, want)
	}
}

// Covers: 行上「对谁」——它担任角色所面对的各方按参与方去重（同一方两段关系算一家）、按名称排，候选与已生效都算，
// 已撤销的不算；只作相对方的单位自己这一格是空的，名称数组不为 nil。
func TestBusinessPartyRowsNameThePartiesTheyHoldRolesToward(t *testing.T) {
	list := seedPartyRosterRows(t)
	got := map[string]ports.PartyRelationshipCounterparties{}
	for _, row := range list("sort=partyId").Rows {
		got[row.PartyID] = row.HeldToward
	}
	want := map[string]ports.PartyRelationshipCounterparties{
		"SYN-ROW-A":     {Parties: 2, Names: []string{"SYN 我方乙", "SYN 我方甲"}},
		"SYN-ROW-B":     {Names: []string{}},
		"SYN-ROW-C":     {Names: []string{}},
		"SYN-ROW-D":     {Parties: 1, Names: []string{"SYN 我方乙"}},
		"SYN-ROW-OUR-1": {Names: []string{}},
		"SYN-ROW-OUR-2": {Names: []string{}},
		"SYN-ROW-OUR-3": {Names: []string{}},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("对谁 = %+v, want %+v", got, want)
	}
}

// Covers: q 也检索生效资料上各位联系人的姓名、电话与邮箱——不只行上摆的那一位；未生效的那一版上的人检索不到。
func TestBusinessPartyCatalogueSearchesContactsOfTheEffectiveProfile(t *testing.T) {
	list := seedPartyRosterRows(t)
	ids := func(raw string) []string {
		found := []string{}
		for _, row := range list(raw).Rows {
			found = append(found, row.PartyID)
		}
		return found
	}
	for raw, want := range map[string][]string{
		"sort=partyId&q=林一":           {"SYN-ROW-A"},
		"sort=partyId&q=000-0002":     {"SYN-ROW-A"},
		"sort=partyId&q=zhou@example": {"SYN-ROW-A"},
		"sort=partyId&q=000-0003":     {"SYN-ROW-B"},
		"sort=partyId&q=郑四":           {},
		"sort=partyId&q=王五":           {},
	} {
		if got := ids(raw); !reflect.DeepEqual(got, want) {
			t.Errorf("%s = %v, want %v", raw, got, want)
		}
	}
}

// Covers: 已确认与待确认并存时按任一阶段均能筛到；角色方向与段数按整册统计，外部单位的多语言名称参与检索。
func TestBusinessPartyDirectoryMixedRelationships(t *testing.T) {
	list := seedPartyRosterRows(t)
	for _, raw := range []string{"q=alias&relationship=CANDIDATE", "q=海運&relationship=EFFECTIVE", "q=shipping&maintenance=MISSING", "q=alias&hasContact=true"} {
		p := list(raw)
		if p.Total != 1 || len(p.Rows) != 1 {
			t.Fatalf("%s: %d", raw, p.Total)
		}
		d := p.Rows[0].Directory
		if d.Cooperating != 2 || d.Candidates != 1 || d.Relationship != "EFFECTIVE" || len(d.PendingRoles) != 1 || len(d.Roles) != 2 ||
			!d.Roles[0].Holder || d.EnglishName != "SYN Shipping" || d.CommonName != "SYN Alias" || d.Logo == nil {
			t.Errorf("%q: %+v", raw, d)
		}
	}
	d := list("exactPartyId=SYN-ROW-OUR-1").Rows[0].Directory
	if len(d.Roles) != 3 || d.Roles[0].Holder || d.Candidates != 2 {
		t.Errorf("counterparty: %+v", d)
	}
	if list("relationship=NONE&exactPartyId=SYN-ROW-A").Total != 0 {
		t.Error("有合作关系的单位被算作未建立")
	}
}
