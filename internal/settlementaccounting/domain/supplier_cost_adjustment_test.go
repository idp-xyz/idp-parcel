package domain_test

import (
	"errors"
	"fmt"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

var adjustmentRegisteredAt = time.Date(2026, 12, 2, 9, 0, 0, 0, time.UTC)

func adjustmentSpec(t *testing.T) domain.SupplierCostAdjustmentSpec {
	t.Helper()
	must := func(err error) {
		if err != nil {
			t.Fatal(err)
		}
	}
	var spec domain.SupplierCostAdjustmentSpec
	var err error
	spec.Version, err = domain.NewSupplierCostVersionID("ADJ/SYN-ADJ-1")
	must(err)
	spec.Supplier, err = domain.NewSupplierPartyReference("SYN-PARTY-CARRIER")
	must(err)
	parcel, err := domain.NewParcelReference("SYN-PARCEL-1")
	must(err)
	spec.Parcels = []domain.ParcelReference{parcel}
	spec.FeeItem, err = domain.NewFeeItemReference("SYN-FEE-RESIDENTIAL")
	must(err)
	spec.Currency, err = domain.NewCurrencyCode("USD")
	must(err)
	spec.Kind, spec.AmountMinor = domain.SurchargeAdjustment, 550
	spec.Basis, spec.Original, spec.EnteredBy = " residential delivery surcharge ", "SYN-CARRIER-NOTICE-1", "OPERATOR/SYN-CLERK"
	spec.RegisteredAt = adjustmentRegisteredAt
	return spec
}

// Covers: dox/contexts/settlement-accounting.md「供应商成本」——承运商调整成本登记的形状门：版本带 ADJ/ 前缀与名字；供应商、
// 包裹、费用项目、种类、币种、正的金额、承运商的理由、原件与登记的人一格都不能缺，没有默认；金额不收零与负数。
func TestASupplierCostAdjustmentIsRegisteredOnlyWithItsWholeContent(t *testing.T) {
	adjustment, err := domain.RegisterSupplierCostAdjustment(adjustmentSpec(t))
	if err != nil {
		t.Fatalf("成立的调整成本被拒：%v", err)
	}
	currency, amount := adjustment.Amount()
	if adjustment.Version().String() != "ADJ/SYN-ADJ-1" || adjustment.Kind().String() != "SURCHARGE" || currency.String() != "USD" || amount != 550 ||
		adjustment.Basis() != "residential delivery surcharge" || len(adjustment.Parcels()) != 1 || adjustment.Parcels()[0].String() != "SYN-PARCEL-1" {
		t.Fatalf("调整成本 = %+v", adjustment)
	}
	if _, withdrawn := adjustment.Withdrawal(); withdrawn {
		t.Fatal("刚登的调整成本带着撤下")
	}

	for name, reshape := range map[string]func(*domain.SupplierCostAdjustmentSpec){
		"version without the prefix": func(spec *domain.SupplierCostAdjustmentSpec) {
			spec.Version, _ = domain.NewSupplierCostVersionID("SYN-ADJ-1")
		},
		"prefix without a name": func(spec *domain.SupplierCostAdjustmentSpec) {
			spec.Version, _ = domain.NewSupplierCostVersionID("ADJ/ ")
		},
		"no supplier":        func(spec *domain.SupplierCostAdjustmentSpec) { spec.Supplier = domain.SupplierPartyReference{} },
		"no parcel":          func(spec *domain.SupplierCostAdjustmentSpec) { spec.Parcels = nil },
		"blank parcel":       func(spec *domain.SupplierCostAdjustmentSpec) { spec.Parcels = []domain.ParcelReference{{}} },
		"two parcels":        func(spec *domain.SupplierCostAdjustmentSpec) { spec.Parcels = manualCostParcels(t, 2) },
		"a declaration":      func(spec *domain.SupplierCostAdjustmentSpec) { spec.Declaration = "SYN-DU-1" },
		"an incurred time":   func(spec *domain.SupplierCostAdjustmentSpec) { spec.IncurredAt = adjustmentRegisteredAt },
		"no fee item":        func(spec *domain.SupplierCostAdjustmentSpec) { spec.FeeItem = domain.FeeItemReference{} },
		"no kind":            func(spec *domain.SupplierCostAdjustmentSpec) { spec.Kind = domain.SupplierCostAdjustmentKindInvalid },
		"no currency":        func(spec *domain.SupplierCostAdjustmentSpec) { spec.Currency = domain.CurrencyCode{} },
		"zero amount":        func(spec *domain.SupplierCostAdjustmentSpec) { spec.AmountMinor = 0 },
		"negative amount":    func(spec *domain.SupplierCostAdjustmentSpec) { spec.AmountMinor = -1 },
		"no basis":           func(spec *domain.SupplierCostAdjustmentSpec) { spec.Basis = "  " },
		"no original":        func(spec *domain.SupplierCostAdjustmentSpec) { spec.Original = "" },
		"no operator":        func(spec *domain.SupplierCostAdjustmentSpec) { spec.EnteredBy = "" },
		"no registered time": func(spec *domain.SupplierCostAdjustmentSpec) { spec.RegisteredAt = time.Time{} },
	} {
		spec := adjustmentSpec(t)
		reshape(&spec)
		if _, err := domain.RegisterSupplierCostAdjustment(spec); !errors.Is(err, domain.ErrInvalidSupplierCostAdjustment) {
			t.Errorf("%s: err = %v, want ErrInvalidSupplierCostAdjustment", name, err)
		}
	}
	if _, err := domain.SupplierCostAdjustmentKindFromName("REFUND"); !errors.Is(err, domain.ErrUnknownSupplierCostAdjustmentKind) {
		t.Fatalf("集合之外的种类词：%v", err)
	}
}

// Covers: 调整成本交给账单逐行匹配的形状——版本、供应商、费用项目与金额原样带过去，原币即结算币；它标明自己出自调整成本；
// 撤下之后带失效标记。撤下只落一次，必带原因与撤的人。同一标识同内容是同一次登记，登记的人与时刻不比；金额或包裹不同就不是。
func TestASupplierCostAdjustmentMatchesBillsAsAnExpectedCostUntilItIsWithdrawn(t *testing.T) {
	adjustment, err := domain.RegisterSupplierCostAdjustment(adjustmentSpec(t))
	if err != nil {
		t.Fatal(err)
	}
	cost := adjustment.AsExpectedCost()
	supplier, recorded := cost.Supplier()
	settlementCurrency, settlementMinor := cost.SettlementAmount()
	originalCurrency, originalMinor := cost.OriginalAmount()
	if cost.Version() != adjustment.Version() || !recorded || supplier.String() != "SYN-PARTY-CARRIER" || cost.FeeItem().String() != "SYN-FEE-RESIDENTIAL" ||
		settlementCurrency.String() != "USD" || settlementMinor != 550 || originalCurrency != settlementCurrency || originalMinor != 550 ||
		!cost.FromAdjustment() || cost.Withdrawn() {
		t.Fatalf("交给匹配的预期成本 = %+v", cost)
	}

	for name, attempt := range map[string]func() error{
		"no reason": func() error {
			_, err := adjustment.Withdraw(" ", "OPERATOR/SYN-CLERK", adjustmentRegisteredAt)
			return err
		},
		"no operator": func() error {
			_, err := adjustment.Withdraw("SYN-WRONG-PARCEL", "", adjustmentRegisteredAt)
			return err
		},
		"no time": func() error {
			_, err := adjustment.Withdraw("SYN-WRONG-PARCEL", "OPERATOR/SYN-CLERK", time.Time{})
			return err
		},
	} {
		if err := attempt(); !errors.Is(err, domain.ErrInvalidSupplierCostAdjustment) {
			t.Errorf("%s: err = %v, want ErrInvalidSupplierCostAdjustment", name, err)
		}
	}
	withdrawn, err := adjustment.Withdraw("SYN-WRONG-PARCEL", "OPERATOR/SYN-CLERK", adjustmentRegisteredAt.Add(time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	withdrawal, has := withdrawn.Withdrawal()
	if !has || withdrawal.Reason != "SYN-WRONG-PARCEL" || !withdrawn.AsExpectedCost().Withdrawn() {
		t.Fatalf("撤下之后 = %+v", withdrawal)
	}
	if _, err := withdrawn.Withdraw("SYN-AGAIN", "OPERATOR/SYN-CLERK", adjustmentRegisteredAt.Add(2*time.Hour)); !errors.Is(err, domain.ErrSupplierCostAdjustmentWithdrawn) {
		t.Fatalf("撤第二次：%v", err)
	}

	replayed := adjustmentSpec(t)
	replayed.EnteredBy, replayed.RegisteredAt = "OPERATOR/SYN-OTHER", adjustmentRegisteredAt.Add(time.Hour)
	same, _ := domain.RegisterSupplierCostAdjustment(replayed)
	if !adjustment.SameRegistration(same) {
		t.Fatal("换了登记的人与时刻、内容相同，却不算同一次登记")
	}
	replayed.AmountMinor = 551
	other, _ := domain.RegisterSupplierCostAdjustment(replayed)
	if adjustment.SameRegistration(other) {
		t.Fatal("金额不同却算同一次登记")
	}
}

// manualCostParcels 交回 count 件合成包裹，按引用降序——登记那一侧自己排好，不靠给的人排。
func manualCostParcels(t *testing.T, count int) []domain.ParcelReference {
	t.Helper()
	parcels := make([]domain.ParcelReference, 0, count)
	for index := count; index > 0; index-- {
		parcel, err := domain.NewParcelReference(fmt.Sprintf("SYN-PARCEL-%05d", index))
		if err != nil {
			t.Fatal(err)
		}
		parcels = append(parcels, parcel)
	}
	return parcels
}

func serviceFeeSpec(t *testing.T) domain.SupplierCostAdjustmentSpec {
	t.Helper()
	spec := adjustmentSpec(t)
	spec.Kind, spec.Parcels = domain.ServiceFeeCost, nil
	spec.Basis, spec.Original = "SYN 12 pallets x 4.00", "SYN-WAREHOUSE-AGREEMENT-1"
	spec.IncurredAt = adjustmentRegisteredAt.AddDate(0, 0, -2)
	return spec
}

// Covers: dox/contexts/settlement-accounting.md「供应商成本」——人工登记的服务费落在哪里：几件包裹、一个报关批次，或不落在包裹上
// （整月仓租）；都必有发生时刻。报关费必指一个报关批次。包裹清单去重、升序，件数有上限。
func TestAManualServiceFeeLandsOnParcelsOnADeclarationOrOnNothing(t *testing.T) {
	unattributed, err := domain.RegisterSupplierCostAdjustment(serviceFeeSpec(t))
	if err != nil || len(unattributed.Parcels()) != 0 || unattributed.Declaration() != "" ||
		!unattributed.IncurredAt().Equal(adjustmentRegisteredAt.AddDate(0, 0, -2)) {
		t.Fatalf("不指包裹的服务费 = %+v %v", unattributed, err)
	}
	if !unattributed.AsExpectedCost().FromAdjustment() {
		t.Fatal("服务费没有照预期成本交给账单匹配")
	}

	spread := serviceFeeSpec(t)
	spread.Parcels = append(manualCostParcels(t, 3), manualCostParcels(t, 1)...)
	several, err := domain.RegisterSupplierCostAdjustment(spread)
	if err != nil {
		t.Fatal(err)
	}
	if parcels := several.Parcels(); len(parcels) != 3 || parcels[0].String() != "SYN-PARCEL-00001" || parcels[2].String() != "SYN-PARCEL-00003" {
		t.Fatalf("几件包裹 = %v，want 去重升序三件", parcels)
	}

	customs := serviceFeeSpec(t)
	customs.Kind, customs.Declaration, customs.Parcels = domain.CustomsFeeCost, " SYN-DU-1 ", manualCostParcels(t, 2)
	declared, err := domain.RegisterSupplierCostAdjustment(customs)
	if err != nil || declared.Declaration() != "SYN-DU-1" || len(declared.Parcels()) != 2 {
		t.Fatalf("指着报关批次的报关费 = %+v %v", declared, err)
	}
	if declared.SameRegistration(several) || several.SameRegistration(unattributed) {
		t.Fatal("落在不同地方的两笔却算同一次登记")
	}

	for name, reshape := range map[string]func(*domain.SupplierCostAdjustmentSpec){
		"a service fee without its time": func(spec *domain.SupplierCostAdjustmentSpec) { spec.IncurredAt = time.Time{} },
		"a customs fee without a declaration": func(spec *domain.SupplierCostAdjustmentSpec) {
			spec.Kind, spec.Parcels = domain.CustomsFeeCost, manualCostParcels(t, 1)
		},
		"a declaration without parcels": func(spec *domain.SupplierCostAdjustmentSpec) { spec.Declaration = "SYN-DU-1" },
		"too many parcels": func(spec *domain.SupplierCostAdjustmentSpec) {
			spec.Parcels = manualCostParcels(t, domain.MaxParcelsOnManualCost+1)
		},
	} {
		spec := serviceFeeSpec(t)
		reshape(&spec)
		if _, err := domain.RegisterSupplierCostAdjustment(spec); !errors.Is(err, domain.ErrInvalidSupplierCostAdjustment) {
			t.Errorf("%s: err = %v, want ErrInvalidSupplierCostAdjustment", name, err)
		}
	}
}
