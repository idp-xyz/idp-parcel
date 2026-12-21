package postgres_test

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	adapter "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/partycommercial/application"
	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// 票 legal-entity-profile/03 的真库用例：法人资料经应用层用例落进 0036，再经解析用例按时点读回。法人 le-1 由
// newLegalEntityIdentityFixture 的身份登记用例登成带身份层（XA）的责任法人，生效自 2026-02-01。国家 / 地区取
// ISO 3166 用户自定义码，号、地址与抬头全为合成值。

type legalEntityProfileFixture struct {
	legalEntityIdentityFixture
	profiles  *adapter.LegalEntityProfiles
	registrar *application.RegisterLegalEntityProfileHandler
	resolver  *application.ResolveLegalEntityProfileHandler
}

func newLegalEntityProfileFixture(t *testing.T) legalEntityProfileFixture {
	t.Helper()
	identity := newLegalEntityIdentityFixture(t)
	if got := identity.register(t, identityCommand(t, 1, "CN", "SYN-XA-LIFETIME", "SYN-XA-000001")); got.Outcome() != application.PartyIdentityRegistered {
		t.Fatalf("登记法人 le-1：%s（%v）", got.Outcome(), got.Cause())
	}
	profiles, err := adapter.NewLegalEntityProfiles(identity.db)
	if err != nil {
		t.Fatalf("构造法人资料登记册：%v", err)
	}
	return legalEntityProfileFixture{
		legalEntityIdentityFixture: identity,
		profiles:                   profiles,
		registrar:                  application.NewRegisterLegalEntityProfileHandler(profiles, identity.identities, identity.types),
		resolver:                   application.NewResolveLegalEntityProfileHandler(profiles, identity.identities),
	}
}

func (fixture legalEntityProfileFixture) registerProfile(
	t *testing.T,
	command application.RegisterLegalEntityProfileCommand,
) application.LegalEntityProfileResult {
	t.Helper()
	var result application.LegalEntityProfileResult
	mustWithinPublicationTransaction(t, fixture.transactor, t.Context(), func(txCtx context.Context) error {
		var err error
		result, err = fixture.registrar.Register(txCtx, command)
		return err
	})
	return result
}

func (fixture legalEntityProfileFixture) resolveAt(t *testing.T, at time.Time) domain.LegalEntityProfileResolution {
	t.Helper()
	resolution, err := fixture.resolver.Resolve(t.Context(), pcTenant(t, "tenant-1"), pcValue(t, domain.NewLegalEntityReference, "le-1"), at)
	if err != nil {
		t.Fatalf("解析 %s：%v", at.Format(time.DateOnly), err)
	}
	return resolution
}

// profileAt 造 le-1 的一笔资料修订：地址在 country、一行 line；title 为空即不带开票资料；带一个合成税号。
func profileAt(t *testing.T, revision int, effectiveFrom time.Time, country, line, title string) application.RegisterLegalEntityProfileCommand {
	t.Helper()
	address, err := domain.NewRegisteredAddress(pcValue(t, domain.NewRegistrationCountryCode, country), []string{line})
	if err != nil {
		t.Fatalf("new address: %v", err)
	}
	tax, err := domain.NewTaxRegistrationNumber(
		pcValue(t, domain.NewRegistrationNumberTypeCode, "SYN-XA-TAX"),
		pcValue(t, domain.NewRegistrationNumber, "SYN-XA-TAX-0001"),
	)
	if err != nil {
		t.Fatalf("new tax number: %v", err)
	}
	contact, err := domain.NewLegalEntityContact("SYN 联系人", "syn@example.invalid", "")
	if err != nil {
		t.Fatalf("new contact: %v", err)
	}
	command := application.RegisterLegalEntityProfileCommand{
		Tenant:        pcTenant(t, "tenant-1"),
		Entity:        pcValue(t, domain.NewLegalEntityReference, "le-1"),
		Revision:      revision,
		Basis:         pcValue(t, domain.NewLegalEntityProfileBasisReference, "SYN-PROFILE-BASIS"),
		EffectiveFrom: effectiveFrom,
		Address:       address,
		TaxNumbers:    []domain.TaxRegistrationNumber{tax},
		Contacts:      []domain.LegalEntityContact{contact},
	}
	if title != "" {
		details, err := domain.NewInvoicingDetails(pcValue(t, domain.NewInvoiceTitle, title))
		if err != nil {
			t.Fatalf("new invoicing details: %v", err)
		}
		command.Invoicing = &details
	}
	return command
}

func day(month time.Month, date int) time.Time {
	return time.Date(2026, month, date, 0, 0, 0, 0, time.UTC)
}

