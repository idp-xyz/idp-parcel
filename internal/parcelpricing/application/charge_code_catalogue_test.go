package application_test

import (
	"context"
	"reflect"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelpricing/application"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
)

// 本文件证计价费用代码只在目录一处定义：目录登记与列出，价卡登记、价卡导入预览与仓储计费方案登记都只收目录里有的码。
// 生产装配有没有把门装上，另由 cmd/parcel-api 与 cmd/parcel-pricing-register 的真库用例证。证据只记 `S`。

// chargeCodeCatalogueDouble 是代码目录的替身：catalogued 里的码在册，saved 记下每次登记。
type chargeCodeCatalogueDouble struct {
	catalogued map[string]string
	saved      []domain.ChargeCodeRegistration
	asked      [][]string
	// raced 为真时答照着的已不是最新一版。
	raced bool
}

func (double *chargeCodeCatalogueDouble) SaveChargeCode(_ context.Context, _ domain.TenantID, registration domain.ChargeCodeRegistration, _ time.Time) (ports.ChargeCodeSaveOutcome, error) {
	if double.raced {
		return ports.ChargeCodeConflict, nil
	}
	if double.catalogued[registration.Code().String()] == registration.Name().String() {
		return ports.ChargeCodeReplayed, nil
	}
	double.saved = append(double.saved, registration)
	if double.catalogued == nil {
		double.catalogued = map[string]string{}
	}
	double.catalogued[registration.Code().String()] = registration.Name().String()
	return ports.ChargeCodeRegistered, nil
}

func (double *chargeCodeCatalogueDouble) UncataloguedChargeCodes(_ context.Context, _ domain.TenantID, codes []string) ([]string, error) {
	double.asked = append(double.asked, append([]string(nil), codes...))
	var missing []string
	for _, code := range codes {
		if _, ok := double.catalogued[code]; !ok {
			missing = append(missing, code)
		}
	}
	return missing, nil
}

func (double *chargeCodeCatalogueDouble) ListChargeCodes(context.Context, domain.TenantID) ([]ports.ChargeCodeEntry, error) {
	entries := []ports.ChargeCodeEntry{}
	for code, name := range double.catalogued {
		entries = append(entries, ports.ChargeCodeEntry{Code: code, Name: name, Revision: 1})
	}
	return entries, nil
}

// chargeCodeUsageDouble 是在用数读口的替身：交回给定的那一份，记下问的时刻。
type chargeCodeUsageDouble struct {
	usage map[string]ports.ChargeCodeUsage
	asked []time.Time
}

func (double *chargeCodeUsageDouble) ChargeCodeUsage(_ context.Context, _ domain.TenantID, at time.Time) (map[string]ports.ChargeCodeUsage, error) {
	double.asked = append(double.asked, at)
	return double.usage, nil
}

func TestTheChargeCodeCatalogueRegistersARenameAsARevisionAndRefusesMalformedInput(t *testing.T) {
	catalogue := &chargeCodeCatalogueDouble{}
	handler, err := application.NewRegisterChargeCodeHandler(catalogue, fixedClock{at: time.Date(2026, 12, 18, 8, 0, 0, 0, time.UTC)})
	if err != nil {
		t.Fatal(err)
	}
	register := func(code, name string) application.RegisterChargeCodeResult {
		t.Helper()
		result, err := handler.Handle(t.Context(), application.RegisterChargeCodeCommand{Tenant: previewTenant(t), Code: code, Name: name})
		if err != nil {
			t.Fatal(err)
		}
		return result
	}
	if got := register("PEAK_SURCHARGE", "旺季附加费"); got.Outcome != application.ChargeCodeRecorded {
		t.Fatalf("新代码 = %+v", got)
	}
	if got := register("PEAK_SURCHARGE", "旺季附加费"); got.Outcome != application.ChargeCodeAlreadyRecorded {
		t.Fatalf("同名再登 = %+v", got)
	}
	if got := register("PEAK_SURCHARGE", "旺季燃油附加费"); got.Outcome != application.ChargeCodeRecorded || len(catalogue.saved) != 2 {
		t.Fatalf("改名 = %+v，登了 %d 次", got, len(catalogue.saved))
	}
	if got := register("peak surcharge", "旺季附加费"); got.Outcome != application.ChargeCodeNotAccepted || got.Field != "chargeCode" {
		t.Fatalf("小写代码 = %+v", got)
	}
	if got := register("PEAK_SURCHARGE", " "); got.Outcome != application.ChargeCodeNotAccepted || got.Field != "name" {
		t.Fatalf("空名称 = %+v", got)
	}
}

