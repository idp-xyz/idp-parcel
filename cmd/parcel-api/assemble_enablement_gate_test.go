package main

import (
	"errors"
	"strings"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/cmd/internal/enablement/enablementtest"
	networkapp "go.idp.xyz/idp-parcel/internal/networkrouting/application"
	networkdomain "go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	networkports "go.idp.xyz/idp-parcel/internal/networkrouting/ports"
	pricingapp "go.idp.xyz/idp-parcel/internal/parcelpricing/application"
	pricingdomain "go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	commercialhttp "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/http"
	commercialapp "go.idp.xyz/idp-parcel/internal/partycommercial/application"
	commercialdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
	warehouseapp "go.idp.xyz/idp-parcel/internal/warehousefulfillment/application"
	warehousedomain "go.idp.xyz/idp-parcel/internal/warehousefulfillment/domain"
)

// 本文件对真实 PostgreSQL 证启用范围的门（用户 2026-12-03 定）在生产装配里接到了这几只登记编排上：网络目录的服务区域覆盖、
// 计价的金额参考序列、结算政策的受控发布与载体录入、仓配的商品登记。价卡的三处（预览、登记、草稿发布）钉在各自的真库用例里，参与方与商业
// 的身份、资料与注册号类型在 assemble_commercial_registration_test。门是 With… 或依赖格装上去的，漏装一只编译器看不见。
// 输入是隔离合成，只记 `S`。

// Covers: `/network-catalog-service-area-registrations` 的真编排——覆盖的国家租户没启用即答 REFUSED / COVERAGE_COUNTRY_NOT_ENABLED；
// 没登覆盖的版本不带国家，照常登记；启用之后同一版登得上。
func TestTheWiredServiceAreaRegistrationOnlyTakesCoverageCountriesTheTenantEnabled(t *testing.T) {
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	registration, err := buildNetworkCatalogRegistrationOrchestration(db)
	if err != nil {
		t.Fatalf("装配网络目录登记编排：%v", err)
	}
	tenant, err := networkdomain.NewTenantID("SYN-TENANT-API-GATE")
	if err != nil {
		t.Fatalf("构造租户：%v", err)
	}
	from := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	register := func(area networkports.ServiceAreaDefinitionVersion) networkapp.RegisterCatalogResult {
		t.Helper()
		result, err := registration.RegisterServiceAreaVersion(t.Context(),
			networkapp.RegisterServiceAreaVersionCommand{TenantID: tenant, Area: area})
		if err != nil {
			t.Fatalf("服务区域登记 %s：%v", area.Code, err)
		}
		return result
	}

	covered := networkports.ServiceAreaDefinitionVersion{
		Code: "SYN-API-AREA-GATE", Version: 1, EffectiveFrom: from, HasCoverage: true, CoverageCountry: "SG",
	}
	if result := register(covered); result.Outcome() != networkapp.CatalogRegistrationRefused ||
		result.RefusalReason() != networkapp.CatalogCoverageCountryNotEnabled {
		t.Fatalf("国家没启用 = %s / %s，想要 REFUSED / COVERAGE_COUNTRY_NOT_ENABLED", result.Outcome(), result.RefusalReason())
	}
	bare := networkports.ServiceAreaDefinitionVersion{Code: "SYN-API-AREA-BARE", Version: 1, EffectiveFrom: from}
	if result := register(bare); result.Outcome() != networkapp.CatalogRegistered {
		t.Fatalf("没登覆盖的版本 = %s / %s，想要 REGISTERED", result.Outcome(), result.RefusalReason())
	}

	enablementtest.Enable(t, db, tenant.String(), []string{"SG"}, nil)
	if result := register(covered); result.Outcome() != networkapp.CatalogRegistered {
		t.Fatalf("启用之后 = %s / %s，想要 REGISTERED", result.Outcome(), result.RefusalReason())
	}
}

