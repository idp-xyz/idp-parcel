package domain_test

import (
	"errors"
	"reflect"
	"sort"
	"strings"
	"testing"

	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
)

func TestAChargeCodeRegistrationNeedsACodeAndAName(t *testing.T) {
	code := mustValue(t, domain.NewChargeCode, "FUEL_SURCHARGE")
	name, err := domain.NewChargeCodeName("  燃油附加费 ")
	if err != nil {
		t.Fatal(err)
	}
	registration, err := domain.NewChargeCodeRegistration(code, name)
	if err != nil {
		t.Fatal(err)
	}
	if registration.Code().String() != "FUEL_SURCHARGE" || registration.Name().String() != "燃油附加费" {
		t.Fatalf("registration = %s %q", registration.Code(), registration.Name())
	}
	if _, err := domain.NewChargeCodeName("   "); !errors.Is(err, domain.ErrInvalidChargeCodeName) {
		t.Fatalf("blank name = %v", err)
	}
	if _, err := domain.NewChargeCodeName(strings.Repeat("费", 41)); !errors.Is(err, domain.ErrInvalidChargeCodeName) {
		t.Fatalf("long name = %v", err)
	}
	if _, err := domain.NewChargeCodeRegistration(domain.ChargeCode{}, name); !errors.Is(err, domain.ErrInvalidChargeCode) {
		t.Fatalf("zero code = %v", err)
	}
}

// 引擎自己出的最低、最高收费两行不由卡声明，目录里每个租户都算有。
func TestTheBuiltInChargeCodesAreTheTotalBoundLines(t *testing.T) {
	if !domain.IsBuiltInChargeCode("MINIMUM_CHARGE") || !domain.IsBuiltInChargeCode("MAXIMUM_CHARGE") {
		t.Fatal("total bound codes must be built in")
	}
	if domain.IsBuiltInChargeCode("BASE_FREIGHT") {
		t.Fatal("base freight is declared by cards, not built in")
	}
}

// 卡上用到的码一处不漏：基础运费、固定费、附加费、依赖的被依赖码与点名的码。
func TestAPlanListsEveryChargeCodeItUses(t *testing.T) {
	plan := dependencyPlanWith(t,
		[]domain.FixedChargeRule{fixedRule(t, "handling", domain.ChargeEffectAdd, "10", 1)},
		[]domain.ChargeDependency{listedChargesBasis(t, "fuel", "FUEL_PCT", "RULE_HANDLING")},
		percentRule(t, "fuel", "FUEL_PCT", "48", "10", "fuel"),
	)
	want := []string{"FUEL_PCT", plan.BaseChargeCode().String(), "RULE_HANDLING"}
	sort.Strings(want)
	if got := plan.ChargeCodes(); !reflect.DeepEqual(got, want) {
		t.Fatalf("codes = %v, want %v", got, want)
	}
}

// 结算要映射的码比目录核对多出总额上下限补的内置码，只多声明了的那一端；不声明上下限的卡两份一样。
func TestASettledPlanAddsTheBuiltInCodeOfEachDeclaredBound(t *testing.T) {
	floored := boundedPlan(t, "5", "")
	want := append(floored.ChargeCodes(), "MINIMUM_CHARGE")
	sort.Strings(want)
	if got := floored.SettledChargeCodes(); !reflect.DeepEqual(got, want) {
		t.Fatalf("只声明下限 = %v，想要 %v", got, want)
	}
	both := boundedPlan(t, "5", "50")
	want = append(both.ChargeCodes(), "MAXIMUM_CHARGE", "MINIMUM_CHARGE")
	sort.Strings(want)
	if got := both.SettledChargeCodes(); !reflect.DeepEqual(got, want) {
		t.Fatalf("两端都声明 = %v，想要 %v", got, want)
	}
	plain := dependencyPlanWith(t,
		[]domain.FixedChargeRule{fixedRule(t, "handling", domain.ChargeEffectAdd, "10", 1)},
		nil,
	)
	if got := plain.SettledChargeCodes(); !reflect.DeepEqual(got, plain.ChargeCodes()) {
		t.Fatalf("不声明上下限 = %v，想要 %v", got, plain.ChargeCodes())
	}
}

func TestAWarehousePlanListsItsRuleCodesOnce(t *testing.T) {
	plan := domain.WarehousePlan{Rules: []domain.WarehouseChargeRule{{Code: "STORAGE_PIECE"}, {Code: "INBOUND_PIECE"}, {Code: "STORAGE_PIECE"}}}
	if got := plan.ChargeCodes(); !reflect.DeepEqual(got, []string{"INBOUND_PIECE", "STORAGE_PIECE"}) {
		t.Fatalf("codes = %v", got)
	}
}