// Covers: 照着的已不是最新一版时不收，说清是刚有人登了还是刚有人改了名；版次不成形的未受理。
func TestALateChargeCodeRegistrationIsRefusedInWords(t *testing.T) {
	handler, err := application.NewRegisterChargeCodeHandler(&chargeCodeCatalogueDouble{raced: true}, fixedClock{at: time.Date(2026, 12, 18, 8, 0, 0, 0, time.UTC)})
	if err != nil {
		t.Fatal(err)
	}
	register := func(seen int) application.RegisterChargeCodeResult {
		t.Helper()
		result, err := handler.Handle(t.Context(), application.RegisterChargeCodeCommand{Tenant: previewTenant(t), Code: "PEAK_SURCHARGE", Name: "旺季附加费", SeenRevision: &seen})
		if err != nil {
			t.Fatal(err)
		}
		return result
	}
	for seen, want := range []string{"PEAK_SURCHARGE 刚有人登了；没有动它", "PEAK_SURCHARGE 的名称刚有人改过；没有动它，关上再打开，照现在的改"} {
		if got := register(seen); got.Outcome != application.ChargeCodeRevisedSince || got.Cause != want {
			t.Fatalf("照着第 %d 版 = %+v", seen, got)
		}
	}
	if got := register(-1); got.Outcome != application.ChargeCodeNotAccepted || got.Field != "seenRevision" {
		t.Fatalf("负的版次 = %+v", got)
	}
}

// 内置的最低、最高收费两码没登过也列，名称取产品的叫法；登过的照登的名称。每个码带上此刻的在用数，没登过的内置码也带。
func TestTheChargeCodeListShowsBuiltInCodesEvenWhenNotRegistered(t *testing.T) {
	catalogue := &chargeCodeCatalogueDouble{catalogued: map[string]string{"BASE_FREIGHT": "基础运费", "MINIMUM_CHARGE": "保底运费"}}
	usage := &chargeCodeUsageDouble{usage: map[string]ports.ChargeCodeUsage{
		"BASE_FREIGHT":   {PriceCards: 2},
		"MAXIMUM_CHARGE": {PriceCards: 1},
	}}
	now := time.Date(2026, 12, 18, 8, 0, 0, 0, time.UTC)
	handler, err := application.NewListChargeCodesHandler(catalogue, usage, fixedClock{at: now})
	if err != nil {
		t.Fatal(err)
	}
	listings, err := handler.Handle(t.Context(), previewTenant(t))
	if err != nil {
		t.Fatal(err)
	}
	type row struct {
		Code, Name string
		BuiltIn    bool
		Cards      int
	}
	var got []row
	for _, listing := range listings {
		got = append(got, row{listing.Code, listing.Name, listing.BuiltIn, listing.InUse.PriceCards})
	}
	want := []row{{"BASE_FREIGHT", "基础运费", false, 2}, {"MAXIMUM_CHARGE", "最高收费", true, 1}, {"MINIMUM_CHARGE", "保底运费", true, 0}}
	if len(usage.asked) != 1 || !usage.asked[0].Equal(now) {
		t.Fatalf("在用数按 %v 问，想要此刻 %v", usage.asked, now)
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("目录 = %+v，想要 %+v", got, want)
	}
}

// Covers: 价卡登记装上代码目录之后——卡上有目录里没有的码即答 CHARGE_CODE_NOT_CATALOGUED，不到价卡册；码都登了照常入册。
// 同一份已入册内容的重放不问目录。
func TestANewPriceCardOnlyUsesCataloguedChargeCodes(t *testing.T) {
	registration := registrationFixture(t)
	catalogue := &chargeCodeCatalogueDouble{catalogued: map[string]string{}}
	handle := func(catalog *priceCardCatalogDouble, registered ports.PriceCardVersionLoader) application.RegisterPriceCardOutcome {
		t.Helper()
		deps := registerDeps(catalog, &pricingParameterDouble{}, false, nil)
		deps.ChargeCodes, deps.RegisteredContent = catalogue, registered
		outcome, err := application.NewRegisterPriceCardHandler(deps).Handle(t.Context(), application.RegisterPriceCardCommand{Registration: registration})
		if err != nil {
			t.Fatal(err)
		}
		return outcome
	}
	catalog := &priceCardCatalogDouble{outcome: ports.PriceCardRegistered}
	if outcome := handle(catalog, nil); outcome != application.PriceCardRegistrationChargeCodeNotCatalogued || outcome.String() != "CHARGE_CODE_NOT_CATALOGUED" {
		t.Fatalf("码没登 = %s", outcome)
	}
	if len(catalog.registered) != 0 {
		t.Fatalf("被拒的登记到了价卡册 %d 次", len(catalog.registered))
	}
	if want := registration.Plan().ChargeCodes(); len(catalogue.asked) != 1 || !reflect.DeepEqual(catalogue.asked[0], want) {
		t.Fatalf("问目录问的是 %v，想要卡上的码 %v", catalogue.asked, want)
	}

	catalogue.asked = nil
	replayed := &priceCardCatalogDouble{outcome: ports.PriceCardAlreadyRegistered}
	if outcome := handle(replayed, &registeredContentDouble{plan: registration.Plan(), found: true}); outcome != application.PriceCardAlreadyOnRegister || len(catalogue.asked) != 0 {
		t.Fatalf("重放 = %s，问目录 %v", outcome, catalogue.asked)
	}

	for _, code := range registration.Plan().ChargeCodes() {
		catalogue.catalogued[code] = code
	}
	if outcome := handle(catalog, nil); outcome != application.PriceCardRecorded {
		t.Fatalf("码都登了 = %s", outcome)
	}
}