// Covers: `/pricing-reference-series-registrations` 的真编排——金额序列的币种租户没启用即答 CURRENCY_NOT_ENABLED、册上没有它；
// 启用之后入册，随后的同内容重放答已在册。费率序列不带币种，不过这道门（TestTheWiredPricingRegistrationsRecordAgainstARealDatabase
// 里的燃油序列没启用任何币种就登得上）。
func TestTheWiredAmountSeriesRegistrationOnlyTakesCurrenciesTheTenantEnabled(t *testing.T) {
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	series, err := buildReferenceSeriesRegistrationOrchestration(db)
	if err != nil {
		t.Fatalf("装配序列登记编排：%v", err)
	}
	period, err := pricingdomain.NewSeriesPeriodValue(
		time.Date(2026, 10, 1, 0, 0, 0, 0, time.UTC), time.Date(2027, 1, 15, 0, 0, 0, 0, time.UTC),
		mustValue(t, pricingdomain.ParseDecimal, "3.5"), "SYN-EVIDENCE/api-gate-pss")
	if err != nil {
		t.Fatalf("构造期次：%v", err)
	}
	registration, err := pricingdomain.NewReferenceSeriesRegistration(pricingdomain.ReferenceSeriesRegistrationSpec{
		Tenant:           mustValue(t, pricingdomain.NewTenantID, "SYN-TENANT-API-GATE"),
		Kind:             pricingdomain.ReferenceSeriesPublishedAmount,
		Reference:        syntheticPricingReference(t, pricingdomain.ArtifactReferenceSeries, "SYN-API-GATE-PSS", "v1"),
		SourceIdentifier: "SYN-CARRIER/peak-bulletin",
		Registrant:       "SYN-PRC-SERIES-REGISTRAR",
		Currency:         mustValue(t, pricingdomain.NewCurrency, "EUR"),
		Periods:          []pricingdomain.SeriesPeriodValue{period},
	})
	if err != nil {
		t.Fatalf("构造金额序列登记：%v", err)
	}
	command := pricingapp.RegisterReferenceSeriesCommand{Registration: registration}

	if outcome, err := series.Handle(t.Context(), command); err != nil || outcome != pricingapp.ReferenceSeriesRegistrationCurrencyNotEnabled {
		t.Fatalf("币种没启用 = %s err = %v，想要 CURRENCY_NOT_ENABLED", outcome, err)
	}
	enablementtest.Enable(t, db, "SYN-TENANT-API-GATE", nil, []string{"EUR"})
	if outcome, err := series.Handle(t.Context(), command); err != nil || outcome != pricingapp.ReferenceSeriesRecorded {
		t.Fatalf("启用之后 = %s err = %v，想要 RECORDED——被拒的那一次若留了行，这里会答已在册", outcome, err)
	}
	if outcome, err := series.Handle(t.Context(), command); err != nil || outcome != pricingapp.ReferenceSeriesAlreadyOnRegister {
		t.Fatalf("重放 = %s err = %v，想要 ALREADY_REGISTERED", outcome, err)
	}
}

const settlementPolicyGatePayload = `{
  "kind": "SETTLEMENT_POLICY",
  "objectId": "SYN-API-GATE-SETTLEMENT",
  "version": "v1",
  "scope": "SYN-SCOPE-API-GATE",
  "effectiveStartsAt": "2026-01-01T00:00:00Z",
  "settlementPolicy": {
    "method": "PREPAID",
    "legalEntity": "SYN-API-GATE-LE",
    "counterparty": "SYN-API-GATE-COUNTERPARTY",
    "contract": { "objectId": "SYN-API-GATE-CONTRACT", "version": "v1" },
    "chargeScope": "SYN-API-GATE-CHARGES",
    "currency": "HKD",
    "effectiveStartsAt": "2026-01-01T00:00:00Z"
  }
}`

