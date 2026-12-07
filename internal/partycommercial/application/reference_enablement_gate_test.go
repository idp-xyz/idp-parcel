package application_test

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/partycommercial/application"
	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
)

// 本文件证启用范围管住新登记（用户 2026-12-03 定）：门自己怎么判，以及身份、两种资料、注册号类型四只登记编排与结算政策的
// 发布、载体录入装上门之后各拦什么、不拦什么。册用 fakeReferenceEnablementRegistry，判据同真适配器；生产装配与受控登记口有没有把门装上，另由
// cmd/parcel-api 与 cmd/parcel-commercial 的真库用例证。

// enablementBook 是测试里的一本启用范围册加一只对着它的门。钟定在 enablementNow。
type enablementBook struct {
	registry *fakeReferenceEnablementRegistry
	handler  *application.RegisterReferenceEnablementHandler
	gate     *application.ReferenceEnablementGate
	next     map[string]int
}

func newEnablementBook() *enablementBook {
	registry := &fakeReferenceEnablementRegistry{}
	clock := fixedEnablementClock{enablementNow}
	return &enablementBook{
		registry: registry,
		handler:  application.NewRegisterReferenceEnablementHandler(registry, clock),
		gate:     application.NewReferenceEnablementGate(registry, clock),
		next:     map[string]int{},
	}
}

// set 给 tenant-1 往册上追加一笔：修订号接着这个码的上一笔。
func (book *enablementBook) set(t *testing.T, kind domain.ReferenceKind, code string, status domain.ReferenceEnablementStatus, from time.Time) {
	t.Helper()
	key := kind.String() + "/" + code
	book.next[key]++
	result := registerEnablement(t, book.handler, enablementCommand(t, "tenant-1", kind, code, book.next[key], status, from))
	if result.Outcome() != application.ReferenceEnablementRegistered {
		t.Fatalf("登记 %s %s = %s（%v）", key, status, result.Outcome(), result.Cause())
	}
}

func (book *enablementBook) enable(t *testing.T, kind domain.ReferenceKind, codes ...string) {
	t.Helper()
	for _, code := range codes {
		book.set(t, kind, code, domain.ReferenceEnablementEnabled, enablementNow.AddDate(0, -1, 0))
	}
}

func (book *enablementBook) refusal(t *testing.T, tenant string, kind domain.ReferenceKind, code string) string {
	t.Helper()
	refusal, err := book.gate.Refusal(t.Context(), identityValue(t, domain.NewTenantID, tenant), kind, code)
	if err != nil {
		t.Fatalf("问门 %s %s：%v", kind, code, err)
	}
	return refusal
}

// Covers: 启用范围的门按登记那一刻判——没登记过的与已停用的都不收，启用了但还没到生效时点的也不收，重新启用之后又收；
// 一个租户启用的不算另一个租户的，国家的启用不算币种的；读册失败是错误，不答成「没启用」。
func TestTheEnablementGateOnlyPassesWhatTheTenantHasEnabledRightNow(t *testing.T) {
	book := newEnablementBook()
	country, currency := domain.ReferenceKindCountry, domain.ReferenceKindCurrency

	if got := book.refusal(t, "tenant-1", country, "CN"); !strings.Contains(got, "国家 / 地区 CN 本公司还没有启用") || !strings.Contains(got, "基础数据") {
		t.Fatalf("没登记过 = %q，要说还没有启用并指到基础数据", got)
	}

	book.set(t, country, "CN", domain.ReferenceEnablementEnabled, enablementNow.AddDate(0, 0, 7))
	if got := book.refusal(t, "tenant-1", country, "CN"); !strings.Contains(got, "才生效") || strings.Contains(got, "改早") {
		t.Fatalf("启用还没到生效时点 = %q，要说什么时候生效，且不指「改早」那条走不通的路", got)
	}

	book.enable(t, country, "SG")
	book.enable(t, currency, "CNY")
	for kind, code := range map[domain.ReferenceKind]string{country: "SG", currency: "CNY"} {
		if got := book.refusal(t, "tenant-1", kind, code); got != "" {
			t.Fatalf("已启用的 %s %s 被拒：%q", kind, code, got)
		}
	}
	if got := book.refusal(t, "tenant-2", country, "SG"); !strings.Contains(got, "还没有启用") {
		t.Fatalf("另一个租户沾了光：%q", got)
	}
	if got := book.refusal(t, "tenant-1", currency, "SGD"); !strings.Contains(got, "币种 SGD 本公司还没有启用") {
		t.Fatalf("启用了国家 SG 不等于启用了币种 SGD：%q", got)
	}

	book.set(t, country, "SG", domain.ReferenceEnablementDisabled, enablementNow.AddDate(0, 0, -1))
	if got := book.refusal(t, "tenant-1", country, "SG"); !strings.Contains(got, "已停用") {
		t.Fatalf("停用之后 = %q，要说已停用", got)
	}
	book.set(t, country, "SG", domain.ReferenceEnablementEnabled, enablementNow)
	if got := book.refusal(t, "tenant-1", country, "SG"); got != "" {
		t.Fatalf("重新启用之后仍被拒：%q", got)
	}

	book.registry.loadErr = errors.New("registry unavailable")
	if refusal, err := book.gate.Refusal(t.Context(), identityValue(t, domain.NewTenantID, "tenant-1"), country, "SG"); err == nil || refusal != "" {
		t.Fatalf("读册失败 = (%q, %v)，要交回错误、不给拒绝理由", refusal, err)
	}
}

