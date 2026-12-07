package main

import (
	"context"
	"strings"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	pcpostgres "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
	commercialapp "go.idp.xyz/idp-parcel/internal/partycommercial/application"
	commercialdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// Covers: 商业八类写面的第二参是真编排——`buildCommercialRegistrationOrchestration`
// 在真实 PostgreSQL 上装得起来，且身份族的事务壳**确实提交**。
//
// 只走身份族一条链：三族共用同一个泛型事务壳 `commercialInTransaction`，它提交与否
// 与结果类型无关；而三族各自接到哪个用例由编译期锁住（各 Registrar 契约的方法签名与
// application 的用例逐一对上，见 register_*.go 里那三行 `var _`）。这里要证的是编译器
// 看不见的那一半——写入有没有留在库里。
//
// 取「首登 → 同修订同内容重放」这一对：重放答`已在册`要先读回首行才答得出来，因此
// 重放这一格本身就是首登事务已提交的证据。测试输入是隔离合成，只记 `S`。
func TestTheWiredCommercialRegistrationsRecordAgainstARealDatabase(t *testing.T) {
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}

	registration, err := buildCommercialRegistrationOrchestration(db)
	if err != nil {
		t.Fatalf("装配商业登记编排：%v", err)
	}

	command := syntheticBusinessPartyRegistration(t)
	registered, err := registration.partyIdentity.RegisterBusinessParty(t.Context(), command)
	if err != nil {
		t.Fatalf("参与方首登：%v", err)
	}
	if registered.Outcome() != commercialapp.PartyIdentityRegistered {
		t.Fatalf("参与方首登 outcome = %s（原因 %v），想要 REGISTERED",
			registered.Outcome(), registered.Cause())
	}

	replayed, err := registration.partyIdentity.RegisterBusinessParty(t.Context(), command)
	if err != nil {
		t.Fatalf("参与方重放：%v", err)
	}
	if replayed.Outcome() != commercialapp.PartyIdentityAlreadyRegistered {
		t.Fatalf("参与方重放 outcome = %s（原因 %v），想要 ALREADY_REGISTERED"+
			"——读不到首行说明首登事务没提交", replayed.Outcome(), replayed.Cause())
	}
}