// Covers: 结算政策的两处写面——受控批文口（`/commercial-publications`）与载体录入口（`/commercial-publication-draft-submissions`）——
// 在生产装配里都接了门：币种租户没启用，发布答未受理、录入答未受理，成因同一句、都点名币种；启用之后录得进。发布那一处
// 排在任何写入之前，所以这里用一份没铺合同与法人的批文也答得出来。
func TestTheWiredSettlementPolicyFacesOnlyTakeCurrenciesTheTenantEnabled(t *testing.T) {
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	registration, err := buildCommercialRegistrationOrchestration(db)
	if err != nil {
		t.Fatalf("装配商业登记编排：%v", err)
	}
	ctx := t.Context()
	const tenantID = "SYN-TENANT-API-GATE"
	tenant := pcSynthetic(t, commercialdomain.NewTenantID, tenantID)
	payload, err := commercialhttp.DecodeCommercialPublicationPayload(strings.NewReader(settlementPolicyGatePayload))
	if err != nil {
		t.Fatalf("解载荷：%v", err)
	}
	submission, err := payload.SubmitCommand(tenant, pcSynthetic(t, commercialdomain.NewOperatorSubjectReference, "SYN-OP-SUBMITTER"))
	if err != nil {
		t.Fatalf("录入命令：%v", err)
	}
	notEnabled := func(cause error) bool {
		var refusal *commercialapp.ReferenceNotEnabledError
		return errors.As(cause, &refusal) && strings.HasPrefix(refusal.Error(), "币种 HKD 本公司还没有启用")
	}

	// 受控批文口：规格带算出的摘要（对账门先于一切），正文就是载荷译出的那一份。
	canonical, err := commercialdomain.CanonicalizePublicationContent(submission.Content)
	if err != nil {
		t.Fatalf("规范化正文：%v", err)
	}
	approval, err := commercialdomain.NewApprovalBasis(
		pcSynthetic(t, commercialdomain.NewApprovalReference, "SYN-APPROVAL-API-GATE"),
		pcSynthetic(t, commercialdomain.NewCommercialSourceReference, "SYN-SOURCE-API-GATE"),
		time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC))
	if err != nil {
		t.Fatalf("批准依据：%v", err)
	}
	published, err := registration.publication.Handle(ctx, commercialapp.PublishCommercialAuthorityCommand{
		Spec: commercialdomain.CommercialVersionSpec{
			TenantID: tenant, Kind: submission.Shell.Kind, ObjectID: submission.Shell.ObjectID, Version: submission.Shell.Version,
			Scope: submission.Shell.Scope, ContentDigest: canonical.Digest(), Effective: submission.Shell.Effective,
		},
		Approval: approval, RoleStanding: commercialdomain.ApprovalRoleConfirmed,
		Declarations: commercialapp.CommercialDeclarations{SettlementPolicyBody: &commercialapp.SettlementPolicyBodyDeclaration{
			Method: submission.Content.SettlementPolicy.Method, Applicability: submission.Content.SettlementPolicy.Applicability,
		}},
	})
	if err != nil || published.Outcome() != commercialapp.CommercialPublicationNotAccepted || !notEnabled(published.RefusalCause()) {
		t.Fatalf("币种没启用时受控发布：outcome = %s（原因 %v），err = %v；要未受理并说 HKD 还没有启用", published.Outcome(), published.RefusalCause(), err)
	}

	refused, err := registration.publicationDrafts.Submit(ctx, submission)
	if err != nil || refused.Outcome() != commercialapp.PublicationDraftNotAccepted || !notEnabled(refused.RefusalCause()) {
		t.Fatalf("币种没启用时录入：outcome = %s（原因 %v），err = %v；要未受理并说 HKD 还没有启用", refused.Outcome(), refused.RefusalCause(), err)
	}

	enablementtest.Enable(t, db, tenantID, nil, []string{"HKD"})
	if submitted, err := registration.publicationDrafts.Submit(ctx, submission); err != nil || submitted.Outcome() != commercialapp.PublicationDraftSubmitted {
		t.Fatalf("启用之后录入：outcome = %s（原因 %v），err = %v", submitted.Outcome(), submitted.RefusalCause(), err)
	}
}