func expectResolvedRevision(t *testing.T, resolution domain.LegalEntityProfileResolution, want int, line string) {
	t.Helper()
	revision, ok := resolution.Resolved()
	if !ok {
		t.Fatalf("outcome %s（%s），want revision %d resolved", resolution.Outcome(), resolution.IncompleteCause(), want)
	}
	if revision.Revision() != want || revision.Content().Address().Lines()[0] != line {
		t.Fatalf("resolved revision %d %v, want revision %d at %q", revision.Revision(), revision.Content().Address().Lines(), want, line)
	}
}

func expectProfileRefused(t *testing.T, result application.LegalEntityProfileResult, mentions string) {
	t.Helper()
	if result.Outcome() != application.LegalEntityProfileNotAccepted || result.Cause() == nil ||
		!strings.Contains(result.Cause().Error(), mentions) {
		t.Fatalf("outcome %s（%v），want NOT_ACCEPTED mentioning %q", result.Outcome(), result.Cause(), mentions)
	}
}

// Covers: 票 legal-entity-profile/03 完成判据「真库用例：前后两修订按生效时点切换；未来生效的修订在生效前不参与解析；
// 追溯生效的修订登记后，按时点重读答新值——而固定过的引用仍指向旧修订；法人停用后不再参与新的解析；地址国家不符、
// 法人已停用各拒一条；『资料不全』两种成因各一条」。
func TestLegalEntityProfileResolvesByEffectiveTimeAgainstTheRealRegister(t *testing.T) {
	fixture := newLegalEntityProfileFixture(t)
	register := func(command application.RegisterLegalEntityProfileCommand) {
		t.Helper()
		if got := fixture.registerProfile(t, command); got.Outcome() != application.LegalEntityProfileRegistered {
			t.Fatalf("登记资料修订 %d：%s（%v）", command.Revision, got.Outcome(), got.Cause())
		}
	}

	register(profileAt(t, 1, day(time.March, 1), "CN", "SYN 旧址", "SYN 抬头"))
	resolution := fixture.resolveAt(t, day(time.February, 15))
	if resolution.Outcome() != domain.LegalEntityProfileIncomplete || resolution.IncompleteCause() != domain.LegalEntityProfileNoEffectiveRevision {
		t.Fatalf("法人已生效、资料修订未到生效时点：%s / %s，want PROFILE_INCOMPLETE / NO_EFFECTIVE_REVISION",
			resolution.Outcome(), resolution.IncompleteCause())
	}

	register(profileAt(t, 2, day(time.June, 1), "CN", "SYN 新址", "SYN 抬头"))
	expectResolvedRevision(t, fixture.resolveAt(t, day(time.April, 1)), 1, "SYN 旧址")
	fixed, _ := fixture.resolveAt(t, day(time.July, 1)).Resolved()
	if fixed.Revision() != 2 {
		t.Fatalf("七月应切到第二笔，得到修订 %d", fixed.Revision())
	}
	fixedReference := fixed.Reference()

	// 追溯生效：第三笔五月起生效，取代其后的全部前序修订——七月重读答它；而七月初开出、固定了第二笔引用的单据
	// 照旧指向第二笔，第二笔的内容一个字节没变。
	register(profileAt(t, 3, day(time.May, 1), "CN", "SYN 更正址", "SYN 抬头"))
	expectResolvedRevision(t, fixture.resolveAt(t, day(time.July, 1)), 3, "SYN 更正址")
	expectResolvedRevision(t, fixture.resolveAt(t, day(time.April, 1)), 1, "SYN 旧址")
	history, err := fixture.profiles.ListLegalEntityProfileRevisions(t.Context(), fixedReference.Tenant(), fixedReference.LegalEntity())
	if err != nil {
		t.Fatalf("读修订历史：%v", err)
	}
	if len(history) != 3 || history[fixedReference.Revision()-1].Revision != 2 || history[1].AddressLines[0] != "SYN 新址" {
		t.Fatalf("固定过的引用（修订 %d）应仍指向原内容，历史为 %+v", fixedReference.Revision(), history)
	}

	register(profileAt(t, 4, day(time.September, 1), "CN", "SYN 更正址", ""))
	resolution = fixture.resolveAt(t, day(time.October, 1))
	if resolution.Outcome() != domain.LegalEntityProfileIncomplete || resolution.IncompleteCause() != domain.LegalEntityProfileNoInvoicingDetails {
		t.Fatalf("有效修订缺开票资料：%s / %s，want PROFILE_INCOMPLETE / NO_INVOICING_DETAILS", resolution.Outcome(), resolution.IncompleteCause())
	}
	if _, ok := resolution.Resolved(); ok {
		t.Fatal("缺开票资料不得退回前一笔修订，也不得以默认值补齐")
	}

	expectProfileRefused(t, fixture.registerProfile(t, profileAt(t, 5, day(time.November, 1), "SG", "SYN 他国址", "SYN 抬头")), "不一致")

	var deactivation application.PartyRegistryResult
	mustWithinPublicationTransaction(t, fixture.transactor, t.Context(), func(txCtx context.Context) error {
		var err error
		deactivation, err = fixture.handler.Deactivate(txCtx, application.DeactivatePartyIdentityCommand{
			Tenant:   pcTenant(t, "tenant-1"),
			Kind:     application.LegalEntityIdentity,
			ID:       "le-1",
			Revision: 2,
			Basis:    pcValue(t, domain.NewIdentityBasisReference, "SYN-DEACTIVATION"),
			At:       day(time.December, 1),
		})
		return err
	})
	if deactivation.Outcome() != application.PartyIdentityDeactivated {
		t.Fatalf("停用法人：%s（%v）", deactivation.Outcome(), deactivation.Cause())
	}
	if got := fixture.resolveAt(t, day(time.December, 15)).Outcome(); got != domain.LegalEntityProfileEntityDeactivated {
		t.Fatalf("法人停用之后：%s，want LEGAL_ENTITY_DEACTIVATED", got)
	}
	expectProfileRefused(t, fixture.registerProfile(t, profileAt(t, 5, day(time.November, 1), "CN", "SYN 更正址", "SYN 抬头")), "已停用")

	var rows int
	if err := fixture.pool.QueryRow(t.Context(),
		`SELECT count(*) FROM party_commercial.legal_entity_profile_revision WHERE tenant_id = 'tenant-1' AND legal_entity_id = 'le-1'`,
	).Scan(&rows); err != nil {
		t.Fatalf("数行：%v", err)
	}
	if rows != 4 {
		t.Fatalf("两条被拒的修订一个字节都不该写，册上应只有四笔，得到 %d", rows)
	}
}