// Covers: ADR-0126 Decision 三 — 运营操作者面发布路径的第二参是真编排：录入 → 批准 → 发布三笔各自提交，发布那一笔
// 把载体推进与受控发布同事务落库——发布后按同一版本重录答`内容已固定`（读得到载体行）、重发布答`已发布`、受控
// 批文口对同一版本答`重复`（读得到版本行）。审批职责规则由写口直接登一条（今天没有治理写面，ADR-0126 Decision 五）。
// 测试输入是隔离合成，只记 `S`。
func TestTheWiredPublicationDraftPathLandsAgainstARealDatabase(t *testing.T) {
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	registration, err := buildCommercialRegistrationOrchestration(db)
	if err != nil {
		t.Fatalf("装配商业登记编排：%v", err)
	}
	ctx := t.Context()
	tenant := pcSynthetic(t, commercialdomain.NewTenantID, "SYN-TENANT-API-PC08")

	rules, err := pcpostgres.NewApprovalDutyRules(db)
	if err != nil {
		t.Fatalf("规则册：%v", err)
	}
	rule, err := commercialdomain.NewApprovalDutyRule(tenant, true, commercialdomain.AuthorityLevel{})
	if err != nil {
		t.Fatalf("规则：%v", err)
	}
	if err := db.Transactor().WithinTransaction(ctx, func(txCtx context.Context) error {
		_, err := rules.SaveApprovalDutyRule(txCtx, rule)
		return err
	}); err != nil {
		t.Fatalf("登记审批职责规则：%v", err)
	}

	interval, err := commercialdomain.NewEffectiveInterval(time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC), time.Time{})
	if err != nil {
		t.Fatalf("区间：%v", err)
	}
	limit, err := commercialdomain.NewCreditAmountLimit(500_000)
	if err != nil {
		t.Fatalf("额度：%v", err)
	}
	shell := commercialdomain.PublicationDraftShell{
		TenantID:  tenant,
		Kind:      commercialdomain.CreditPolicyObject,
		ObjectID:  pcSynthetic(t, commercialdomain.NewCommercialObjectID, "SYN-API-PC08-CREDIT-1"),
		Version:   pcSynthetic(t, commercialdomain.NewCommercialVersionLabel, "v1"),
		Scope:     pcSynthetic(t, commercialdomain.NewCommercialScopeReference, "SYN-API-PC08-SCOPE"),
		Effective: interval,
	}
	content := commercialdomain.PublicationContent{Kind: commercialdomain.CreditPolicyObject, CreditPolicy: &commercialdomain.CreditPolicyBody{
		LegalEntity: pcSynthetic(t, commercialdomain.NewLegalEntityReference, "SYN-API-PC08-LEGAL"),
		Level:       pcSynthetic(t, commercialdomain.NewAuthorityLevel, "SYN-LEVEL-COMMERCIAL"),
		ChargeType:  pcSynthetic(t, commercialdomain.NewChargeTypeReference, "SYN-CHARGE-FREIGHT"),
		Limit:       limit,
		Effective:   interval,
	}}

	submitted, err := registration.publicationDrafts.Submit(ctx, commercialapp.SubmitPublicationDraftCommand{
		Shell: shell, Content: content, Submitter: pcSynthetic(t, commercialdomain.NewOperatorSubjectReference, "SYN-OP-SUBMITTER"),
	})
	if err != nil || submitted.Outcome() != commercialapp.PublicationDraftSubmitted {
		t.Fatalf("录入：outcome = %s, err = %v", submitted.Outcome(), err)
	}

	approver, err := commercialdomain.NewOperatorSubject(pcSynthetic(t, commercialdomain.NewOperatorSubjectReference, "SYN-OP-APPROVER"), nil)
	if err != nil {
		t.Fatalf("批准者：%v", err)
	}
	approved, err := registration.publicationDrafts.Approve(ctx, commercialapp.ApprovePublicationDraftCommand{
		Tenant: tenant, Kind: shell.Kind, ObjectID: shell.ObjectID, Version: shell.Version, Approver: approver,
	})
	if err != nil || approved.Outcome() != commercialapp.PublicationDraftApproved {
		t.Fatalf("批准：outcome = %s, err = %v——读不到载体行说明录入事务没提交", approved.Outcome(), err)
	}

	published, err := registration.publicationDrafts.Publish(ctx, commercialapp.PublishPublicationDraftCommand{
		Tenant: tenant, Kind: shell.Kind, ObjectID: shell.ObjectID, Version: shell.Version,
	})
	if err != nil || published.Outcome() != commercialapp.PublicationDraftPublished {
		t.Fatalf("发布：outcome = %s, err = %v", published.Outcome(), err)
	}
	publication, _ := published.Publication()
	if publication.Outcome() != commercialapp.CommercialVersionPublishedEffective {
		t.Fatalf("受控发布 outcome = %s, want PUBLISHED_EFFECTIVE", publication.Outcome())
	}

	fixed, err := registration.publicationDrafts.Submit(ctx, commercialapp.SubmitPublicationDraftCommand{
		Shell: shell, Content: content, Submitter: pcSynthetic(t, commercialdomain.NewOperatorSubjectReference, "SYN-OP-SUBMITTER"),
	})
	if err != nil || fixed.Outcome() != commercialapp.PublicationDraftReplayed {
		t.Fatalf("发布后同一次录入：outcome = %s, err = %v", fixed.Outcome(), err)
	}
	again, err := registration.publicationDrafts.Publish(ctx, commercialapp.PublishPublicationDraftCommand{
		Tenant: tenant, Kind: shell.Kind, ObjectID: shell.ObjectID, Version: shell.Version,
	})
	if err != nil || again.Outcome() != commercialapp.PublicationDraftAlreadyPublished {
		t.Fatalf("重发布：outcome = %s, err = %v——读不到已发布状态说明发布事务没提交", again.Outcome(), err)
	}
	version, _ := publication.Version()
	basis, _ := version.ApprovalBasis()
	replayed, err := registration.publication.Handle(ctx, commercialapp.PublishCommercialAuthorityCommand{
		Spec: submittedSpec(submitted), Approval: basis, RoleStanding: commercialdomain.ApprovalRoleConfirmed,
	})
	if err != nil || replayed.Outcome() != commercialapp.CommercialPublicationReplayed {
		t.Fatalf("受控批文口同版本：outcome = %s, err = %v——版本行不在说明发布事务没提交", replayed.Outcome(), err)
	}
}