// Covers: 身份登记装上门之后——法人与往来单位的注册国家 / 地区没启用即未受理、一个字节不写，理由点名是哪一格；启用之后照常
// 登记。门只拦将要落册的：国家后来停用了，同一笔重放仍答已在册。
func TestIdentityRegistrationsNeedTheirRegistrationCountryEnabled(t *testing.T) {
	book := newEnablementBook()
	registry := newFakePartyRegistry()
	handler := application.NewRegisterPartyIdentityHandler(registry, newFakeNumberTypes(t)).WithEnabledReferences(book.gate)
	ctx := context.Background()
	registerParty(t, handler, "tenant-1", "party-le", "运营法人参与方")

	entity := withLegalEntityIdentity(t, legalEntityCommand(t, 1), "CN", "SYN-XA-LIFETIME", "SYN-XA-000001")
	result, err := handler.RegisterLegalEntity(ctx, entity)
	expectNotAccepted(t, result, err, "注册国家 / 地区：国家 / 地区 CN 本公司还没有启用")
	if _, found, _ := registry.LoadLatestLegalEntity(ctx, entity.Tenant, entity.Entity); found {
		t.Fatal("被拒的法人登记落了册")
	}

	country := identityValue(t, domain.NewRegistrationCountryCode, "CN")
	lifetime, err := domain.NewLifetimeRegistrationNumber(
		identityValue(t, domain.NewRegistrationNumberTypeCode, "SYN-XA-LIFETIME"), identityValue(t, domain.NewRegistrationNumber, "SYN-XA-000002"))
	if err != nil {
		t.Fatal(err)
	}
	party := application.RegisterBusinessPartyCommand{
		Party: testParty(t, "tenant-1", "party-b", "单位乙"), Revision: 1,
		Basis: identityValue(t, domain.NewIdentityBasisReference, "basis-party-b"), EffectiveFrom: partyEffectiveFrom,
		RegistrationCountry: &country, LifetimeNumbers: []domain.LifetimeRegistrationNumber{lifetime},
	}
	result, err = handler.RegisterBusinessParty(ctx, party)
	expectNotAccepted(t, result, err, "注册国家 / 地区：国家 / 地区 CN 本公司还没有启用")

	book.enable(t, domain.ReferenceKindCountry, "CN")
	if result, err := handler.RegisterLegalEntity(ctx, entity); err != nil || result.Outcome() != application.PartyIdentityRegistered {
		t.Fatalf("启用之后登记法人 = (%v, %v, 原因 %v)", result.Outcome(), err, result.Cause())
	}
	if result, err := handler.RegisterBusinessParty(ctx, party); err != nil || result.Outcome() != application.PartyIdentityRegistered {
		t.Fatalf("启用之后登记往来单位 = (%v, %v, 原因 %v)", result.Outcome(), err, result.Cause())
	}

	book.set(t, domain.ReferenceKindCountry, "CN", domain.ReferenceEnablementDisabled, enablementNow)
	if result, err := handler.RegisterLegalEntity(ctx, entity); err != nil || result.Outcome() != application.PartyIdentityAlreadyRegistered {
		t.Fatalf("国家停用后重放法人 = (%v, %v)，要 ALREADY_REGISTERED——门不拦重放", result.Outcome(), err)
	}
	next := entity
	next.Revision = 2
	result, err = handler.RegisterLegalEntity(ctx, next)
	expectNotAccepted(t, result, err, "已停用")
}

