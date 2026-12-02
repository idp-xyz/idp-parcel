package domain_test

import (
	"errors"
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
	spec.Parcel, err = domain.NewParcelReference("SYN-PARCEL-1")
	must(err)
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
		adjustment.Basis() != "residential delivery surcharge" || adjustment.Parcel().String() != "SYN-PARCEL-1" {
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
		"no parcel":          func(spec *domain.SupplierCostAdjustmentSpec) { spec.Parcel = domain.ParcelReference{} },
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