// Covers: 票 legal-entity-profile/03 资料登记口的第二参是真编排——资料登记用例接到了法人身份读口与注册号类型目录。
// 两者都是构造参数，传错编译器看不见：带税务登记号的资料修订答`已登记`，要地址国家对着法人身份判过、税号对着
// 目录判过；同修订同内容重放答`已在册`，即首登事务已提交。法人与目录先经同一编排登好。测试输入是隔离合成，只记 `S`。
func TestTheWiredLegalEntityProfileRegistrationLandsAgainstARealDatabase(t *testing.T) {
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	registration, err := buildCommercialRegistrationOrchestration(db)
	if err != nil {
		t.Fatalf("装配商业登记编排：%v", err)
	}
	ctx := t.Context()
	registerLegalEntityWithIdentityLayer(t, registration, "SYN-TENANT-API-LEP03", "SYN-API-LEP03-PARTY", "SYN-API-LEP03-LE")
	tenant := pcSynthetic(t, commercialdomain.NewTenantID, "SYN-TENANT-API-LEP03")
	entity := pcSynthetic(t, commercialdomain.NewLegalEntityReference, "SYN-API-LEP03-LE")
	country := pcSynthetic(t, commercialdomain.NewRegistrationCountryCode, "CN")
	entityFrom := legalEntityWithIdentityLayerFrom

	address, err := commercialdomain.NewRegisteredAddress(country, []string{"SYN 合成路 3 号"})
	if err != nil {
		t.Fatalf("构造注册地址：%v", err)
	}
	tax, err := commercialdomain.NewTaxRegistrationNumber(
		pcSynthetic(t, commercialdomain.NewRegistrationNumberTypeCode, "SYN-XA-TAX"),
		pcSynthetic(t, commercialdomain.NewRegistrationNumber, "SYN-XA-TAX-0003"))
	if err != nil {
		t.Fatalf("构造税务登记号：%v", err)
	}
	invoicing, err := commercialdomain.NewInvoicingDetails(pcSynthetic(t, commercialdomain.NewInvoiceTitle, "SYN 合成抬头"))
	if err != nil {
		t.Fatalf("构造开票资料：%v", err)
	}
	command := commercialapp.RegisterLegalEntityProfileCommand{
		Tenant:        tenant,
		Entity:        entity,
		Revision:      1,
		Basis:         pcSynthetic(t, commercialdomain.NewLegalEntityProfileBasisReference, "SYN-BASIS/profile-lep03"),
		EffectiveFrom: entityFrom,
		Address:       address,
		TaxNumbers:    []commercialdomain.TaxRegistrationNumber{tax},
		Invoicing:     &invoicing,
	}
	landed, err := registration.legalEntityProfile.Register(ctx, command)
	if err != nil || landed.Outcome() != commercialapp.LegalEntityProfileRegistered {
		t.Fatalf("资料首登：outcome = %s（原因 %v），err = %v", landed.Outcome(), landed.Cause(), err)
	}
	replayed, err := registration.legalEntityProfile.Register(ctx, command)
	if err != nil || replayed.Outcome() != commercialapp.LegalEntityProfileAlreadyRegistered {
		t.Fatalf("资料重放：outcome = %s（原因 %v），err = %v——读不到首行说明首登事务没提交",
			replayed.Outcome(), replayed.Cause(), err)
	}
}

// legalEntityWithIdentityLayerFrom 是 registerLegalEntityWithIdentityLayer 所登法人的生效时点；资料修订按它往后登才过得了资料门。
var legalEntityWithIdentityLayerFrom = time.Date(2026, 2, 1, 0, 0, 0, 0, time.UTC)