// Covers: 法人资料装上门之后——注册、办公、通信三种地址的国家与各收款账户的币种，哪一个没启用都未受理，理由点名是哪一格；
// 都启用了才登得上。
func TestLegalEntityProfilesNeedTheirCountriesAndCurrenciesEnabled(t *testing.T) {
	book := newEnablementBook()
	profiles := newFakeProfiles()
	handler := application.NewRegisterLegalEntityProfileHandler(
		profiles, &fakeLegalEntities{registration: profileLegalEntity(t, "CN"), found: true}, newFakeNumberTypes(t),
	).WithEnabledReferences(book.gate)

	office, err := domain.NewRegisteredAddress(identityValue(t, domain.NewRegistrationCountryCode, "SG"), []string{"SYN 二号路"})
	if err != nil {
		t.Fatal(err)
	}
	command := profileCommand(t, 1, "CN", "", "", "SYN 抬头")
	command.Supplement = domain.LegalEntityProfileSupplement{
		OfficeAddress: &office,
		BankAccounts: []domain.LegalEntityBankAccount{
			{HolderName: "SYN 户名", BankName: "SYN 银行", AccountNumber: "SYN-ACCT-0001", Currency: "USD"},
		},
	}

	steps := []struct {
		enable   func()
		mentions string
	}{
		{func() {}, "注册地址：国家 / 地区 CN 本公司还没有启用"},
		{func() { book.enable(t, domain.ReferenceKindCountry, "CN") }, "办公地址：国家 / 地区 SG 本公司还没有启用"},
		{func() { book.enable(t, domain.ReferenceKindCountry, "SG") }, "收款账户 SYN-ACCT-0001：币种 USD 本公司还没有启用"},
	}
	for _, step := range steps {
		step.enable()
		got := registerProfile(t, handler, command)
		if got.Outcome() != application.LegalEntityProfileNotAccepted || got.Cause() == nil || !strings.Contains(got.Cause().Error(), step.mentions) {
			t.Fatalf("outcome = %s（%v），要未受理并说 %q", got.Outcome(), got.Cause(), step.mentions)
		}
	}
	if len(profiles.revisions) != 0 {
		t.Fatalf("被拒的资料落了 %d 笔", len(profiles.revisions))
	}

	book.enable(t, domain.ReferenceKindCurrency, "USD")
	if got := registerProfile(t, handler, command); got.Outcome() != application.LegalEntityProfileRegistered {
		t.Fatalf("都启用之后 = %s（%v），要 REGISTERED", got.Outcome(), got.Cause())
	}
}

// Covers: 往来单位资料装上门之后——地址的国家与收款账户的币种没启用即未受理，启用之后登得上。
func TestBusinessPartyProfilesNeedTheirCountriesAndCurrenciesEnabled(t *testing.T) {
	book := newEnablementBook()
	fixture := newProfileFixture(t)
	fixture.handler.WithEnabledReferences(book.gate)
	ctx := context.Background()
	registerParty(t, fixture.identity, "tenant-1", "party-a", "单位甲")

	command := partyProfileCommand(t, "party-a", 1, domain.BusinessPartyProfileParts{
		RegisteredAddress: cnAddress(t),
		BankAccounts: []domain.LegalEntityBankAccount{
			{HolderName: "SYN 户名", BankName: "SYN 银行", AccountNumber: "SYN-ACCT-0002", Currency: "CNY"},
		},
	})
	result, err := fixture.handler.Register(ctx, command)
	expectProfileOutcome(t, result, err, application.BusinessPartyProfileNotAccepted, "国家 / 地区 CN 本公司还没有启用")

	book.enable(t, domain.ReferenceKindCountry, "CN")
	result, err = fixture.handler.Register(ctx, command)
	expectProfileOutcome(t, result, err, application.BusinessPartyProfileNotAccepted, "收款账户 SYN-ACCT-0002：币种 CNY 本公司还没有启用")

	book.enable(t, domain.ReferenceKindCurrency, "CNY")
	result, err = fixture.handler.Register(ctx, command)
	expectProfileOutcome(t, result, err, application.BusinessPartyProfileRegistered, "")
}

