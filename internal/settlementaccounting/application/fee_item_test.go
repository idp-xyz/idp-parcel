package application_test

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// cataloguedFeeItems 是费用项目目录的替身：列出的编码在目录里，别的不在。
type cataloguedFeeItems []string

func (items cataloguedFeeItems) FeeItemCatalogued(_ context.Context, _ domain.TenantID, feeItem domain.FeeItemReference) (bool, error) {
	return slices.Contains(items, feeItem.String()), nil
}

type feeItemRegisterDouble struct {
	effect ports.CatalogueRegistrationEffect
	saved  []domain.FeeItemRegistration
	at     time.Time
}

func (register *feeItemRegisterDouble) SaveFeeItem(
	_ context.Context, _ domain.TenantID, registration domain.FeeItemRegistration, at time.Time,
) (ports.CatalogueRegistrationEffect, error) {
	register.saved = append(register.saved, registration)
	register.at = at
	return register.effect, nil
}

var feeItemAt = time.Date(2026, 12, 18, 3, 0, 0, 0, time.UTC)

// Covers: 费用项目目录登记——册的落点原样交回、时刻取时钟；缺租户在碰册之前拒。
func TestRegisteringAFeeItemPassesTheCatalogueAnswerThrough(t *testing.T) {
	if _, err := application.NewRegisterFeeItemHandler(nil, fixedClock{at: feeItemAt}); !errors.Is(err, application.ErrNilDependency) {
		t.Fatalf("缺目录 err = %v", err)
	}
	register := &feeItemRegisterDouble{effect: ports.CatalogueRegistered}
	handler, err := application.NewRegisterFeeItemHandler(register, fixedClock{at: feeItemAt})
	if err != nil {
		t.Fatal(err)
	}
	registration, err := domain.NewFeeItemRegistration(
		mustAccountValue(t, domain.NewFeeItemReference, "SYN-FEE-FREIGHT"), mustAccountValue(t, domain.NewFeeItemName, "运费"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := handler.RegisterFeeItem(t.Context(), domain.TenantID{}, registration); !errors.Is(err, domain.ErrBlankValue) || len(register.saved) != 0 {
		t.Fatalf("缺租户 err = %v、碰册 %d 次", err, len(register.saved))
	}
	effect, err := handler.RegisterFeeItem(t.Context(), mustAccountValue(t, domain.NewTenantID, "SYN-T1"), registration)
	if err != nil || effect != ports.CatalogueRegistered || !register.at.Equal(feeItemAt) {
		t.Fatalf("effect = %d err = %v at = %v", effect, err, register.at)
	}
}

// Covers: 照着的已不是最新一版时不收，说清是刚有人登了还是刚有人改了名。
func TestALateFeeItemRegistrationIsRefusedInWords(t *testing.T) {
	registration, err := domain.NewFeeItemRegistration(
		mustAccountValue(t, domain.NewFeeItemReference, "SYN-FEE-FREIGHT"), mustAccountValue(t, domain.NewFeeItemName, "运费"))
	if err != nil {
		t.Fatal(err)
	}
	handler, err := application.NewRegisterFeeItemHandler(&feeItemRegisterDouble{effect: ports.CatalogueConflict}, fixedClock{at: feeItemAt})
	if err != nil {
		t.Fatal(err)
	}
	for revision, want := range []string{"SYN-FEE-FREIGHT 刚有人登了；没有动它", "SYN-FEE-FREIGHT 的名称刚有人改过；没有动它，关上再打开，照现在的改"} {
		seen, err := domain.NewSeenRevision(revision)
		if err != nil {
			t.Fatal(err)
		}
		var stale *application.StaleRegistrationError
		if _, err := handler.RegisterFeeItem(t.Context(), mustAccountValue(t, domain.NewTenantID, "SYN-T1"), registration.Seeing(seen)); !errors.As(err, &stale) || stale.Error() != want {
			t.Fatalf("照着第 %d 版 err = %v", revision, err)
		}
	}
}

// Covers: 引用费用项目的参数册只收目录里有的编码——不在目录里答 FeeItemNotCataloguedError（说出是哪个编码），册一次都不碰；
// BUY 触发没登费用项目的那一版不问目录。
func TestRegistersReferringToAFeeItemRefuseCodesOutsideTheCatalogue(t *testing.T) {
	tenant := mustAccountValue(t, domain.NewTenantID, "SYN-T1")
	stray := mustAccountValue(t, domain.NewFeeItemReference, "SYN-FEE-FRIEGHT")
	assertUncatalogued := func(t *testing.T, err error) {
		t.Helper()
		var missing *application.FeeItemNotCataloguedError
		if !errors.As(err, &missing) || missing.FeeItem() != "SYN-FEE-FRIEGHT" {
			t.Fatalf("想要目录里没有 SYN-FEE-FRIEGHT，得到 %v", err)
		}
	}

	t.Run("费用项目映射", func(t *testing.T) {
		register := &feeItemMappingRegisterDouble{effect: ports.CatalogueRegistered}
		handler, err := application.NewRegisterFeeItemMappingHandler(register, cataloguedFeeItems{"SYN-FEE-FREIGHT"}, &parameterHandoffDouble{}, fixedClock{at: feeItemAt})
		if err != nil {
			t.Fatal(err)
		}
		mapping, err := domain.NewFeeItemMapping(
			mustAccountValue(t, domain.NewPricingChargeCode, "BASE_FREIGHT"), stray,
			mustAccountValue(t, domain.NewFeeItemMappingBasisReference, "SYN-CLAUSE-1"))
		if err != nil {
			t.Fatal(err)
		}
		_, err = handler.RegisterFeeItemMapping(t.Context(), tenant, mapping)
		assertUncatalogued(t, err)
		if register.calls != 0 {
			t.Fatalf("目录里没有却碰了映射册 %d 次", register.calls)
		}
	})

	t.Run("分摊规则", func(t *testing.T) {
		book := &feeItemRuleBook{}
		handler, err := application.NewRegisterAllocationFeeItemRuleHandler(book, cataloguedFeeItems{}, &recordingRederiveRequests{}, fixedClock{at: feeItemAt})
		if err != nil {
			t.Fatal(err)
		}
		rule := mustAccountValue(t, domain.NewAllocationRuleVersionReference, "SYN-ALLOC-RULE-01@1")
		_, err = handler.Register(t.Context(), tenant, stray.String(), rule)
		assertUncatalogued(t, err)
		if len(book.saved) != 0 {
			t.Fatalf("目录里没有却落了分摊规则：%v", book.saved)
		}
	})

	t.Run("BUY 触发", func(t *testing.T) {
		triggers := &buyTriggerRegisterDouble{effect: ports.CatalogueRegistered}
		handler, err := application.NewRegisterBuyEvaluationTriggerHandler(triggers, cataloguedFeeItems{}, &parameterHandoffDouble{}, fixedClock{at: feeItemAt})
		if err != nil {
			t.Fatal(err)
		}
		bare, err := domain.NewBuyEvaluationTriggerRegistration(
			mustAccountValue(t, domain.NewOccurrenceReasonReference, "ACTUAL_FULFILLMENT"), domain.BuyEvaluationTriggerOnOccurrenceFormed)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := handler.RegisterBuyEvaluationTrigger(t.Context(), tenant, bare); err != nil || triggers.calls != 1 {
			t.Fatalf("没登费用项目的一版不该问目录：err = %v calls = %d", err, triggers.calls)
		}
		revised, err := bare.WithFeeItem(stray)
		if err != nil {
			t.Fatal(err)
		}
		_, err = handler.RegisterBuyEvaluationTrigger(t.Context(), tenant, revised)
		assertUncatalogued(t, err)
		if triggers.calls != 1 {
			t.Fatalf("目录里没有却碰了触发册：calls = %d", triggers.calls)
		}
	})
}

type buyTriggerRegisterDouble struct {
	effect ports.CatalogueRegistrationEffect
	calls  int
}

func (register *buyTriggerRegisterDouble) SaveBuyEvaluationTrigger(
	context.Context, domain.TenantID, domain.BuyEvaluationTriggerRegistration, time.Time,
) (ports.CatalogueRegistrationEffect, error) {
	register.calls++
	return register.effect, nil
}

// Covers: 人工登记的调整成本记在目录里没有的费用项目上——答未受理、说出是哪个编码，一笔都不落。
func TestAManualCostOnAnUncataloguedFeeItemIsNotAccepted(t *testing.T) {
	fixture := newCostAdjustmentFixture(t)
	command := fixture.command("SYN-ADJ-STRAY")
	command.FeeItem = "SYN-FEE-RESIDENTAIL"
	result, err := fixture.handler.Register(context.Background(), command)
	if err != nil {
		t.Fatal(err)
	}
	if result.Outcome() != application.SupplierCostAdjustmentNotAccepted || !strings.Contains(result.Refusal(), "SYN-FEE-RESIDENTAIL") {
		t.Fatalf("outcome = %s refusal = %q", result.Outcome(), result.Refusal())
	}
	if len(fixture.store.stored) != 0 {
		t.Fatalf("未受理却落了：%d 笔", len(fixture.store.stored))
	}
}

type cataloguedPricingCodes []string

func (codes cataloguedPricingCodes) PricingChargeCodeCatalogued(_ context.Context, _ domain.TenantID, code domain.PricingChargeCode) (bool, error) {
	return slices.Contains(codes, code.String()), nil
}

// Covers: 映射装上计价费用代码目录这道门之后，计价那一头不在目录里答 PricingChargeCodeNotCataloguedError（说出是哪个码），
// 映射册一次都不碰；码在目录里照常登记。
func TestAFeeItemMappingOnlyPointsAtACataloguedPricingChargeCode(t *testing.T) {
	tenant := mustAccountValue(t, domain.NewTenantID, "SYN-T1")
	register := &feeItemMappingRegisterDouble{effect: ports.CatalogueRegistered}
	handler, err := application.NewRegisterFeeItemMappingHandler(register, cataloguedFeeItems{"SYN-FEE-FREIGHT"}, &parameterHandoffDouble{}, fixedClock{at: feeItemAt})
	if err != nil {
		t.Fatal(err)
	}
	handler.RequireCataloguedChargeCodes(cataloguedPricingCodes{"BASE_FREIGHT"})
	mapping := func(code string) domain.FeeItemMapping {
		t.Helper()
		mapped, err := domain.NewFeeItemMapping(mustAccountValue(t, domain.NewPricingChargeCode, code),
			mustAccountValue(t, domain.NewFeeItemReference, "SYN-FEE-FREIGHT"),
			mustAccountValue(t, domain.NewFeeItemMappingBasisReference, "SYN-CLAUSE-1"))
		if err != nil {
			t.Fatal(err)
		}
		return mapped
	}
	_, err = handler.RegisterFeeItemMapping(t.Context(), tenant, mapping("BASE_FRIEGHT"))
	var missing *application.PricingChargeCodeNotCataloguedError
	if !errors.As(err, &missing) || missing.ChargeCode() != "BASE_FRIEGHT" || register.calls != 0 {
		t.Fatalf("目录里没有的码 = %v，碰了映射册 %d 次", err, register.calls)
	}
	if effect, err := handler.RegisterFeeItemMapping(t.Context(), tenant, mapping("BASE_FREIGHT")); err != nil || effect != ports.CatalogueRegistered {
		t.Fatalf("目录里有的码 = %v (%v)", effect, err)
	}
}
