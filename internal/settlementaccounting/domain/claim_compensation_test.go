package domain_test

import (
	"errors"
	"slices"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

var compensationDecidedAt = time.Date(2026, 9, 10, 8, 0, 0, 0, time.UTC)

func declaredValueTerms() *domain.CompensationTerms {
	return &domain.CompensationTerms{
		RuleVersion: "rule/v1", Basis: domain.CompensateDeclaredValue, RatioBasisPoints: 8000,
		Currency: "USD", DeductibleMinor: 1000, ParcelCapMinor: 10000,
	}
}

// 1 单位外币折多少人民币；日元的最小单位就是元。
func syntheticExchange() domain.CompensationExchange {
	return domain.CompensationExchange{
		Reporting: "CNY",
		Rates: []domain.CompensationRate{
			{Currency: "USD", Series: "SYN-USD", SeriesVersion: "v1", Rate: "7.2"},
			{Currency: "JPY", Series: "SYN-JPY", SeriesVersion: "v1", Rate: "0.05"},
		},
		Scales: map[string]int{"CNY": 2, "USD": 2, "JPY": 0},
	}
}

func compute(t *testing.T, input domain.CompensationInput) domain.CompensationComputation {
	t.Helper()
	computation, err := domain.ComputeClaimCompensation(input)
	if err != nil {
		t.Fatalf("计算赔付：%v", err)
	}
	return computation
}

// Covers: 赔付规则的次序——先减免赔额、再乘比例、最后封顶；每一步都留在展开里。
func TestGoodsPartFollowsDeductibleThenRatioThenCap(t *testing.T) {
	for name, probe := range map[string]struct {
		lossMinor, afterDeductible, afterRatio, goods int64
	}{
		"未到上限":       {lossMinor: 6000, afterDeductible: 5000, afterRatio: 4000, goods: 4000},
		"到了每件上限":     {lossMinor: 30000, afterDeductible: 29000, afterRatio: 23200, goods: 10000},
		"没过免赔额就是不赔":  {lossMinor: 900, afterDeductible: 0, afterRatio: 0, goods: 0},
		"刚好等于免赔额":    {lossMinor: 1000, afterDeductible: 0, afterRatio: 0, goods: 0},
		"不足一分的逢半进一分": {lossMinor: 1003, afterDeductible: 3, afterRatio: 2, goods: 2},
	} {
		t.Run(name, func(t *testing.T) {
			got := compute(t, domain.CompensationInput{
				Terms: declaredValueTerms(), Loss: domain.CompensationMoney{Currency: "USD", AmountMinor: probe.lossMinor},
				LossSource: domain.CompensationLossDeclared, AccountCurrency: "USD",
			})
			if !got.Complete() || got.AfterDeductible != probe.afterDeductible || got.AfterRatio != probe.afterRatio || got.GoodsMinor != probe.goods {
				t.Fatalf("展开 = %d → %d → %d，want %d → %d → %d", got.AfterDeductible, got.AfterRatio, got.GoodsMinor,
					probe.afterDeductible, probe.afterRatio, probe.goods)
			}
		})
	}
}

// Covers: 两道上限取低的那道；按公斤封顶而没有重量时算不出来，不当作没有上限。
func TestTheLowerOfTheTwoCapsApplies(t *testing.T) {
	terms := declaredValueTerms()
	terms.RatioBasisPoints, terms.DeductibleMinor, terms.KilogramCapMinor = 10000, 0, 2000
	input := domain.CompensationInput{
		Terms: terms, Loss: domain.CompensationMoney{Currency: "USD", AmountMinor: 50000}, AccountCurrency: "USD",
		Weight: domain.CompensationWeight{Kilograms: "2.505", Source: domain.CompensationWeightMeasured},
	}
	if got := compute(t, input); got.GoodsMinor != 5010 || !got.CapByWeight {
		t.Fatalf("按重量封顶 = %d（按重量 %v），want 5010", got.GoodsMinor, got.CapByWeight)
	}
	input.Weight.Kilograms = "8"
	if got := compute(t, input); got.GoodsMinor != 10000 || got.CapByWeight {
		t.Fatalf("按件封顶 = %d（按重量 %v），want 10000", got.GoodsMinor, got.CapByWeight)
	}
	input.Weight = domain.CompensationWeight{}
	if got := compute(t, input); got.GoodsKnown || !slices.Contains(got.Blocks, domain.CompensationWeightMissing) {
		t.Fatalf("没有重量却算出了 %d，停在 %v", got.GoodsMinor, got.Blocks)
	}
}

// Covers: 货损、规则、结算账户三种币各不相同时经本位币折；缺一条汇率就停在那里，不按一比一顶上。
func TestLossRuleAndAccountMayEachHaveTheirOwnCurrency(t *testing.T) {
	terms := &domain.CompensationTerms{
		RuleVersion: "rule/v1", Basis: domain.CompensateProvenValue, RatioBasisPoints: 10000, Currency: "USD", ParcelCapMinor: 5000,
	}
	input := domain.CompensationInput{
		Terms: terms, Loss: domain.CompensationMoney{Currency: "JPY", AmountMinor: 3600},
		AccountCurrency: "CNY", Exchange: syntheticExchange(),
	}
	// 3600 日元 = 180 元 = 25 美元，没到 50 美元的上限，折回 180 元。
	if got := compute(t, input); got.LossInTermsCurrency.AmountMinor != 2500 || got.GoodsMinor != 18000 {
		t.Fatalf("折算 = %d 美分 → %d 分人民币，want 2500 → 18000", got.LossInTermsCurrency.AmountMinor, got.GoodsMinor)
	}
	input.Exchange.Rates = input.Exchange.Rates[:1]
	if got := compute(t, input); got.GoodsKnown || !slices.Contains(got.Blocks, domain.CompensationRateMissing) {
		t.Fatalf("缺日元汇率却算出了 %d，停在 %v", got.GoodsMinor, got.Blocks)
	}
	// 规则没写币种（没有任何金额条件）时按货损的币种算，只在折进账户时要汇率。
	input.Exchange = syntheticExchange()
	input.Terms = &domain.CompensationTerms{RuleVersion: "rule/v1", Basis: domain.CompensateProvenValue, RatioBasisPoints: 5000}
	if got := compute(t, input); got.LossInTermsCurrency.Currency != "JPY" || got.GoodsMinor != 9000 {
		t.Fatalf("没写币种的规则 = %+v → %d，want 日元 → 9000", got.LossInTermsCurrency, got.GoodsMinor)
	}
}

// Covers: 没有条款、货损没填都停下指名原因，不拿别的数顶。
func TestWhatCannotBeComputedIsNamed(t *testing.T) {
	if got := compute(t, domain.CompensationInput{AccountCurrency: "USD"}); got.GoodsKnown || got.FreightKnown ||
		!slices.Equal(got.Blocks, []domain.CompensationBlock{domain.CompensationNoTerms}) {
		t.Fatalf("没有条款：%+v", got)
	}
	if got := compute(t, domain.CompensationInput{Terms: declaredValueTerms(), AccountCurrency: "USD"}); got.GoodsKnown || !got.FreightKnown ||
		!slices.Equal(got.Blocks, []domain.CompensationBlock{domain.CompensationLossMissing}) {
		t.Fatalf("没有货损：%+v", got)
	}
	broken := declaredValueTerms()
	broken.Currency = ""
	if _, err := domain.ComputeClaimCompensation(domain.CompensationInput{Terms: broken, AccountCurrency: "USD"}); !errors.Is(err, domain.ErrInvalidCompensationTerms) {
		t.Fatalf("写了金额却没写币种的条款 err = %v", err)
	}
}

// Covers: 退运费按已确认费用的净额；没确认的、按整票计没分到件的都算不出来。
func TestFreightRefundNeedsConfirmedPerParcelCharges(t *testing.T) {
	terms := &domain.CompensationTerms{RuleVersion: "rule/v1", Basis: domain.CompensateNoGoods, FreightRefundBasisPoints: 5000}
	charge := func(id string, net int64, confirmed bool, shared int) domain.FreightCharge {
		return domain.FreightCharge{
			Charge: settlementValue(t, domain.NewCustomerChargeID, id), Currency: "USD", NetMinor: net, Confirmed: confirmed, SharedCount: shared,
		}
	}
	input := domain.CompensationInput{Terms: terms, AccountCurrency: "USD", Freight: []domain.FreightCharge{
		charge("charge-1", 3001, true, 1), charge("charge-2", -1000, true, 1),
	}}
	// 一半是 1000.5，逢半远离零。
	if got := compute(t, input); !got.Complete() || got.GoodsMinor != 0 || got.FreightMinor != 1001 {
		t.Fatalf("退运费 = %d（%v），want 1001", got.FreightMinor, got.Blocks)
	}
	input.Freight[1] = charge("charge-2", 500, false, 1)
	if got := compute(t, input); got.FreightKnown || !slices.Contains(got.Blocks, domain.CompensationFreightUnconfirmed) {
		t.Fatalf("未确认的费用也退了：%+v", got)
	}
	input.Freight[1] = charge("charge-2", 500, true, 3)
	if got := compute(t, input); got.FreightKnown || !slices.Contains(got.Blocks, domain.CompensationFreightShared) {
		t.Fatalf("按整票计的费用当成一件的退了：%+v", got)
	}
	terms.FreightRefundBasisPoints = 0
	if got := compute(t, input); !got.FreightKnown || got.FreightMinor != 0 {
		t.Fatalf("规则不退运费时不该去看费用：%+v", got)
	}
}

func compensationDecision(t *testing.T, id string, goods int64, change func(*domain.ClaimCompensationDecision)) domain.ClaimCompensationDecision {
	t.Helper()
	claim, err := domain.NewCompensatedClaim("batch-1", "item-1")
	if err != nil {
		t.Fatal(err)
	}
	scope, err := domain.NewSettlementScope(settlementValue(t, domain.NewLegalEntityReference, "legal-1"),
		settlementValue(t, domain.NewSettlementAccountID, "ACCOUNT/syn-1"), settlementValue(t, domain.NewCurrencyCode, "USD"))
	if err != nil {
		t.Fatal(err)
	}
	decision := domain.ClaimCompensationDecision{
		ID: settlementValue(t, domain.NewClaimCompensationID, id), Claim: claim, Reference: "CLM-1", Customer: "customer-1",
		Parcel: settlementValue(t, domain.NewParcelReference, "parcel-1"), ConclusionVersion: 1,
		Liability: domain.ClaimLiabilityEstablished, Scope: scope, GoodsMinor: goods, Method: domain.CompensationOffset,
		Computation: domain.CompensationComputation{Currency: "USD", GoodsMinor: goods, GoodsKnown: true, FreightKnown: true, LossSource: domain.CompensationLossDeclared},
		DecidedBy:   "syn-operator", DecidedAt: compensationDecidedAt,
	}
	if change != nil {
		change(&decision)
	}
	return decision
}

func decidedCompensation(t *testing.T, decision domain.ClaimCompensationDecision, earlier ...domain.EarlierCompensation) (domain.ClaimCompensation, []domain.ClaimCompensationID) {
	t.Helper()
	compensation, superseded, err := domain.DecideClaimCompensation(decision, earlier)
	if err != nil {
		t.Fatalf("核定：%v", err)
	}
	return compensation, superseded
}

func withReason(reason string) func(*domain.ClaimCompensationDecision) {
	return func(decision *domain.ClaimCompensationDecision) { decision.Reason = reason }
}

// Covers: 改定不改已经给出去的——还没给的由新一次替掉，给出去的留着、这一次只记差额；差额为负只能记进对账单。
func TestARedecisionReplacesWhatWasNotGivenAndAdjustsWhatWas(t *testing.T) {
	first, superseded := decidedCompensation(t, compensationDecision(t, "comp-1", 5000, nil))
	if first.Sequence() != 1 || first.EntryMinor() != 5000 || len(superseded) != 0 {
		t.Fatalf("首次核定 = 第 %d 次，记 %d，替掉 %v", first.Sequence(), first.EntryMinor(), superseded)
	}

	second, superseded := decidedCompensation(t, compensationDecision(t, "comp-2", 3000, withReason("照补充凭据改定")),
		domain.EarlierCompensation{Compensation: first})
	if second.Sequence() != 2 || second.EntryMinor() != 3000 || !slices.Equal(superseded, []domain.ClaimCompensationID{first.ID()}) {
		t.Fatalf("没给出去的 = 第 %d 次，记 %d，替掉 %v", second.Sequence(), second.EntryMinor(), superseded)
	}

	third, superseded := decidedCompensation(t, compensationDecision(t, "comp-3", 2000, withReason("照复核意见改定")),
		domain.EarlierCompensation{Compensation: first, Superseded: true}, domain.EarlierCompensation{Compensation: second, Delivered: true})
	if third.Sequence() != 3 || third.TotalMinor() != 2000 || third.EntryMinor() != -1000 || len(superseded) != 0 {
		t.Fatalf("给出去之后改定 = 第 %d 次，共 %d，记 %d，替掉 %v", third.Sequence(), third.TotalMinor(), third.EntryMinor(), superseded)
	}

	payout := compensationDecision(t, "comp-4", 1000, withReason("改为另行付款"))
	payout.Method = domain.CompensationPayout
	if _, _, err := domain.DecideClaimCompensation(payout, []domain.EarlierCompensation{{Compensation: second, Delivered: true}}); !errors.Is(err, domain.ErrCompensationRecoversByPayout) {
		t.Fatalf("另行付款却要收回 err = %v", err)
	}
	payout.GoodsMinor = 3000
	if _, _, err := domain.DecideClaimCompensation(payout, []domain.EarlierCompensation{{Compensation: second, Delivered: true}}); !errors.Is(err, domain.ErrCompensationPayoutOfNothing) {
		t.Fatalf("另行付款却没有要付的 err = %v", err)
	}
}

// Covers: 责任不成立就没有可赔的；只有把先前定过的归零时才核定。
func TestWithoutLiabilityOnlyAnEarlierCompensationCanBeTakenToZero(t *testing.T) {
	deny := func(goods int64) domain.ClaimCompensationDecision {
		decision := compensationDecision(t, "comp-2", goods, withReason("复核后责任不成立"))
		decision.Liability, decision.ConclusionVersion = domain.ClaimLiabilityNotEstablished, 2
		return decision
	}
	first, _ := decidedCompensation(t, compensationDecision(t, "comp-1", 5000, nil))
	earlier := []domain.EarlierCompensation{{Compensation: first, Delivered: true}}
	if _, _, err := domain.DecideClaimCompensation(deny(0), nil); !errors.Is(err, domain.ErrCompensationWithoutLiability) {
		t.Fatalf("没赔过就没有要归零的 err = %v", err)
	}
	if _, _, err := domain.DecideClaimCompensation(deny(1), earlier); !errors.Is(err, domain.ErrCompensationWithoutLiability) {
		t.Fatalf("责任不成立却还赔 err = %v", err)
	}
	if taken, _ := decidedCompensation(t, deny(0), earlier...); taken.TotalMinor() != 0 || taken.EntryMinor() != -5000 {
		t.Fatalf("归零 = 共 %d，记 %d", taken.TotalMinor(), taken.EntryMinor())
	}
}

// Covers: 什么时候必须写依据——人填的货损、与算出来的不同、算不全、改定；与上一次一模一样的不成一次核定。
func TestAReasonIsRequiredWhereverAPersonDepartsFromTheRule(t *testing.T) {
	first, _ := decidedCompensation(t, compensationDecision(t, "comp-1", 5000, nil))
	for name, probe := range map[string]struct {
		change  func(*domain.ClaimCompensationDecision)
		earlier []domain.EarlierCompensation
	}{
		"金额与算出来的不同": {change: func(decision *domain.ClaimCompensationDecision) { decision.GoodsMinor = 4999 }},
		"货损是人填的": {change: func(decision *domain.ClaimCompensationDecision) {
			decision.Computation.LossSource = domain.CompensationLossEntered
		}},
		"运费算不出来": {change: func(decision *domain.ClaimCompensationDecision) { decision.Computation.FreightKnown = false }},
		"这是改定": {change: func(decision *domain.ClaimCompensationDecision) { decision.ConclusionVersion = 2 },
			earlier: []domain.EarlierCompensation{{Compensation: first}}},
	} {
		t.Run(name, func(t *testing.T) {
			decision := compensationDecision(t, "comp-2", 5000, probe.change)
			if _, _, err := domain.DecideClaimCompensation(decision, probe.earlier); !errors.Is(err, domain.ErrCompensationReasonMissing) {
				t.Fatalf("err = %v，want 要写依据", err)
			}
			decision.Reason = "照凭据核定"
			decidedCompensation(t, decision, probe.earlier...)
		})
	}
	if _, _, err := domain.DecideClaimCompensation(compensationDecision(t, "comp-2", 5000, withReason("再定一次")),
		[]domain.EarlierCompensation{{Compensation: first}}); !errors.Is(err, domain.ErrCompensationUnchanged) {
		t.Fatalf("没有改动的改定 err = %v", err)
	}
}

// Covers: 赔付抵减还没结的，抵完有剩的归客户可用；客户已经付清时不成账不平。
func TestCompensationOffsetsTheUnsettledThenBecomesTheCustomersMoney(t *testing.T) {
	for name, probe := range map[string]struct {
		nets              domain.CustomerDirectionNets
		posted, unsettled int64
	}{
		"抵减未结": {nets: domain.CustomerDirectionNets{Confirmed: 8000, Compensated: 3000}, unsettled: 5000},
		"抵完有剩": {nets: domain.CustomerDirectionNets{Confirmed: 2000, Compensated: 3000}, posted: 1000},
		"已经付清": {nets: domain.CustomerDirectionNets{Posted: 8000, Writeoff: 8000, Confirmed: 8000, Compensated: 3000}, posted: 3000},
	} {
		posted, unsettled, err := probe.nets.PostedAndUnsettled()
		if err != nil || posted != probe.posted || unsettled != probe.unsettled {
			t.Fatalf("%s：入账 %d 未结 %d err %v，want %d / %d", name, posted, unsettled, err, probe.posted, probe.unsettled)
		}
	}
}

// Covers: 赔付作为单独一行上对账单，抵减总额；另行付款的、没有差额的、别的账户的都上不了单。
func TestAStatementCarriesCompensationsAsTheirOwnLines(t *testing.T) {
	compensation, _ := decidedCompensation(t, compensationDecision(t, "comp-1", 1500, nil))
	spec := domain.StatementDraftSpec{
		Account:             settlementValue(t, domain.NewSettlementAccountID, "ACCOUNT/syn-1"),
		Period:              settlementValue(t, domain.NewBillingPeriodReference, "period-2026-09"),
		Version:             settlementValue(t, domain.NewStatementDraftVersion, "draft/v1"),
		Currency:            settlementValue(t, domain.NewCurrencyCode, "USD"),
		CutOffAt:            statementCutOffAt,
		LastAttributionDate: statementLastDay,
		Charges:             []domain.CustomerCharge{confirmedCharge(t, "charge-1", 10000)},
		Compensations:       []domain.ClaimCompensation{compensation},
	}
	draft, err := domain.CutStatementDraft(spec)
	if err != nil || draft.NetTotalMinor() != 8500 {
		t.Fatalf("草稿净额 = %d err = %v，want 8500", draft.NetTotalMinor(), err)
	}
	published, err := domain.PublishStatement(draft, settlementValue(t, domain.NewStatementNumber, "statement-1"), 8500, statementPublishedAt)
	if err != nil || len(published.CompensationLines()) != 1 || published.CompensationLines()[0].EntryMinor != 1500 {
		t.Fatalf("发布 = %+v err = %v", published.CompensationLines(), err)
	}
	row := domain.RehydratePublishedStatementSpec{
		Number: published.Number(), Account: published.Account(), Period: published.Period(), Currency: published.Currency(),
		Lines: published.Lines(), Compensations: published.CompensationLines(), TotalMinor: 8500, PublishedAt: published.PublishedAt(),
	}
	if _, err := domain.RehydratePublishedStatement(row); err != nil {
		t.Fatalf("带赔付的对账单读不回来：%v", err)
	}
	row.Compensations = append(row.Compensations, row.Compensations[0])
	row.TotalMinor = 7000
	if _, err := domain.RehydratePublishedStatement(row); !errors.Is(err, domain.ErrInvalidRehydratedStatement) {
		t.Fatalf("同一次赔付两行却读回来了：%v", err)
	}

	// 只有赔付、没有费用的一期也出得了单：我们欠客户的，不等客户再下单。
	spec.Charges = nil
	if draft, err := domain.CutStatementDraft(spec); err != nil || draft.NetTotalMinor() != -1500 {
		t.Fatalf("只有赔付的草稿 = %d err = %v", draft.NetTotalMinor(), err)
	}
	payout := compensationDecision(t, "comp-2", 1500, nil)
	payout.Method = domain.CompensationPayout
	paidOut, _ := decidedCompensation(t, payout)
	zero, _ := decidedCompensation(t, compensationDecision(t, "comp-3", 0, nil))
	for name, refused := range map[string]domain.ClaimCompensation{"另行付款": paidOut, "没有差额": zero} {
		spec.Compensations = []domain.ClaimCompensation{refused}
		if _, err := domain.CutStatementDraft(spec); !errors.Is(err, domain.ErrInvalidStatementDraft) {
			t.Fatalf("%s 上了对账单：%v", name, err)
		}
	}
	spec.Account = settlementValue(t, domain.NewSettlementAccountID, "ACCOUNT/syn-2")
	spec.Compensations = []domain.ClaimCompensation{compensation}
	if _, err := domain.CutStatementDraft(spec); !errors.Is(err, domain.ErrInvalidStatementDraft) {
		t.Fatalf("别的账户的赔付上了这张单：%v", err)
	}
}