// Covers: 注册号类型装上门之后——给没启用的国家新登一类即未受理（理由只说一遍国家，不带格名前缀）；启用之后登得上。门只拦
// 首笔：国家后来停用了，册上这一类照常收更正、照常停得掉。
func TestANewRegistrationNumberTypeNeedsItsCountryEnabled(t *testing.T) {
	book := newEnablementBook()
	registry := newFakeRegistrationNumberTypeRegistry()
	handler := application.NewRegisterRegistrationNumberTypeHandler(registry).WithEnabledReferences(book.gate)
	identity := domain.RegistrationNumberIdentityLayer
	inChina := func(revision int, pattern string) application.RegisterRegistrationNumberTypeCommand {
		command := registerRegistrationTypeCommand(t, revision, identity, pattern)
		command.Country = value(t, domain.NewRegistrationCountryCode, "CN")
		return command
	}

	refused := mustRegisterRegistrationType(t, handler, inChina(1, `SYN-[0-9]{6}`))
	if refused.Outcome() != application.RegistrationNumberTypeNotAccepted || refused.Cause() == nil ||
		!strings.HasPrefix(refused.Cause().Error(), "国家 / 地区 CN 本公司还没有启用") {
		t.Fatalf("没启用的国家新登一类 = %s（%v），要未受理、理由以「国家 / 地区 CN」起头", refused.Outcome(), refused.Cause())
	}
	if registry.saves != 0 {
		t.Fatalf("被拒的类型碰了写口 %d 次", registry.saves)
	}

	book.enable(t, domain.ReferenceKindCountry, "CN")
	if result := mustRegisterRegistrationType(t, handler, inChina(1, `SYN-[0-9]{6}`)); result.Outcome() != application.RegistrationNumberTypeRegistered {
		t.Fatalf("启用之后 = %s（%v），要 REGISTERED", result.Outcome(), result.Cause())
	}

	book.set(t, domain.ReferenceKindCountry, "CN", domain.ReferenceEnablementDisabled, enablementNow)
	if result := mustRegisterRegistrationType(t, handler, inChina(2, `SYN-[0-9]{8}`)); result.Outcome() != application.RegistrationNumberTypeRegistered {
		t.Fatalf("国家停用后更正在册的类型 = %s（%v），要 REGISTERED", result.Outcome(), result.Cause())
	}
	deactivation := deactivateRegistrationTypeCommand(t, 3, "SYN-BASIS-RETIRE", registrationTypeEffectiveFrom.AddDate(0, 1, 0))
	deactivation.Country = value(t, domain.NewRegistrationCountryCode, "CN")
	if result := mustDeactivateRegistrationType(t, handler, deactivation); result.Outcome() != application.RegistrationNumberTypeDeactivated {
		t.Fatalf("国家停用后停用在册的类型 = %s（%v），要 DEACTIVATED", result.Outcome(), result.Cause())
	}
}