// enableCommercialReferences 经生产装配给租户启用几个国家 / 地区与币种（2026-01-01 起）。启用范围管住新登记：注册号类型、
// 法人、往来单位与两种资料要用的国家与币种，登记之前都得先启用。已经启用过的重放答已在册，同一租户多调几次不碍事。
func enableCommercialReferences(
	t *testing.T,
	registration commercialRegistrationOrchestration,
	tenantID string,
	countries, currencies []string,
) {
	t.Helper()
	tenant := pcSynthetic(t, commercialdomain.NewTenantID, tenantID)
	registrant := pcSynthetic(t, commercialdomain.NewOperatorSubjectReference, "https://id.syn.example/dex#SYN-OPERATOR-01")
	for kind, codes := range map[commercialdomain.ReferenceKind][]string{
		commercialdomain.ReferenceKindCountry: countries, commercialdomain.ReferenceKindCurrency: currencies,
	} {
		for _, code := range codes {
			result, err := registration.referenceEnablement.Register(t.Context(), commercialapp.RegisterReferenceEnablementCommand{
				Tenant: tenant, Kind: kind, Code: pcSynthetic(t, commercialdomain.NewReferenceCode, code), Revision: 1,
				Status: commercialdomain.ReferenceEnablementEnabled, EffectiveFrom: time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC),
				Registrant: registrant,
			})
			if err != nil || (result.Outcome() != commercialapp.ReferenceEnablementRegistered && result.Outcome() != commercialapp.ReferenceEnablementAlreadyRegistered) {
				t.Fatalf("启用 %s %s：outcome = %s（原因 %v），err = %v", kind, code, result.Outcome(), result.Cause(), err)
			}
		}
	}
}

// registerLegalEntityWithIdentityLayer 经生产装配给租户铺好登资料要的底子：启用 CN，CN 两层各一类注册号类型（2026-01-01 起在用）、
// 一个参与方与一个带 CN 身份层的法人（legalEntityWithIdentityLayerFrom 起生效）。资料门要对着法人身份判地址国家、对着目录
// 判税号，缺哪样资料都登不上。
func registerLegalEntityWithIdentityLayer(
	t *testing.T,
	registration commercialRegistrationOrchestration,
	tenantID, partyID, entityID string,
) {
	t.Helper()
	ctx := t.Context()
	tenant := pcSynthetic(t, commercialdomain.NewTenantID, tenantID)
	country := pcSynthetic(t, commercialdomain.NewRegistrationCountryCode, "CN")
	typesFrom := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	enableCommercialReferences(t, registration, tenantID, []string{"CN"}, nil)

	for _, numberType := range []struct {
		code, format string
		layer        commercialdomain.RegistrationNumberLayer
	}{
		{"SYN-XA-LIFETIME", `SYN-XA-[0-9]{6}`, commercialdomain.RegistrationNumberIdentityLayer},
		{"SYN-XA-TAX", `SYN-XA-TAX-[0-9]{4}`, commercialdomain.RegistrationNumberProfileLayer},
	} {
		result, err := registration.registrationNumberType.Register(ctx, commercialapp.RegisterRegistrationNumberTypeCommand{
			Tenant:   tenant,
			Country:  country,
			Code:     pcSynthetic(t, commercialdomain.NewRegistrationNumberTypeCode, numberType.code),
			Revision: 1,
			Spec: commercialdomain.RegistrationNumberTypeSpec{
				Name:   pcSynthetic(t, commercialdomain.NewRegistrationNumberTypeName, "SYN 合成类型 "+numberType.code),
				Layer:  numberType.layer,
				Format: pcSynthetic(t, commercialdomain.NewRegistrationNumberFormat, numberType.format),
				Basis:  pcSynthetic(t, commercialdomain.NewRegistrationNumberTypeBasisReference, "SYN-BASIS/"+numberType.code),
			},
			EffectiveFrom: typesFrom,
		})
		if err != nil || result.Outcome() != commercialapp.RegistrationNumberTypeRegistered {
			t.Fatalf("注册号类型 %s 首登：outcome = %s，err = %v", numberType.code, result.Outcome(), err)
		}
	}

	party, err := commercialdomain.NewBusinessParty(tenant,
		pcSynthetic(t, commercialdomain.NewPartyID, partyID),
		pcSynthetic(t, commercialdomain.NewPartyName, "SYN 合成参与方 "+partyID))
	if err != nil {
		t.Fatalf("构造业务参与方：%v", err)
	}
	if result, err := registration.partyIdentity.RegisterBusinessParty(ctx, commercialapp.RegisterBusinessPartyCommand{
		Party:         party,
		Revision:      1,
		Basis:         pcSynthetic(t, commercialdomain.NewIdentityBasisReference, "SYN-BASIS/"+partyID),
		EffectiveFrom: typesFrom,
	}); err != nil || result.Outcome() != commercialapp.PartyIdentityRegistered {
		t.Fatalf("参与方首登：outcome = %s（原因 %v），err = %v", result.Outcome(), result.Cause(), err)
	}
	lifetime, err := commercialdomain.NewLifetimeRegistrationNumber(
		pcSynthetic(t, commercialdomain.NewRegistrationNumberTypeCode, "SYN-XA-LIFETIME"),
		pcSynthetic(t, commercialdomain.NewRegistrationNumber, "SYN-XA-000003"))
	if err != nil {
		t.Fatalf("构造终身注册号：%v", err)
	}
	if result, err := registration.partyIdentity.RegisterLegalEntity(ctx, commercialapp.RegisterLegalEntityCommand{
		Tenant:              tenant,
		Entity:              pcSynthetic(t, commercialdomain.NewLegalEntityReference, entityID),
		Party:               party.ID(),
		Revision:            1,
		Basis:               pcSynthetic(t, commercialdomain.NewIdentityBasisReference, "SYN-BASIS/"+entityID),
		EffectiveFrom:       legalEntityWithIdentityLayerFrom,
		RegistrationCountry: &country,
		LifetimeNumbers:     []commercialdomain.LifetimeRegistrationNumber{lifetime},
	}); err != nil || result.Outcome() != commercialapp.PartyIdentityRegistered {
		t.Fatalf("法人首登：outcome = %s（原因 %v），err = %v", result.Outcome(), result.Cause(), err)
	}
}

