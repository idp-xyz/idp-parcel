package application_test

import (
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// 一次计价分属几个费用项目时，每个项目各形成一笔费用；重新称重后按项目对项目办。夹具的评价两行：基本运费 100、偏远 20。

func writtenCharges(charges []domain.CustomerChargeID) string {
	var written []string
	for _, charge := range charges {
		written = append(written, charge.String())
	}
	return strings.Join(written, " ")
}

func savedCharges(store *estimatedChargeStoreDouble) string {
	var written []string
	for id, charge := range store.saved {
		_, minor := charge.SettlementAmount()
		written = append(written, fmt.Sprintf("%s %s %d", id, charge.FeeItem(), minor))
	}
	slices.Sort(written)
	return strings.Join(written, "; ")
}

// Covers: AT-SA-174——费用行分属两个费用项目，各形成一笔预估：头一笔沿用请求派生的标识，第二笔带尾号，合计等于评价；两笔都跟进，
// 请求册记下两笔。
func TestChargeLinesOfTwoFeeItemsFormOneChargeEach(t *testing.T) {
	fixture := newEstimatedChargeFixture(t, map[string]string{
		"BASE_FREIGHT": "SYN-FEE-FREIGHT", "REMOTE_AREA_SURCHARGE": "SYN-FEE-REMOTE",
	})
	result, err := fixture.handle(t)
	if err != nil || result.State() != domain.SellRequestFormed {
		t.Fatalf("结果 = %s / %s err = %v，want 已形成", result.Outcome(), result.State(), err)
	}
	if got, want := savedCharges(fixture.charges), "SELLCC-SELLREQ-SYN-1 SYN-FEE-FREIGHT 10000; SELLCC-SELLREQ-SYN-1-2 SYN-FEE-REMOTE 2000"; got != want {
		t.Fatalf("费用 = %s，要 %s", got, want)
	}
	if got := writtenCharges(fixture.storedState(t).FormedCharges()); got != "SELLCC-SELLREQ-SYN-1 SELLCC-SELLREQ-SYN-1-2" {
		t.Fatalf("请求册 = %s", got)
	}
	if len(fixture.followUp.charges) != 2 {
		t.Fatalf("跟进 = %v，要两笔都跟进", fixture.followUp.charges)
	}
}

// Covers: 折扣单独归了一个费用项目，那一项是负数，费用不能为负：停在映射不全，一笔都不建。
func TestADiscountMappedToItsOwnFeeItemLeavesTheRequestPendingJudgment(t *testing.T) {
	fixture := newEstimatedChargeFixture(t, map[string]string{
		"BASE_FREIGHT": "SYN-FEE-FREIGHT", "REMOTE_AREA_SURCHARGE": "SYN-FEE-REBATE",
	})
	fixture.adoption.ChargeLines[1].Amount = "-20"
	result, err := fixture.handle(t)
	fixture.assertPendingWithoutCharge(t, result, err, domain.StopFeeItemMappingIncomplete)
}

// earlierPair 让第一代留下两笔费用：运费 120 元、偏远 30 元，各按给定的阶段；第二代的偏远行归到 remoteItem。
func earlierPair(t *testing.T, freight, remote domain.ChargeStage, remoteItem string, nextMinor int64, adopted bool) *reweighFormation {
	t.Helper()
	var prior *chargeStoreDouble
	fixture := newReweighFormationWith(t, freight, nextMinor, adopted, func(deps *application.FormEstimatedCustomerChargeDeps) {
		prior = deps.PriorCharges.(*chargeStoreDouble)
	})
	fixture.mappings.items["REMOTE_AREA_SURCHARGE"] = remoteItem
	id := mustAccountValue(t, domain.NewCustomerChargeID, "SELLCC-SELLREQ-SYN-1-2")
	charge, err := domain.FormCustomerCharge(domain.CustomerChargeSpec{
		ID: id, FeeItem: mustFeeItem("SYN-FEE-REMOTE"), Evaluation: mustAccountValue(t, domain.NewSellEvaluationReference, "SYN-EVAL-SELL-0"),
		OriginalCurrency: fixture.adoption.OriginalCurrency, OriginalMinor: 3000,
		SettlementCurrency: fixture.adoption.SettlementCurrency, SettlementMinor: 3000,
		Stage: domain.ChargeEstimated, FormedAt: estimatedChargeAt.Add(-2 * time.Hour),
	})
	if err == nil && remote == domain.ChargeConfirmed {
		charge, err = charge.Confirm(registeredFacts(t), mustAccountValue(t, domain.NewConfirmationBasisReference, "delivery-confirmed-1"),
			estimatedChargeAt.Add(-time.Hour))
	}
	if err != nil {
		t.Fatal(err)
	}
	prior.charges[id.String()] = charge
	first := fixture.requests.records[fixture.tenant.String()+"/"+sellRequestID]
	first.FurtherCharges = []domain.CustomerChargeID{id}
	fixture.requests.records[fixture.tenant.String()+"/"+sellRequestID] = first
	return fixture
}

func (fixture *reweighFormation) writtenAdjustments() string {
	var written []string
	for id, record := range fixture.adjustments.records {
		_, minor := record.Adjustment.SettlementAmount()
		written = append(written, fmt.Sprintf("%s %s %d", id, record.Adjustment.Charge(), record.Adjustment.Direction().Signed(minor)))
	}
	slices.Sort(written)
	return strings.Join(written, "; ")
}

// Covers: 重新称重后按费用项目对项目办——未确认的由同项目的新预估替代，新评价里没有的替代而无后继，已确认的结差额、没有的按零结，
// 新出现的另建一笔；请求册记下这一代之后算数的全部费用。
func TestAReweighSettlesEachFeeItemAgainstItsOwnEarlierCharge(t *testing.T) {
	const estimated, confirmed = domain.ChargeEstimated, domain.ChargeConfirmed
	cases := []struct {
		name                                       string
		freight, remote                            domain.ChargeStage
		remoteItem                                 string
		minor                                      int64
		saved, live, replaced, dropped, adjustment string
	}{
		{"都没确认", estimated, estimated, "SYN-FEE-REMOTE", 18000,
			"SELLCC-SELLREQ-SYN-2 SYN-FEE-FREIGHT 15000; SELLCC-SELLREQ-SYN-2-2 SYN-FEE-REMOTE 3000",
			"SELLCC-SELLREQ-SYN-2 SELLCC-SELLREQ-SYN-2-2",
			"[[SELLCC-SELLREQ-SYN-1 SELLCC-SELLREQ-SYN-2] [SELLCC-SELLREQ-SYN-1-2 SELLCC-SELLREQ-SYN-2-2]]", "[]", ""},
		{"没确认的那一项不再收", estimated, estimated, "SYN-FEE-FREIGHT", 18000,
			"SELLCC-SELLREQ-SYN-2 SYN-FEE-FREIGHT 18000", "SELLCC-SELLREQ-SYN-2",
			"[[SELLCC-SELLREQ-SYN-1 SELLCC-SELLREQ-SYN-2]]", "[SELLCC-SELLREQ-SYN-1-2]", ""},
		{"都已确认", confirmed, confirmed, "SYN-FEE-REMOTE", 18000,
			"", "SELLCC-SELLREQ-SYN-1 SELLCC-SELLREQ-SYN-1-2", "[]", "[]", "REWEIGH-SYN-EVAL-SELL-1 SELLCC-SELLREQ-SYN-1 3000"},
		{"已确认的那一项不再收", confirmed, confirmed, "SYN-FEE-FREIGHT", 18000,
			"", "SELLCC-SELLREQ-SYN-1 SELLCC-SELLREQ-SYN-1-2", "[]", "[]",
			"REWEIGH-SYN-EVAL-SELL-1 SELLCC-SELLREQ-SYN-1 6000; REWEIGH-SYN-EVAL-SELL-1-2 SELLCC-SELLREQ-SYN-1-2 -3000"},
		{"一笔已确认一笔没有", confirmed, estimated, "SYN-FEE-REMOTE", 18000,
			"SELLCC-SELLREQ-SYN-2-2 SYN-FEE-REMOTE 3000", "SELLCC-SELLREQ-SYN-1 SELLCC-SELLREQ-SYN-2-2",
			"[[SELLCC-SELLREQ-SYN-1-2 SELLCC-SELLREQ-SYN-2-2]]", "[]", "REWEIGH-SYN-EVAL-SELL-1 SELLCC-SELLREQ-SYN-1 3000"},
		{"另出一个新项目", confirmed, confirmed, "SYN-FEE-OTHER", 18000,
			"SELLCC-SELLREQ-SYN-2-2 SYN-FEE-OTHER 3000", "SELLCC-SELLREQ-SYN-1 SELLCC-SELLREQ-SYN-2-2 SELLCC-SELLREQ-SYN-1-2", "[]", "[]",
			"REWEIGH-SYN-EVAL-SELL-1 SELLCC-SELLREQ-SYN-1 3000; REWEIGH-SYN-EVAL-SELL-1-2 SELLCC-SELLREQ-SYN-1-2 -3000"},
		{"复核为零而有已确认的", confirmed, estimated, "SYN-FEE-REMOTE", 0,
			"", "SELLCC-SELLREQ-SYN-1", "[]", "[SELLCC-SELLREQ-SYN-1-2]", "REWEIGH-SYN-EVAL-SELL-1 SELLCC-SELLREQ-SYN-1 -12000"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			fixture := earlierPair(t, tc.freight, tc.remote, tc.remoteItem, tc.minor, true)
			result, err := fixture.handle(t)
			if err != nil || result.State() != domain.SellRequestFormed {
				t.Fatalf("结果 = %s err = %v，want 已形成", result.State(), err)
			}
			live := writtenCharges(fixture.requests.records[fixture.tenant.String()+"/SELLREQ-SYN-2"].FormedCharges())
			for _, check := range [][3]string{
				{"新费用", savedCharges(fixture.charges), tc.saved},
				{"请求册", live, tc.live},
				{"替代", fmt.Sprint(fixture.supersessions.saved), tc.replaced},
				{"没有后继的替代", fmt.Sprint(fixture.supersessions.withoutSuccessor), tc.dropped},
				{"调整", fixture.writtenAdjustments(), tc.adjustment},
			} {
				if check[1] != check[2] {
					t.Errorf("%s = %s，要 %s", check[0], check[1], check[2])
				}
			}
		})
	}
}