func TestLegalEntityProfileRegisterReplaysAndReadsBack(t *testing.T) {
	fixture := newLegalEntityProfileFixture(t)
	first := profileAt(t, 1, day(time.March, 1), "CN", "SYN 旧址", "SYN 抬头")
	if got := fixture.registerProfile(t, first); got.Outcome() != application.LegalEntityProfileRegistered {
		t.Fatalf("登记：%s（%v）", got.Outcome(), got.Cause())
	}
	if got := fixture.registerProfile(t, first); got.Outcome() != application.LegalEntityProfileAlreadyRegistered {
		t.Fatalf("重放：%s", got.Outcome())
	}
	if got := fixture.registerProfile(t, profileAt(t, 1, day(time.March, 1), "CN", "SYN 旧址", "SYN 另一抬头")); got.Outcome() != application.LegalEntityProfileContentConflict {
		t.Fatalf("同修订异内容：%s", got.Outcome())
	}

	latest, found, err := fixture.profiles.LoadLatestLegalEntityProfile(t.Context(), pcTenant(t, "tenant-1"), pcValue(t, domain.NewLegalEntityReference, "le-1"))
	if err != nil || !found {
		t.Fatalf("取最新修订：found=%v err=%v", found, err)
	}
	content := latest.Content()
	details, hasInvoicing := content.Invoicing()
	contacts := content.Contacts()
	if !hasInvoicing || details.Title().String() != "SYN 抬头" || len(content.TaxNumbers()) != 1 ||
		len(contacts) != 1 || contacts[0].Email() != "syn@example.invalid" || contacts[0].Phone() != "" ||
		!latest.EffectiveFrom().Equal(day(time.March, 1)) {
		t.Fatalf("快照读回走样：%+v", latest)
	}

	rows, err := fixture.profiles.ListLegalEntityProfileRevisions(t.Context(), pcTenant(t, "tenant-1"), pcValue(t, domain.NewLegalEntityReference, "le-1"))
	if err != nil || len(rows) != 1 {
		t.Fatalf("修订历史：%d 行，err=%v", len(rows), err)
	}
	if row := rows[0]; !row.HasInvoicing || row.InvoiceTitle != "SYN 抬头" || row.AddressCountry != "CN" ||
		len(row.TaxNumbers) != 1 || row.TaxNumbers[0].Number != "SYN-XA-TAX-0001" || row.RegisteredAt.IsZero() {
		t.Fatalf("历史行转写走样：%+v", row)
	}
	other, err := fixture.profiles.ListLegalEntityProfileRevisions(t.Context(), pcTenant(t, "tenant-2"), pcValue(t, domain.NewLegalEntityReference, "le-1"))
	if err != nil || len(other) != 0 {
		t.Fatalf("跨租户应答零行无错：%d 行，err=%v", len(other), err)
	}

	withoutCollections := profileAt(t, 2, day(time.April, 1), "CN", "SYN 旧址", "")
	withoutCollections.TaxNumbers, withoutCollections.Contacts = nil, nil
	if got := fixture.registerProfile(t, withoutCollections); got.Outcome() != application.LegalEntityProfileRegistered {
		t.Fatalf("不带税号与联系人：%s（%v）", got.Outcome(), got.Cause())
	}
	var taxShape, contactShape string
	var invoiceTitleIsNull bool
	if err := fixture.pool.QueryRow(t.Context(),
		`SELECT jsonb_typeof(tax_registration_numbers), jsonb_typeof(contacts), invoice_title IS NULL
		   FROM party_commercial.legal_entity_profile_revision
		  WHERE tenant_id = 'tenant-1' AND legal_entity_id = 'le-1' AND revision = 2`,
	).Scan(&taxShape, &contactShape, &invoiceTitleIsNull); err != nil {
		t.Fatalf("读结构化列：%v", err)
	}
	if taxShape != "array" || contactShape != "array" || !invoiceTitleIsNull {
		t.Fatalf("空集合应落成空数组、缺开票资料应落成 NULL，得到 %s / %s / %v", taxShape, contactShape, invoiceTitleIsNull)
	}
}