// Covers: 仓配的商品登记在生产装配里接了门——申报资料上的原产国与申报币种租户没启用，答 CONTENT_INVALID 并逐格指出，不落册；
// 启用之后同一份登得上。仓的地址国家那一道钉在 TestWarehousesAreRegisteredAndReadBackThroughTheProductionAssembly。
// 走货主口的提交途径：这一条不问货主账户册，只要本租户登过仓。
func TestTheWiredGoodsRegistrationOnlyTakesAnOriginCountryAndCurrencyTheTenantEnabled(t *testing.T) {
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	orchestration, err := buildWarehouseFulfillmentOrchestration(db, documentNumberingComponents(t, db).Assigner, nil, "")
	if err != nil {
		t.Fatalf("装配仓配编排：%v", err)
	}
	ctx := t.Context()
	const tenantID = "SYN-TENANT-API-GATE"
	tenant := mustValue(t, warehousedomain.NewTenantID, tenantID)
	registrant := mustValue(t, warehousedomain.NewRegistrant, "https://id.syn.example/dex#SYN-OPERATOR-01")

	// 底子：启用 CN，登一个在中国的仓——没有仓，商品登记答未配置，到不了资料内容那一格。
	enablementtest.Enable(t, db, tenantID, []string{"CN"}, nil)
	warehouseContent, err := warehousedomain.NewWarehouseContent(warehousedomain.WarehouseContentSpec{
		Name: mustValue(t, warehousedomain.NewWarehouseName, "合成门用例仓"),
		Kind: warehousedomain.WarehouseKindSelfOperated,
		Address: warehousedomain.NewWarehouseAddress(
			mustValue(t, warehousedomain.NewCountryCode, "CN"), mustValue(t, warehousedomain.NewAddressText, "合成路 9 号")),
	})
	if err != nil {
		t.Fatalf("仓内容：%v", err)
	}
	if result, err := orchestration.registration.Register(ctx, warehouseapp.RegisterWarehouseCommand{
		Tenant: tenant, Code: mustValue(t, warehousedomain.NewWarehouseCode, "SYN-WH-GATE"), Revision: 1,
		Content: warehouseContent, Registrant: registrant,
	}); err != nil || result.Outcome() != warehouseapp.WarehouseRegistered {
		t.Fatalf("登仓：%s（%s），err = %v", result.Outcome(), result.Refusal(), err)
	}

	declaration, err := warehousedomain.NewGoodsDeclaration(warehousedomain.GoodsDeclarationSpec{
		OriginCountry: mustValue(t, warehousedomain.NewCountryCode, "SG"),
		UnitPrice:     mustValue(t, warehousedomain.NewMeasure, "12.50"),
		Currency:      mustValue(t, warehousedomain.NewCurrencyCode, "USD"),
	})
	if err != nil {
		t.Fatalf("申报资料：%v", err)
	}
	unit := mustValue(t, warehousedomain.NewGoodsUnitName, "件")
	level := warehousedomain.NewPackagingLevel(unit, 1)
	content, err := warehousedomain.NewGoodsContent(warehousedomain.GoodsContentSpec{
		Name: mustValue(t, warehousedomain.NewGoodsName, "合成门用例商品"), BaseUnit: unit,
		PackagingLevels: []warehousedomain.PackagingLevel{level}, Declaration: declaration,
	})
	if err != nil {
		t.Fatalf("商品内容：%v", err)
	}
	submit := func(key string) warehouseapp.RegisterGoodsResult {
		t.Helper()
		submission, err := warehousedomain.NewOwnerSubmission(
			mustValue(t, warehousedomain.NewSubmissionSource, "SYN-CHANNEL-GATE"), mustValue(t, warehousedomain.NewRequestKey, key))
		if err != nil {
			t.Fatalf("提交：%v", err)
		}
		result, err := orchestration.goodsRegistration.Register(ctx, warehouseapp.RegisterGoodsCommand{
			Tenant: tenant, Owner: mustValue(t, warehousedomain.NewOwnerAccountID, "SYN-OWNER-GATE"),
			Code: mustValue(t, warehousedomain.NewGoodsCode, "SYN-GOODS-GATE"), Content: content,
			Submission: submission, Registrant: registrant,
		})
		if err != nil {
			t.Fatalf("商品登记：%v", err)
		}
		return result
	}

	refused := submit("REQ-GATE-1")
	cells := refused.InvalidCells()
	if refused.Outcome() != warehouseapp.GoodsOutcomeContentInvalid || len(cells) != 2 ||
		cells[0].String() != "declaration.originCountry" || cells[1].String() != "declaration.currency" {
		t.Fatalf("原产国与币种没启用 = %s，指出 %v；想要 CONTENT_INVALID 并指出原产国与币种两格", refused.Outcome(), cells)
	}
	enablementtest.Enable(t, db, tenantID, []string{"SG"}, []string{"USD"})
	if landed := submit("REQ-GATE-2"); landed.Outcome() != warehouseapp.GoodsOutcomeRegistered {
		t.Fatalf("启用之后 = %s（指出 %v），想要 REGISTERED", landed.Outcome(), landed.InvalidCells())
	}
}