// Covers: 复核合计为零、两笔都没确认：都被替代而没有后继，记零额。
func TestAZeroTotalSupersedesEveryUnconfirmedCharge(t *testing.T) {
	fixture := earlierPair(t, domain.ChargeEstimated, domain.ChargeEstimated, "SYN-FEE-REMOTE", 0, true)
	result, err := fixture.handle(t)
	if err != nil || result.State() != domain.SellRequestZeroTotal || len(fixture.supersessions.withoutSuccessor) != 2 || len(fixture.charges.saved) != 0 {
		t.Fatalf("结果 = %s err = %v 替代 = %v", result.State(), err, fixture.supersessions.withoutSuccessor)
	}
}

// Covers: 有已确认的而没采用实测差异自动调整，或任一笔的贷项会把费用让成负数，整代停下，别的项目也什么都不写。
func TestAReweighThatCannotSettleOneFeeItemWritesNothing(t *testing.T) {
	assertStopped := func(t *testing.T, fixture *reweighFormation, saves int, cause domain.EvaluationStopCause) {
		t.Helper()
		result, err := fixture.handle(t)
		if got, _ := result.StopCause(); err != nil || got != cause {
			t.Fatalf("停因 = %s err = %v，要 %s", got, err, cause)
		}
		if len(fixture.charges.saved) != 0 || len(fixture.supersessions.saved)+len(fixture.supersessions.withoutSuccessor) != 0 || fixture.adjustments.saves != saves {
			t.Fatalf("停下却写了：费用 %v 替代 %v 调整 %d 笔", fixture.charges.saved, fixture.supersessions.saved, fixture.adjustments.saves)
		}
	}
	t.Run("没采用", func(t *testing.T) {
		assertStopped(t, earlierPair(t, domain.ChargeConfirmed, domain.ChargeEstimated, "SYN-FEE-REMOTE", 18000, false), 0,
			domain.StopReweighAdjustmentNotAdopted)
	})
	t.Run("第二笔让成负数", func(t *testing.T) {
		fixture := earlierPair(t, domain.ChargeConfirmed, domain.ChargeConfirmed, "SYN-FEE-FREIGHT", 18000, true)
		concession, err := domain.FormChargeAdjustment(domain.ChargeAdjustmentSpec{
			ID:     mustAccountValue(t, domain.NewChargeAdjustmentID, "SYN-CONCESSION"),
			Charge: mustAccountValue(t, domain.NewCustomerChargeID, "SELLCC-SELLREQ-SYN-1-2"), Kind: domain.CommercialConcession,
			Direction: domain.AdjustmentCredit, Authorization: mustAccountValue(t, domain.NewCommercialAuthorizationReference, "SYN-AUTH"),
			OriginalCurrency: fixture.adoption.SettlementCurrency, OriginalMinor: 100,
			SettlementCurrency: fixture.adoption.SettlementCurrency, SettlementMinor: 100, FormedAt: estimatedChargeAt,
		})
		if err != nil {
			t.Fatal(err)
		}
		fixture.adjustments.records["SYN-CONCESSION"] = ports.ChargeAdjustmentRecord{Adjustment: concession}
		assertStopped(t, fixture, 0, domain.StopReweighAdjustmentExceedsCharge)
	})
}

