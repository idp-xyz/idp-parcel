package application_test

import (
	"context"
	"errors"
	"testing"

	"go.idp.xyz/idp-parcel/internal/parcelpricing/application"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
)

// 本文件证启用范围管住新登记（用户 2026-12-03 定）在本上下文的三处：价卡登记、价卡导入预览、金额参考序列登记。门只拦新登记
// ——同一份已入册内容的重放、已在册的序列版本都不问；费率序列不带币种，也不问。生产装配有没有把门装上，另由 cmd/parcel-api
// 与 cmd/parcel-pricing-register 的真库用例证。

// enabledCurrenciesDouble 是 ports.EnabledCurrencies 的替身：列在 enabled 里的币种答启用着，其余答一句理由。
type enabledCurrenciesDouble struct {
	enabled map[string]bool
	err     error
	asked   []string
}

func (double *enabledCurrenciesDouble) CurrencyRefusal(_ context.Context, tenant domain.TenantID, currency domain.Currency) (string, error) {
	double.asked = append(double.asked, tenant.String()+"/"+currency.String())
	if double.err != nil {
		return "", double.err
	}
	if double.enabled[currency.String()] {
		return "", nil
	}
	return "币种 " + currency.String() + " 本公司还没有启用", nil
}

// seriesOnRegisterDouble 是 ports.ReferenceSeriesVersionLoader 的替身：只答这一版在不在册。
type seriesOnRegisterDouble struct {
	found bool
	err   error
}

func (double *seriesOnRegisterDouble) LoadVersion(context.Context, domain.TenantID, string, string) (domain.ReferenceSeriesRegistration, bool, error) {
	return domain.ReferenceSeriesRegistration{}, double.found, double.err
}

// Covers: 价卡登记装上门之后——卡的币种（价表的币种）租户没启用即答 CURRENCY_NOT_ENABLED，不到价卡册、不交「参数已登记」；
// 启用着的照常入册。同一份已入册内容的重放不问门：币种后来停用了，重放仍答已登记。读册失败是未决加错误，不答成没启用。
func TestANewPriceCardNeedsItsCurrencyEnabled(t *testing.T) {
	enabled := &enabledCurrenciesDouble{enabled: map[string]bool{}}
	registration := registrationFixture(t)
	currency := registration.Plan().RateTable().Currency().String()
	handle := func(catalog *priceCardCatalogDouble, registered ports.PriceCardVersionLoader) (application.RegisterPriceCardOutcome, int, error) {
		handoff := &pricingParameterDouble{}
		deps := registerDeps(catalog, handoff, false, nil)
		deps.EnabledCurrencies, deps.RegisteredContent = enabled, registered
		outcome, err := application.NewRegisterPriceCardHandler(deps).Handle(t.Context(),
			application.RegisterPriceCardCommand{Registration: registration})
		return outcome, len(handoff.intents), err
	}

	catalog := &priceCardCatalogDouble{outcome: ports.PriceCardRegistered}
	outcome, hands, err := handle(catalog, nil)
	if err != nil || outcome != application.PriceCardRegistrationCurrencyNotEnabled || outcome.String() != "CURRENCY_NOT_ENABLED" {
		t.Fatalf("没启用的币种 = %s (%v)，想要 CURRENCY_NOT_ENABLED", outcome, err)
	}
	if len(catalog.registered) != 0 || hands != 0 {
		t.Fatalf("被拒的登记到了价卡册 %d 次、交了 %d 封信", len(catalog.registered), hands)
	}
	if len(enabled.asked) != 1 || enabled.asked[0] != "tenant-1/"+currency {
		t.Fatalf("问门问的是 %v，想要租户与价表的币种 %s", enabled.asked, currency)
	}

	enabled.asked = nil
	replayed := &priceCardCatalogDouble{outcome: ports.PriceCardAlreadyRegistered}
	onRegister := &registeredContentDouble{plan: registration.Plan(), found: true}
	if outcome, _, err := handle(replayed, onRegister); err != nil || outcome != application.PriceCardAlreadyOnRegister {
		t.Fatalf("同一份已入册内容的重放 = %s (%v)，想要 ALREADY_REGISTERED", outcome, err)
	}
	if len(enabled.asked) != 0 {
		t.Fatalf("重放不该问门，实问 %v", enabled.asked)
	}

	enabled.enabled[currency] = true
	if outcome, hands, err := handle(catalog, nil); err != nil || outcome != application.PriceCardRecorded || hands != 1 {
		t.Fatalf("启用之后 = %s、%d 封信 (%v)，想要 RECORDED 并交一封", outcome, hands, err)
	}

	enabled.err = errors.New("registry unavailable")
	if outcome, _, err := handle(catalog, nil); err == nil || outcome != application.PriceCardRegistrationUndecided {
		t.Fatalf("读册失败 = %s (%v)，想要未决加错误", outcome, err)
	}
}