// Covers: 结算政策的发布装上门之后——币种没启用即未受理，成因是 *ReferenceNotEnabledError（一句中文，不带格名前缀），版本与正文
// 一行不写；启用之后发得出。门只拦新登记：币种后来停用了，册上已有的同一版重放仍答重复；换一个版本号再发才被拒。读册失败是错误。
func TestASettlementPolicyPublicationNeedsItsCurrencyEnabled(t *testing.T) {
	book := newEnablementBook()
	body := settlementPolicyDeclaration(t, domain.TermsMethod, "charge-terms", "USD")
	publish := func(registry *publicationRegistryDouble, label string) (application.PublishCommercialAuthorityResult, error) {
		handler := application.NewPublishCommercialAuthorityHandler(registry, fixedClock{at: pubNow}, &operatorRegistrationHandoffDouble{}).
			WithEnabledReferences(book.gate)
		return handler.Handle(context.Background(), application.PublishCommercialAuthorityCommand{
			Spec:         settlementPolicySpec(t, "settlement-1", label, body),
			Approval:     publishApproval(t, "settlement-1"),
			RoleStanding: domain.ApprovalRoleConfirmed,
			Declarations: application.CommercialDeclarations{SettlementPolicyBody: body},
		})
	}
	expectRefused := func(result application.PublishCommercialAuthorityResult, err error, mentions string) {
		t.Helper()
		var notEnabled *application.ReferenceNotEnabledError
		if err != nil || result.Outcome() != application.CommercialPublicationNotAccepted ||
			!errors.As(result.RefusalCause(), &notEnabled) || !strings.HasPrefix(notEnabled.Error(), mentions) {
			t.Fatalf("outcome = %q, cause = %v, err = %v；要未受理、成因以 %q 起头", result.Outcome(), result.RefusalCause(), err, mentions)
		}
	}

	registry := &publicationRegistryDouble{}
	result, err := publish(registry, "v1")
	expectRefused(result, err, "币种 USD 本公司还没有启用")
	if len(registry.savedVersions) != 0 || len(registry.savedSettlement) != 0 {
		t.Fatalf("未受理写了 %d 版本 / %d 正文", len(registry.savedVersions), len(registry.savedSettlement))
	}

	book.enable(t, domain.ReferenceKindCurrency, "USD")
	if result, err := publish(registry, "v1"); err != nil || result.Outcome() != application.CommercialVersionPublishedEffective {
		t.Fatalf("启用之后发布 = %q（%v），err = %v", result.Outcome(), result.RefusalCause(), err)
	}

	book.set(t, domain.ReferenceKindCurrency, "USD", domain.ReferenceEnablementDisabled, enablementNow)
	onRegister := &publicationRegistryDouble{loaded: domain.NewCommercialRegistry(), versionOutcome: ports.PublicationAlreadyRegistered}
	registeredEffective(t, onRegister.loaded, settlementPolicySpec(t, "settlement-1", "v1", body), publishApproval(t, "settlement-1"))
	if result, err := publish(onRegister, "v1"); err != nil || result.Outcome() != application.CommercialPublicationReplayed {
		t.Fatalf("币种停用后重放 = %q（%v），err = %v；要 REPLAYED——门不拦重放", result.Outcome(), result.RefusalCause(), err)
	}
	result, err = publish(onRegister, "v2")
	expectRefused(result, err, "币种 USD 本公司已停用")

	book.registry.loadErr = errors.New("registry unavailable")
	if result, err := publish(&publicationRegistryDouble{}, "v3"); err == nil {
		t.Fatalf("读册失败 = %q，要错误而不是一格答案", result.Outcome())
	}
}

// Covers: 结算政策的载体录入装上门之后——币种没启用即未受理、不碰载体册，成因与发布那一处同一句；启用之后录得进。别的册的载体
// 不带币种，不问门。
func TestASettlementPolicyDraftNeedsItsCurrencyEnabled(t *testing.T) {
	book := newEnablementBook()
	drafts := newDraftRegistryDouble()
	handler := application.NewSubmitPublicationDraftHandler(drafts, fixedClock{at: draftSubmittedAt}).WithEnabledReferences(book.gate)
	command := application.SubmitPublicationDraftCommand{
		Shell:     draftShell(t, domain.SettlementPolicyObject, "settlement-1", "v1"),
		Content:   settlementPolicyContent(t, settlementPolicyDeclaration(t, domain.PrepaidMethod, "charge-prepaid", "SGD")),
		Submitter: pcValue(t, domain.NewOperatorSubjectReference, "op-submitter"),
	}

	refused, err := handler.Handle(context.Background(), command)
	var notEnabled *application.ReferenceNotEnabledError
	if err != nil || refused.Outcome() != application.PublicationDraftNotAccepted ||
		!errors.As(refused.RefusalCause(), &notEnabled) || !strings.HasPrefix(notEnabled.Error(), "币种 SGD 本公司还没有启用") {
		t.Fatalf("outcome = %q, cause = %v, err = %v；要未受理并说币种 SGD 还没有启用", refused.Outcome(), refused.RefusalCause(), err)
	}
	if drafts.submits != 0 {
		t.Fatalf("被拒的录入碰了载体册 %d 次", drafts.submits)
	}

	credit := application.SubmitPublicationDraftCommand{
		Shell:     draftShell(t, domain.CreditPolicyObject, "credit-1", "v1"),
		Content:   creditContent(t, 100),
		Submitter: command.Submitter,
	}
	if result, err := handler.Handle(context.Background(), credit); err != nil || result.Outcome() != application.PublicationDraftSubmitted {
		t.Fatalf("不带币种的载体 = %q（%v），err = %v；要照常录入", result.Outcome(), result.RefusalCause(), err)
	}

	book.enable(t, domain.ReferenceKindCurrency, "SGD")
	if result, err := handler.Handle(context.Background(), command); err != nil || result.Outcome() != application.PublicationDraftSubmitted {
		t.Fatalf("启用之后录入 = %q（%v），err = %v", result.Outcome(), result.RefusalCause(), err)
	}
}