// Covers: PBC-08 行为面负向证据——资料登记册的写口在无事务上下文必须被 RequireExecutor 拒绝。拒绝先于任何入参解读，
// 所以传零值就够。
func TestLegalEntityProfileWritesRefuseToRunOutsideATransaction(t *testing.T) {
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	profiles, err := adapter.NewLegalEntityProfiles(db)
	if err != nil {
		t.Fatalf("构造法人资料登记册：%v", err)
	}
	if _, err := profiles.SaveLegalEntityProfile(t.Context(), domain.LegalEntityProfileRevision{}); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务 SaveLegalEntityProfile 应返回 ErrTransactionRequired，实得：%v", err)
	}
}

// Covers: 目录检索只采用同租户当前生效资料的名称，排期版、历史版与开票抬头均不参与。
func TestCompanyDirectorySearchesCurrentProfileNames(t *testing.T) {
	fixture := newLegalEntityProfileFixture(t)
	today := time.Now().UTC()
	register := func(revision int, at time.Time, common, english string) {
		t.Helper()
		cmd := profileAt(t, revision, at, "CN", "SYN 地址", "SYN Invoice Only")
		cmd.Supplement.CompanyFacts = &domain.LegalEntityCompanyFacts{CommonName: common, EnglishName: english}
		if got := fixture.registerProfile(t, cmd); got.Outcome() != application.LegalEntityProfileRegistered {
			t.Fatalf("登记资料修订 %d：%s（%v）", revision, got.Outcome(), got.Cause())
		}
	}
	register(1, today.Add(-2*time.Hour), "SYN 旧名", "")
	register(2, today.Add(-time.Hour), "SYN 速运", "SYN Freight")
	register(3, today.Add(24*time.Hour), "SYN 未来", "")
	for _, tc := range []struct {
		tenant, q string
		want      int
	}{
		{"tenant-1", "速运", 1}, {"tenant-1", "freight", 1}, {"tenant-1", "旧名", 0}, {"tenant-1", "未来", 0}, {"tenant-1", "Invoice", 0}, {"tenant-2", "速运", 0},
	} {
		query, err := ports.GroupLegalEntityPages.DecodeRaw("q=" + tc.q)
		if err != nil {
			t.Fatal(err)
		}
		rows, err := rowsOf(fixture.catalogue.ListGroupLegalEntities(t.Context(), pcTenant(t, tc.tenant), 10, query))
		if err != nil || len(rows) != tc.want {
			t.Errorf("%s %q 返回 %d，期望 %d：%v", tc.tenant, tc.q, len(rows), tc.want, err)
		}
	}
}