// Covers: 价卡导入预览与登记同一道门，并点名目录里没有的是哪几个码。
func TestAPriceCardPreviewNamesTheChargeCodesMissingFromTheCatalogue(t *testing.T) {
	plan := pricingPlanForPreview(t)
	reading := ports.PriceCardTemplateReading{
		TemplateVersion: "PPT-1", Accepted: true, Plan: plan.Reference(), Content: &ports.PriceCardTemplateContent{Plan: plan},
	}
	catalogue := &chargeCodeCatalogueDouble{catalogued: map[string]string{}}
	handler, err := application.NewPreviewPriceCardImportHandler(&templateReaderDouble{reading: reading},
		matchingDirectionAuthorization(), application.WithChargeCodeCatalogue(catalogue))
	if err != nil {
		t.Fatal(err)
	}
	preview := func() application.PriceCardImportPreview {
		result, err := handler.Handle(t.Context(), application.PreviewPriceCardImportCommand{Tenant: previewTenant(t), FileName: "card.xlsx", Raw: []byte("workbook bytes")})
		if err != nil {
			t.Fatal(err)
		}
		return result
	}
	refused := preview()
	if refused.Outcome != application.PriceCardImportChargeCodeNotCatalogued || !reflect.DeepEqual(refused.UncataloguedChargeCodes, plan.ChargeCodes()) {
		t.Fatalf("预览 = %s %v，想要点名 %v", refused.Outcome, refused.UncataloguedChargeCodes, plan.ChargeCodes())
	}
	for _, code := range plan.ChargeCodes() {
		catalogue.catalogued[code] = code
	}
	if got := preview(); got.Outcome != application.PriceCardImportValidated || got.UncataloguedChargeCodes != nil {
		t.Fatalf("码都登了 = %s %v", got.Outcome, got.UncataloguedChargeCodes)
	}
}

// warehousePlanStoreDouble 只记登了几次，读方案一律答没有。
type warehousePlanStoreDouble struct{ saved int }

func (double *warehousePlanStoreDouble) LoadPlan(context.Context, string, string, string) (domain.WarehousePlan, bool, error) {
	return domain.WarehousePlan{}, false, nil
}
func (double *warehousePlanStoreDouble) SavePlan(context.Context, string, domain.WarehousePlan) error {
	double.saved++
	return nil
}
func (double *warehousePlanStoreDouble) SelectPlan(context.Context, string, string, time.Time) (domain.WarehousePlan, bool, error) {
	return domain.WarehousePlan{}, false, nil
}
func (double *warehousePlanStoreDouble) SaveEvaluation(context.Context, string, string, string, int, string, domain.WarehouseEvaluation) error {
	return nil
}

// Covers: 仓储计费方案登记装上代码目录之后，方案上有目录里没有的码答 CHARGE_CODE_NOT_CATALOGUED、不入册。
func TestAWarehousePlanOnlyUsesCataloguedChargeCodes(t *testing.T) {
	plan := domain.WarehousePlan{
		ID: "SYN-WH-PLAN", Version: "1", Scope: "SYN-WH-SCOPE", Currency: "CNY", DeclaredValue: "REFUSE", EffectiveFrom: time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC),
		Groups: []domain.WarehouseChargeGroup{{Name: "INBOUND", Kind: "INBOUND_HANDLING", Level: "OCCURRENCE", OnMiss: "PENDING"}},
		Rules: []domain.WarehouseChargeRule{{Code: "INBOUND_PIECE", Kind: "INBOUND_HANDLING", Level: "OCCURRENCE", Group: "INBOUND", Priority: 1,
			Method: "CHARGE", Unit: "PIECE", UnitQuantity: "1", UnitPrice: 100, Rounding: "EXACT"}},
	}
	if _, issue := domain.NewWarehousePlan(plan); issue != "" {
		t.Fatalf("合成方案立不起来：%s", issue)
	}
	store := &warehousePlanStoreDouble{}
	catalogue := &chargeCodeCatalogueDouble{catalogued: map[string]string{}}
	handler := application.NewWarehousePlanHandler(store, true, nil).RequireCataloguedChargeCodes(catalogue)
	outcome, err := handler.Register(t.Context(), "SYN-TENANT-01", plan)
	if err != nil || outcome != application.WarehousePlanChargeCodeNotCatalogued || store.saved != 0 {
		t.Fatalf("码没登 = %s (%v)，登了 %d 次", outcome, err, store.saved)
	}
	catalogue.catalogued["INBOUND_PIECE"] = "入库操作费"
	if outcome, err := handler.Register(t.Context(), "SYN-TENANT-01", plan); err != nil || outcome != application.WarehousePlanRecorded || store.saved != 1 {
		t.Fatalf("码登了 = %s (%v)，登了 %d 次", outcome, err, store.saved)
	}
}