// Covers: 价卡导入预览与登记同一道门——模板读得通、授权也过了，币种没启用就不答已校验，答 CURRENCY_NOT_ENABLED（与登记同一个词）；
// 启用之后答已校验。带问题的读法没有方案内容，不问门。
func TestAPriceCardPreviewIsNotValidatedUntilItsCurrencyIsEnabled(t *testing.T) {
	enabled := &enabledCurrenciesDouble{enabled: map[string]bool{}}
	plan := pricingPlanForPreview(t)
	validated := ports.PriceCardTemplateReading{
		TemplateVersion: "PPT-1", Accepted: true, Plan: plan.Reference(), Content: &ports.PriceCardTemplateContent{Plan: plan},
	}
	preview := func(reading ports.PriceCardTemplateReading) application.PriceCardImportPreview {
		t.Helper()
		handler, err := application.NewPreviewPriceCardImportHandler(&templateReaderDouble{reading: reading},
			matchingDirectionAuthorization(), application.WithEnabledCurrencies(enabled))
		if err != nil {
			t.Fatal(err)
		}
		result, err := handler.Handle(t.Context(), application.PreviewPriceCardImportCommand{
			Tenant: previewTenant(t), FileName: "card.xlsx", Raw: []byte("workbook bytes"),
		})
		if err != nil {
			t.Fatalf("预览：%v", err)
		}
		return result
	}

	refused := preview(validated)
	if refused.Outcome != application.PriceCardImportCurrencyNotEnabled || refused.Outcome.String() != "CURRENCY_NOT_ENABLED" {
		t.Fatalf("没启用的币种 = %s，想要 CURRENCY_NOT_ENABLED", refused.Outcome)
	}
	if len(enabled.asked) != 1 || enabled.asked[0] != "SYN-TENANT-01/CNY" {
		t.Fatalf("问门问的是 %v，想要租户与价表的币种 CNY", enabled.asked)
	}

	enabled.asked = nil
	problems := ports.PriceCardTemplateReading{TemplateVersion: "PPT-1", Accepted: true, Plan: plan.Reference(),
		Problems: []ports.PriceCardTemplateProblem{{Sheet: "tables", Row: 2, Column: "family", Code: ports.TemplateCellInvalid, Message: "x"}}}
	if got := preview(problems); got.Outcome != application.PriceCardImportHasProblems || len(enabled.asked) != 0 {
		t.Fatalf("带问题的读法 = %s、问门 %v，想要 HAS_PROBLEMS 且不问门", got.Outcome, enabled.asked)
	}

	enabled.enabled["CNY"] = true
	if got := preview(validated); got.Outcome != application.PriceCardImportValidated {
		t.Fatalf("启用之后 = %s，想要 VALIDATED", got.Outcome)
	}
}

// Covers: 金额参考序列登记装上门之后——币种没启用的新版本答 CURRENCY_NOT_ENABLED、不到登记册；启用着的照常入册。这一版已在册时
// 不问门（重放与冲突由登记册答）；费率序列不带币种，不问门。读册失败是未决加错误。
func TestANewAmountSeriesNeedsItsCurrencyEnabled(t *testing.T) {
	enabled := &enabledCurrenciesDouble{enabled: map[string]bool{}}
	amount := pssRegistration(t, "v1")
	handle := func(register *seriesRegisterDouble, versions *seriesOnRegisterDouble, registration domain.ReferenceSeriesRegistration) (application.RegisterReferenceSeriesOutcome, error) {
		deps := application.RegisterReferenceSeriesDeps{Register: register, EnabledCurrencies: enabled}
		if versions != nil {
			deps.RegisteredVersions = versions
		}
		return application.NewRegisterReferenceSeriesHandler(deps).Handle(t.Context(),
			application.RegisterReferenceSeriesCommand{Registration: registration})
	}

	register := &seriesRegisterDouble{outcome: ports.ReferenceSeriesRegistered}
	outcome, err := handle(register, &seriesOnRegisterDouble{}, amount)
	if err != nil || outcome != application.ReferenceSeriesRegistrationCurrencyNotEnabled || outcome.String() != "CURRENCY_NOT_ENABLED" {
		t.Fatalf("没启用的币种 = %s (%v)，想要 CURRENCY_NOT_ENABLED", outcome, err)
	}
	if len(register.registered) != 0 {
		t.Fatalf("被拒的登记到了登记册 %d 次", len(register.registered))
	}
	if len(enabled.asked) != 1 || enabled.asked[0] != "tenant-1/USD" {
		t.Fatalf("问门问的是 %v，想要租户与序列的币种 USD", enabled.asked)
	}

	enabled.asked = nil
	replayed := &seriesRegisterDouble{outcome: ports.ReferenceSeriesAlreadyRegistered}
	if outcome, err := handle(replayed, &seriesOnRegisterDouble{found: true}, amount); err != nil || outcome != application.ReferenceSeriesAlreadyOnRegister {
		t.Fatalf("已在册的版本 = %s (%v)，想要 ALREADY_REGISTERED", outcome, err)
	}
	if outcome, err := handle(register, &seriesOnRegisterDouble{}, seriesRegistrationFixture(t)); err != nil || outcome != application.ReferenceSeriesRecorded {
		t.Fatalf("费率序列 = %s (%v)，想要照常 RECORDED", outcome, err)
	}
	if len(enabled.asked) != 0 {
		t.Fatalf("已在册的版本与费率序列不该问门，实问 %v", enabled.asked)
	}

	if outcome, err := handle(register, &seriesOnRegisterDouble{err: errors.New("register unavailable")}, amount); err == nil ||
		outcome != application.ReferenceSeriesRegistrationUndecided {
		t.Fatalf("读不回在册版本 = %s (%v)，想要未决加错误", outcome, err)
	}

	enabled.enabled["USD"] = true
	if outcome, err := handle(register, &seriesOnRegisterDouble{}, amount); err != nil || outcome != application.ReferenceSeriesRecorded {
		t.Fatalf("启用之后 = %s (%v)，想要 RECORDED", outcome, err)
	}

	enabled.err = errors.New("registry unavailable")
	if outcome, err := handle(register, nil, amount); err == nil || outcome != application.ReferenceSeriesRegistrationUndecided {
		t.Fatalf("读册失败 = %s (%v)，想要未决加错误", outcome, err)
	}
}