// Covers: 按包裹确认时逐笔办，每笔按自己的费用项目记依据；任一笔要重投，整件重投。
func TestAParcelBasisConfirmsEveryChargeOfTheCurrentRequest(t *testing.T) {
	fixture := newConfirmOnBasisFixture(t, true)
	second := billValue(t, domain.NewCustomerChargeID, "charge-1-2")
	charge, err := domain.FormCustomerCharge(domain.CustomerChargeSpec{
		ID: second, FeeItem: billValue(t, domain.NewFeeItemReference, "fee-surcharge"),
		Evaluation:       billValue(t, domain.NewSellEvaluationReference, "sell-evaluation-1"),
		OriginalCurrency: billValue(t, domain.NewCurrencyCode, "USD"), OriginalMinor: 2900,
		SettlementCurrency: billValue(t, domain.NewCurrencyCode, "USD"), SettlementMinor: 2900,
		Stage: domain.ChargeEstimated, FormedAt: chargeFormedAt,
	})
	if err != nil {
		t.Fatal(err)
	}
	fixture.confirm.store.charges[second.String()] = charge
	fixture.requests.found = true
	fixture.requests.record.FormedCharge = billValue(t, domain.NewCustomerChargeID, "charge-1")
	fixture.requests.record.FurtherCharges = []domain.CustomerChargeID{second}
	parcel, tenant := billValue(t, domain.NewParcelReference, "SYN-PARCEL-1"), confirmCommand(t).TenantID
	result, err := fixture.handler.OnParcel(t.Context(), tenant, parcel, finalBasis(t))
	if err != nil || result.Retryable() || len(fixture.bases.recorded) != 2 {
		t.Fatalf("结果 = %s err = %v 依据 = %v，要两笔各记一份", result.Outcome(), err, fixture.bases.recorded)
	}
	for id, stored := range fixture.confirm.store.charges {
		if stored.Stage() != domain.ChargeConfirmed {
			t.Errorf("%s = %s，要已确认", id, stored.Stage())
		}
	}
}

// Covers: 前后各只有一笔而费用项目不同，不混成一笔：旧的按零结，新项目另建。
func TestASingleChargeOfAnotherFeeItemIsNotMergedIntoTheEarlierOne(t *testing.T) {
	fixture := newReweighFormation(t, domain.ChargeConfirmed, 15000, true)
	fixture.mappings.items["BASE_FREIGHT"], fixture.mappings.items["REMOTE_AREA_SURCHARGE"] = "SYN-FEE-OTHER", "SYN-FEE-OTHER"
	if result, err := fixture.handle(t); err != nil || result.State() != domain.SellRequestFormed {
		t.Fatalf("结果 = %s err = %v", result.State(), err)
	}
	if got := savedCharges(fixture.charges); got != "SELLCC-SELLREQ-SYN-2 SYN-FEE-OTHER 15000" {
		t.Errorf("新费用 = %s", got)
	}
	if got := fixture.writtenAdjustments(); got != "REWEIGH-SYN-EVAL-SELL-1 SELLCC-SELLREQ-SYN-1 -12000" {
		t.Errorf("调整 = %s", got)
	}
}