// Covers: 身份册与主体册异号；只读关联不回填，按当前资料检索全部联系人，主要联系人按用途选择。
func TestBusinessPartyDirectoryCompanyProjection(t *testing.T) {
	f := newLegalEntityProfileFixture(t)
	now := time.Now().UTC()
	for i, name := range []string{"SYN Former", "SYN Current", "SYN Scheduled"} {
		cmd := profileAt(t, i+1, now.Add(time.Duration(2*i-3)*time.Hour), "CN", "SYN Street", "")
		cmd.Supplement.CompanyFacts = &domain.LegalEntityCompanyFacts{CommonName: name, EnglishName: name + " International"}
		cmd.Contacts = nil
		for _, purpose := range []domain.ContactPurpose{domain.ContactFinance, domain.ContactBusiness, domain.ContactGeneral} {
			uses := []domain.ContactPurpose{purpose}
			c, err := domain.NewLegalEntityContactWithDetails(name+" "+string(purpose), string(purpose)+"@example.invalid", "+00-000-0088",
				domain.LegalEntityContactDetails{Purposes: uses, PrimaryFor: uses})
			if err != nil {
				t.Fatal(err)
			}
			cmd.Contacts = append(cmd.Contacts, c)
		}
		if got := f.registerProfile(t, cmd); got.Outcome() != application.LegalEntityProfileRegistered {
			t.Fatal(got.Cause())
		}
	}
	for _, tc := range []struct {
		tenant, raw string
		want        int64
	}{
		{"tenant-1", "q=le-1", 1}, {"tenant-1", "q=SYN-XA-000001", 1},
		{"tenant-1", "q=current+international&registrationCountry=CN&hasContact=true&relationship=NONE", 1},
		{"tenant-1", "q=Current+FINANCE", 1}, {"tenant-1", "q=0088", 1}, {"tenant-1", "q=BUSINESS%40example", 1},
		{"tenant-1", "q=Former", 0}, {"tenant-1", "q=Scheduled", 0}, {"tenant-1", "hasContact=false", 0},
		{"tenant-2", "q=current", 0}, {"tenant-1", "exactPartyId=party-le", 1}, {"tenant-1", "exactPartyId=le-1", 0},
		{"tenant-1", "registeredUntil=2000-01-01T00:00:00Z", 0}, {"tenant-1", "effectiveSince=2000-01-01T00:00:00Z", 1},
	} {
		q := rawPageQuery(t, ports.BusinessPartyPages, tc.raw)
		page, err := f.catalogue.ListBusinessParties(t.Context(), pcTenant(t, tc.tenant), 10, q)
		if err != nil || page.Total != tc.want || int64(len(page.Rows)) != tc.want {
			t.Errorf("%s %q: total=%d rows=%d: %v", tc.tenant, tc.raw, page.Total, len(page.Rows), err)
			continue
		}
		if tc.want == 0 {
			continue
		}
		r := page.Rows[0]
		d := r.Directory
		if r.PartyID != "party-le" || d.CompanyID != "le-1" || d.CommonName != "SYN Current" || d.EnglishName != "SYN Current International" ||
			r.LeadContact.Name != "SYN Current GENERAL" || r.ContactCount != 3 || len(d.Numbers) != 1 || d.Numbers[0] != "SYN-XA-000001" || len(d.Issues) != 0 {
			t.Fatalf("unexpected projection: %+v %+v", d, r.LeadContact)
		}
	}
}

// Covers: 到期日当天仍有效，次日才过期。列表、总数与筛选均按查询者的日历日。
func TestBusinessPartyDirectoryValidityWindow(t *testing.T) {
	f := newLegalEntityProfileFixture(t)
	cmd := profileAt(t, 1, time.Now().UTC().Add(-time.Hour), "CN", "SYN Street", "")
	tax, err := cmd.TaxNumbers[0].WithValidUntil("2028-01-01")
	if err != nil {
		t.Fatal(err)
	}
	cmd.TaxNumbers[0] = tax
	if got := f.registerProfile(t, cmd); got.Outcome() != application.LegalEntityProfileRegistered {
		t.Fatal(got.Cause())
	}
	for _, tc := range []struct {
		raw  string
		want int64
	}{
		{"validityWindow=2028-01-01..2028-03-01&maintenance=SOON", 1},
		{"validityWindow=2028-01-01..2028-03-01&maintenance=EXPIRED", 0},
		{"validityWindow=2028-01-02..2028-03-02&maintenance=EXPIRED", 1},
		{"validityWindow=2027-01-01..2027-03-02&maintenance=SOON", 0},
	} {
		page, err := f.catalogue.ListBusinessParties(t.Context(), pcTenant(t, "tenant-1"), 10, rawPageQuery(t, ports.BusinessPartyPages, tc.raw))
		if err != nil || page.Total != tc.want || int64(len(page.Rows)) != tc.want {
			t.Fatalf("%s = %d: %v", tc.raw, page.Total, err)
		}
	}
}
