package domain_test

import (
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

func must[T any](t *testing.T, construct func(string) (T, error), raw string) T {
	t.Helper()
	value, err := construct(raw)
	if err != nil {
		t.Fatal(err)
	}
	return value
}

func finalRateCharge(t *testing.T, minor int64) domain.CustomerCharge {
	t.Helper()
	cny := must(t, domain.NewCurrencyCode, "CNY")
	charge, err := domain.FormCustomerCharge(domain.CustomerChargeSpec{
		ID: must(t, domain.NewCustomerChargeID, "SYN-CHARGE-1"), FeeItem: must(t, domain.NewFeeItemReference, "SYN-FEE"),
		Evaluation: must(t, domain.NewSellEvaluationReference, "SYN-EVAL"), OriginalCurrency: cny, OriginalMinor: minor,
		SettlementCurrency: cny, SettlementMinor: minor, Stage: domain.ChargeEstimated, FormedAt: time.Unix(1700000000, 0),
	})
	if err != nil {
		t.Fatal(err)
	}
	return charge
}

func finalRateAdjustment(t *testing.T, kind domain.AdjustmentKind, signed int64) domain.ChargeAdjustment {
	t.Helper()
	cny := must(t, domain.NewCurrencyCode, "CNY")
	spec := domain.ChargeAdjustmentSpec{
		ID: must(t, domain.NewChargeAdjustmentID, "SYN-ADJ"), Charge: must(t, domain.NewCustomerChargeID, "SYN-CHARGE-1"), Kind: kind,
		Direction: domain.AdjustmentDebit, OriginalCurrency: cny, OriginalMinor: signed, SettlementCurrency: cny, SettlementMinor: signed,
		FormedAt: time.Unix(1700000000, 0),
	}
	if signed < 0 {
		spec.Direction, spec.OriginalMinor, spec.SettlementMinor = domain.AdjustmentCredit, -signed, -signed
	}
	switch kind {
	case domain.PricingCorrection:
		spec.Evaluation = must(t, domain.NewSellEvaluationReference, "SYN-EVAL-2")
	case domain.CommercialConcession:
		spec.Authorization = must(t, domain.NewCommercialAuthorizationReference, "SYN-AUTH")
	default:
		spec.FinalOutcome = domain.FinalOutcomeStanding{Basis: must(t, domain.NewConfirmationBasisReference, "SYN-FINAL")}
	}
	adjustment, err := domain.FormChargeAdjustment(spec)
	if err != nil {
		t.Fatal(err)
	}
	return adjustment
}

// Covers: 按终局计收——基数是原费用加计价纠错，让利不随比例缩放且至多收到零，已记过的只补差额，四舍五入到分。
func TestSettlingAFinalOutcomeOnlyRecordsTheDifference(t *testing.T) {
	type entry struct {
		kind   domain.AdjustmentKind
		signed int64
	}
	for name, tc := range map[string]struct {
		rate    int
		entries []entry
		want    int64
	}{
		"签收全额":         {rate: 10000, want: 0},
		"丢失不收":         {rate: 0, want: -10001},
		"退运收一半进位":      {rate: 5000, want: -5000},
		"退运加收回程费":      {rate: 15000, want: 5001},
		"撤销后重新签收借回":    {rate: 10000, entries: []entry{{domain.FinalOutcomeRateAdjustment, -10001}}, want: 10001},
		"重复到达不再记":      {rate: 0, entries: []entry{{domain.FinalOutcomeRateAdjustment, -10001}}, want: 0},
		"纠错改了基数":       {rate: 5000, entries: []entry{{domain.PricingCorrection, -2001}, {domain.FinalOutcomeRateAdjustment, -5000}}, want: 1000},
		"让利大于该收的收到零为止": {rate: 1000, entries: []entry{{domain.CommercialConcession, -3000}}, want: -7001},
	} {
		var adjustments []domain.ChargeAdjustment
		for _, entry := range tc.entries {
			adjustments = append(adjustments, finalRateAdjustment(t, entry.kind, entry.signed))
		}
		got, err := domain.SettleFinalOutcome(finalRateCharge(t, 10001), adjustments, tc.rate)
		if err != nil || got != tc.want {
			t.Errorf("%s：差额 = %d err = %v，want %d", name, got, err, tc.want)
		}
	}
}

// Covers: 比例越界、没写依据、拿签收当没签收的终局来登，都不成立。
func TestAFinalOutcomeRateIsRefusedWhenItSaysNothingUsable(t *testing.T) {
	item, lost := must(t, domain.NewFeeItemReference, "SYN-FEE"), must(t, domain.UndeliveredFinalBasis, "PARCEL_LOST")
	if _, err := domain.NewFinalOutcomeChargeRate(item, lost, 0, "条款 8"); err != nil {
		t.Fatalf("零比例是「不收」，应成立：%v", err)
	}
	for _, tc := range []struct {
		outcome domain.ConfirmationBasisKind
		rate    int
		basis   string
	}{{lost, -1, "x"}, {lost, domain.MaxFinalOutcomeRateBps + 1, "x"}, {lost, 0, " "}, {domain.EffectiveDeliveryFinalizedBasis(), 0, "x"}} {
		if _, err := domain.NewFinalOutcomeChargeRate(item, tc.outcome, tc.rate, tc.basis); err == nil {
			t.Errorf("%s %d %q 不该成立", tc.outcome, tc.rate, tc.basis)
		}
	}
}