func submittedSpec(result commercialapp.SubmitPublicationDraftResult) commercialdomain.CommercialVersionSpec {
	draft, _ := result.Draft()
	return draft.PublicationSpec()
}

func pcSynthetic[T any](t *testing.T, construct func(string) (T, error), raw string) T {
	t.Helper()
	value, err := construct(raw)
	if err != nil {
		t.Fatalf("构造 %q：%v", raw, err)
	}
	return value
}

// syntheticBusinessPartyRegistration 造一份立得住的最小合成参与方身份登记：首笔修订，
// 生效起点取一个绝对时刻。身份全取 SYN-API-PC 前缀避免与其它测试相撞。
func syntheticBusinessPartyRegistration(t *testing.T) commercialapp.RegisterBusinessPartyCommand {
	t.Helper()
	tenant, err := commercialdomain.NewTenantID("SYN-TENANT-API-PC")
	if err != nil {
		t.Fatalf("构造租户：%v", err)
	}
	partyID, err := commercialdomain.NewPartyID("SYN-API-PC-PARTY-1")
	if err != nil {
		t.Fatalf("构造参与方标识：%v", err)
	}
	name, err := commercialdomain.NewPartyName("SYN 合成参与方一号")
	if err != nil {
		t.Fatalf("构造参与方名称：%v", err)
	}
	party, err := commercialdomain.NewBusinessParty(tenant, partyID, name)
	if err != nil {
		t.Fatalf("构造业务参与方：%v", err)
	}
	basis, err := commercialdomain.NewIdentityBasisReference("SYN-API-PC-BASIS-1")
	if err != nil {
		t.Fatalf("构造身份依据引用：%v", err)
	}
	return commercialapp.RegisterBusinessPartyCommand{
		Party:         party,
		Revision:      1,
		Basis:         basis,
		EffectiveFrom: time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC),
	}
}

