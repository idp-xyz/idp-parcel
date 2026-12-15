package postgres_test

import (
	"context"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	adapter "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// 本文件对真实 PostgreSQL 证往来单位各册的登记人（domain 包的 registrantMark）：标了操作者的一笔，读口的行上答得出是谁；
// 没标的答空串；同一份内容由另一位操作者重放仍是重放，册上留头一次落册的那一位。

const (
	synRegistrantOne = "https://issuer.example.invalid#SYN-OPERATOR-01"
	synRegistrantTwo = "https://issuer.example.invalid#SYN-OPERATOR-02"
)

// Covers: 参与方册的修订链上，每一笔各记各的登记人；没有操作者的一笔留空；换一位操作者重放不改册上那一位。
func TestBusinessPartyRevisionsCarryWhoRegisteredEach(t *testing.T) {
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
	transactor := db.Transactor()
	ctx := t.Context()
	tenant := pcTenant(t, identityPageTenant)
	one := pcValue(t, domain.NewOperatorSubjectReference, synRegistrantOne)
	two := pcValue(t, domain.NewOperatorSubjectReference, synRegistrantTwo)

	first := synPartyFixture(t, "SYN-REGISTRANT-A", "SYN 登记人单位 A", identityEffectiveFrom)
	mustSavePartyIdentity(t, transactor, func(txCtx context.Context) (ports.PartyRegistrySaveOutcome, error) {
		return registrations.SaveBusinessParty(txCtx, first.RegisteredBy(one))
	})
	// 同一份内容换一位操作者再交：内容摘要不含登记人，所以是重放，不是冲突。
	mustWithinPublicationTransaction(t, transactor, ctx, func(txCtx context.Context) error {
		outcome, err := registrations.SaveBusinessParty(txCtx, first.RegisteredBy(two))
		if err == nil && outcome != ports.PartyRegistryAlreadyRegistered {
			t.Fatalf("replay by another operator = %v, want already registered", outcome)
		}
		return err
	})
	// 第二笔不标登记人——受控命令登记的批就是这样到的。
	second, err := first.Deactivate(pcValue(t, domain.NewIdentityBasisReference, "SYN-BASIS-STOP"), identityEffectiveFrom.Add(time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	mustSavePartyIdentity(t, transactor, func(txCtx context.Context) (ports.PartyRegistrySaveOutcome, error) {
		return registrations.SaveBusinessParty(txCtx, second)
	})

	revisions, err := catalogue.ListBusinessPartyRevisions(ctx, tenant, pcValue(t, domain.NewPartyID, "SYN-REGISTRANT-A"))
	if err != nil {
		t.Fatal(err)
	}
	if len(revisions) != 2 {
		t.Fatalf("revisions = %d, want 2", len(revisions))
	}
	if revisions[0].RegisteredBy != synRegistrantOne {
		t.Fatalf("revision 1 registered by %q, want the operator who first landed it", revisions[0].RegisteredBy)
	}
	if revisions[1].RegisteredBy != "" {
		t.Fatalf("revision 2 registered by %q, want blank for a revision without an operator", revisions[1].RegisteredBy)
	}
}

// Covers: 资料册与关系册的读口同样带登记人——资料的每一版、关系最新的那一笔。
func TestProfileRevisionsAndRelationshipsCarryWhoRegisteredThem(t *testing.T) {
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	registrations, err := adapter.NewPartyIdentityRegistrations(db)
	if err != nil {
		t.Fatal(err)
	}
	profiles, err := adapter.NewBusinessPartyProfiles(db)
	if err != nil {
		t.Fatal(err)
	}
	catalogue, err := adapter.NewOperationsCatalogue(db)
	if err != nil {
		t.Fatal(err)
	}
	transactor := db.Transactor()
	ctx := t.Context()
	tenant := pcTenant(t, identityPageTenant)
	one := pcValue(t, domain.NewOperatorSubjectReference, synRegistrantOne)
	two := pcValue(t, domain.NewOperatorSubjectReference, synRegistrantTwo)

	for id, name := range map[string]string{"SYN-REGISTRANT-B": "SYN 登记人单位 B", "SYN-REGISTRANT-OUR": "SYN 登记人我方"} {
		registration := synPartyFixture(t, id, name, identityEffectiveFrom)
		mustSavePartyIdentity(t, transactor, func(txCtx context.Context) (ports.PartyRegistrySaveOutcome, error) {
			return registrations.SaveBusinessParty(txCtx, registration)
		})
	}

	party := pcValue(t, domain.NewPartyID, "SYN-REGISTRANT-B")
	saveProfile := func(revision int, registrant domain.OperatorSubjectReference) {
		content, err := domain.NewBusinessPartyProfileContent(domain.BusinessPartyProfileParts{})
		if err != nil {
			t.Fatal(err)
		}
		built, err := domain.NewBusinessPartyProfileRevision(tenant, party, revision,
			pcValue(t, domain.NewBusinessPartyProfileBasisReference, "SYN-PROFILE-BASIS"),
			identityEffectiveFrom.Add(time.Duration(revision)*time.Hour), content)
		if err != nil {
			t.Fatal(err)
		}
		mustWithinPublicationTransaction(t, transactor, ctx, func(txCtx context.Context) error {
			outcome, err := profiles.SaveBusinessPartyProfile(txCtx, built.RegisteredBy(registrant))
			if err == nil && outcome != ports.BusinessPartyProfileSaved {
				t.Fatalf("save profile #%d = %v", revision, outcome)
			}
			return err
		})
	}
	saveProfile(1, domain.OperatorSubjectReference{})
	saveProfile(2, two)
	history, err := profiles.ListBusinessPartyProfileRevisions(ctx, tenant, party)
	if err != nil {
		t.Fatal(err)
	}
	if len(history) != 2 || history[0].RegisteredBy != "" || history[1].RegisteredBy != synRegistrantTwo {
		t.Fatalf("profile registrants = %+v, want blank then %s", []string{history[0].RegisteredBy, history[len(history)-1].RegisteredBy}, synRegistrantTwo)
	}

	relationship := categoryRelationship(t, "SYN-REGISTRANT-REL", "SYN-REGISTRANT-B", "SYN-REGISTRANT-OUR", domain.CustomerRole, true)
	saved := categoryRelationshipRegistration(t, "SYN-REGISTRANT-REL", 1, relationship)
	mustSavePartyIdentity(t, transactor, func(txCtx context.Context) (ports.PartyRegistrySaveOutcome, error) {
		return registrations.SaveRelationship(txCtx, saved.RegisteredBy(one))
	})
	page, err := catalogue.ListPartyRelationships(ctx, tenant, 50, rawPageQuery(t, ports.PartyRelationshipPages, "q=SYN-REGISTRANT-REL"))
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Rows) != 1 || page.Rows[0].RegisteredBy != synRegistrantOne {
		t.Fatalf("relationship rows = %+v, want one row registered by %s", page.Rows, synRegistrantOne)
	}
}