// Covers: 启用范围管住新登记（用户 2026-12-03 定）——生产装配把门装到了注册号类型、身份、法人资料与往来单位资料四只登记
// 编排上，读的是同一装配里那本启用范围册。门是 With… 装上去的，漏装一只编译器看不见：这里对真库逐只证——没启用的国家新登
// 注册号类型未受理，启用之后登得上；往来单位的注册国家、法人资料的办公地址国家与收款币种、往来单位资料的地址国家，没启用
// 各答未受理并点名是哪一格。测试输入是隔离合成，只记 `S`。
func TestTheWiredCommercialRegistrationsOnlyTakeCountriesAndCurrenciesTheTenantEnabled(t *testing.T) {
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	registration, err := buildCommercialRegistrationOrchestration(db)
	if err != nil {
		t.Fatalf("装配商业登记编排：%v", err)
	}
	ctx := t.Context()
	const tenantID = "SYN-TENANT-API-ENABLE"
	tenant := pcSynthetic(t, commercialdomain.NewTenantID, tenantID)
	china := pcSynthetic(t, commercialdomain.NewRegistrationCountryCode, "CN")
	singapore := pcSynthetic(t, commercialdomain.NewRegistrationCountryCode, "SG")
	from := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)

	numberType := commercialapp.RegisterRegistrationNumberTypeCommand{
		Tenant: tenant, Country: china, Code: pcSynthetic(t, commercialdomain.NewRegistrationNumberTypeCode, "SYN-XA-OTHER"), Revision: 1,
		Spec: commercialdomain.RegistrationNumberTypeSpec{
			Name:   pcSynthetic(t, commercialdomain.NewRegistrationNumberTypeName, "SYN 合成类型（启用范围）"),
			Layer:  commercialdomain.RegistrationNumberIdentityLayer,
			Format: pcSynthetic(t, commercialdomain.NewRegistrationNumberFormat, `SYN-XO-[0-9]{6}`),
			Basis:  pcSynthetic(t, commercialdomain.NewRegistrationNumberTypeBasisReference, "SYN-BASIS/enable-xo"),
		},
		EffectiveFrom: from,
	}
	refused, err := registration.registrationNumberType.Register(ctx, numberType)
	if err != nil || refused.Outcome() != commercialapp.RegistrationNumberTypeNotAccepted || refused.Cause() == nil ||
		!strings.Contains(refused.Cause().Error(), "国家 / 地区 CN 本公司还没有启用") {
		t.Fatalf("没启用的国家新登注册号类型：outcome = %s（原因 %v），err = %v；要未受理并说 CN 还没有启用", refused.Outcome(), refused.Cause(), err)
	}

	// 底子：启用 CN，登两类注册号类型、一个参与方与一个带 CN 身份层的法人。之后 SG 与一切币种仍没启用。
	registerLegalEntityWithIdentityLayer(t, registration, tenantID, "SYN-API-ENABLE-PARTY", "SYN-API-ENABLE-LE")
	if landed, err := registration.registrationNumberType.Register(ctx, numberType); err != nil || landed.Outcome() != commercialapp.RegistrationNumberTypeRegistered {
		t.Fatalf("启用之后新登注册号类型：outcome = %s（原因 %v），err = %v", landed.Outcome(), landed.Cause(), err)
	}

	counterparty, err := commercialdomain.NewBusinessParty(tenant,
		pcSynthetic(t, commercialdomain.NewPartyID, "SYN-API-ENABLE-COUNTERPARTY"),
		pcSynthetic(t, commercialdomain.NewPartyName, "SYN 合成往来单位（启用范围）"))
	if err != nil {
		t.Fatalf("构造往来单位：%v", err)
	}
	lifetime, err := commercialdomain.NewLifetimeRegistrationNumber(
		pcSynthetic(t, commercialdomain.NewRegistrationNumberTypeCode, "SYN-XB-LIFETIME"),
		pcSynthetic(t, commercialdomain.NewRegistrationNumber, "SYN-XB-000001"))
	if err != nil {
		t.Fatalf("构造终身注册号：%v", err)
	}
	identified, err := registration.partyIdentity.RegisterBusinessParty(ctx, commercialapp.RegisterBusinessPartyCommand{
		Party: counterparty, Revision: 1, Basis: pcSynthetic(t, commercialdomain.NewIdentityBasisReference, "SYN-BASIS/enable-counterparty"),
		EffectiveFrom: from, RegistrationCountry: &singapore, LifetimeNumbers: []commercialdomain.LifetimeRegistrationNumber{lifetime},
	})
	if err != nil || identified.Outcome() != commercialapp.PartyIdentityNotAccepted || identified.Cause() == nil ||
		!strings.Contains(identified.Cause().Error(), "注册国家 / 地区：国家 / 地区 SG 本公司还没有启用") {
		t.Fatalf("注册国家没启用的往来单位：outcome = %s（原因 %v），err = %v", identified.Outcome(), identified.Cause(), err)
	}

	registered, err := commercialdomain.NewRegisteredAddress(china, []string{"SYN 合成路 7 号"})
	if err != nil {
		t.Fatalf("构造注册地址：%v", err)
	}
	abroad, err := commercialdomain.NewRegisteredAddress(singapore, []string{"SYN Synthetic Road 7"})
	if err != nil {
		t.Fatalf("构造办公地址：%v", err)
	}
	profile := commercialapp.RegisterLegalEntityProfileCommand{
		Tenant: tenant, Entity: pcSynthetic(t, commercialdomain.NewLegalEntityReference, "SYN-API-ENABLE-LE"), Revision: 1,
		Basis:         pcSynthetic(t, commercialdomain.NewLegalEntityProfileBasisReference, "SYN-BASIS/enable-profile"),
		EffectiveFrom: legalEntityWithIdentityLayerFrom, Address: registered,
		Supplement: commercialdomain.LegalEntityProfileSupplement{OfficeAddress: &abroad},
	}
	if result, err := registration.legalEntityProfile.Register(ctx, profile); err != nil || result.Outcome() != commercialapp.LegalEntityProfileNotAccepted ||
		result.Cause() == nil || !strings.Contains(result.Cause().Error(), "办公地址：国家 / 地区 SG 本公司还没有启用") {
		t.Fatalf("办公地址国家没启用的法人资料：outcome = %s（原因 %v），err = %v", result.Outcome(), result.Cause(), err)
	}
	profile.Supplement = commercialdomain.LegalEntityProfileSupplement{BankAccounts: []commercialdomain.LegalEntityBankAccount{
		{HolderName: "SYN 合成户名", BankName: "SYN 合成银行", AccountNumber: "SYN-ACCT-ENABLE-01", Currency: "CNY"},
	}}
	if result, err := registration.legalEntityProfile.Register(ctx, profile); err != nil || result.Outcome() != commercialapp.LegalEntityProfileNotAccepted ||
		result.Cause() == nil || !strings.Contains(result.Cause().Error(), "收款账户 SYN-ACCT-ENABLE-01：币种 CNY 本公司还没有启用") {
		t.Fatalf("收款币种没启用的法人资料：outcome = %s（原因 %v），err = %v", result.Outcome(), result.Cause(), err)
	}
	enableCommercialReferences(t, registration, tenantID, nil, []string{"CNY"})
	if result, err := registration.legalEntityProfile.Register(ctx, profile); err != nil || result.Outcome() != commercialapp.LegalEntityProfileRegistered {
		t.Fatalf("币种启用之后的法人资料：outcome = %s（原因 %v），err = %v", result.Outcome(), result.Cause(), err)
	}

	// 往来单位资料：先登一个不带识别信息的往来单位，再给它登一笔地址在 SG 的资料。
	plain, err := commercialdomain.NewBusinessParty(tenant,
		pcSynthetic(t, commercialdomain.NewPartyID, "SYN-API-ENABLE-PLAIN"),
		pcSynthetic(t, commercialdomain.NewPartyName, "SYN 合成往来单位（资料）"))
	if err != nil {
		t.Fatalf("构造往来单位：%v", err)
	}
	if result, err := registration.partyIdentity.RegisterBusinessParty(ctx, commercialapp.RegisterBusinessPartyCommand{
		Party: plain, Revision: 1, Basis: pcSynthetic(t, commercialdomain.NewIdentityBasisReference, "SYN-BASIS/enable-plain"), EffectiveFrom: from,
	}); err != nil || result.Outcome() != commercialapp.PartyIdentityRegistered {
		t.Fatalf("往来单位首登：outcome = %s（原因 %v），err = %v", result.Outcome(), result.Cause(), err)
	}
	partyProfile, err := registration.businessPartyProfile.Register(ctx, commercialapp.RegisterBusinessPartyProfileCommand{
		Tenant: tenant, Party: plain.ID(), Revision: 1,
		Basis:         pcSynthetic(t, commercialdomain.NewBusinessPartyProfileBasisReference, "SYN-BASIS/enable-plain-profile"),
		EffectiveFrom: legalEntityWithIdentityLayerFrom,
		Parts:         commercialdomain.BusinessPartyProfileParts{RegisteredAddress: &abroad},
	})
	if err != nil || partyProfile.Outcome() != commercialapp.BusinessPartyProfileNotAccepted || partyProfile.Cause() == nil ||
		!strings.Contains(partyProfile.Cause().Error(), "国家 / 地区 SG 本公司还没有启用") {
		t.Fatalf("地址国家没启用的往来单位资料：outcome = %s（原因 %v），err = %v", partyProfile.Outcome(), partyProfile.Cause(), err)
	}
}
