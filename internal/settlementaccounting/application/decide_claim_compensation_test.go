package application_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

var compensationNow = time.Date(2026, 11, 20, 9, 30, 0, 123_456_789, time.UTC)

// compensationWorld 一只替身顶齐核定要读的各口：每一格就是夹具里的一个事实，用例只改它关心的那一格。
type compensationWorld struct {
	claim        ports.ClaimForCompensation
	claimAbsent  bool
	terms        domain.CompensationTerms
	termsAbsent  bool
	declared     domain.CompensationMoney
	absence      ports.DeclaredValueAbsence
	weight       domain.CompensationWeight
	weightAsked  int
	freight      []domain.FreightCharge
	conversions  []domain.OperatingConversion
	rateless     map[string]bool
	ratesAsked   []time.Time
	stored       []ports.ClaimCompensationStanding
	superseded   []domain.ClaimCompensationID
	taken        bool
	handedOff    []domain.ClaimCompensation
	handoffError error
}

func (world *compensationWorld) LoadClaimForCompensation(context.Context, domain.TenantID, domain.CompensatedClaim) (ports.ClaimForCompensation, bool, error) {
	return world.claim, !world.claimAbsent, nil
}

func (world *compensationWorld) CompensationTermsFor(context.Context, domain.TenantID, domain.ParcelReference, string) (domain.CompensationTerms, bool, error) {
	return world.terms, !world.termsAbsent, nil
}

func (world *compensationWorld) LoadParcelDeclaredValue(context.Context, domain.TenantID, domain.ParcelReference) (domain.CompensationMoney, ports.DeclaredValueAbsence, error) {
	return world.declared, world.absence, nil
}

func (world *compensationWorld) LoadCompensationWeight(context.Context, domain.TenantID, domain.ParcelReference) (domain.CompensationWeight, error) {
	world.weightAsked++
	return world.weight, nil
}

func (world *compensationWorld) LoadParcelFreight(context.Context, domain.TenantID, domain.ParcelReference) ([]domain.FreightCharge, error) {
	return world.freight, nil
}

func (world *compensationWorld) ListOperatingConversions(context.Context, domain.TenantID) ([]domain.OperatingConversion, error) {
	return world.conversions, nil
}

func (world *compensationWorld) SaveOperatingConversion(context.Context, domain.TenantID, domain.OperatingConversion, time.Time) (ports.CatalogueRegistrationEffect, error) {
	return 0, errors.New("核定赔付不登折算")
}

func (world *compensationWorld) RateAt(_ context.Context, _ domain.TenantID, series string, at time.Time) (ports.OperatingRate, bool, error) {
	world.ratesAsked = append(world.ratesAsked, at)
	if world.rateless[series] {
		return ports.OperatingRate{}, false, nil
	}
	rates := map[string]string{"SYN-USD": "7.2", "SYN-EUR": "8"}
	return ports.OperatingRate{Series: series, SeriesVersion: "v1", Rate: rates[series]}, true, nil
}

func (world *compensationWorld) MinorScale(currency string) (int, bool) {
	scale, known := map[string]int{"CNY": 2, "USD": 2, "EUR": 2, "JPY": 0}[currency]
	return scale, known
}

func (world *compensationWorld) ListForClaim(context.Context, domain.TenantID, domain.CompensatedClaim) ([]ports.ClaimCompensationStanding, error) {
	return world.stored, nil
}

func (world *compensationWorld) LockForClaim(context.Context, domain.TenantID, domain.CompensatedClaim) ([]ports.ClaimCompensationStanding, error) {
	return world.stored, nil
}

func (world *compensationWorld) Save(
	_ context.Context, _ domain.TenantID, compensation domain.ClaimCompensation, superseded []domain.ClaimCompensationID, _ time.Time,
) (ports.ClaimCompensationSaveOutcome, error) {
	if world.taken {
		return ports.ClaimCompensationSequenceTaken, nil
	}
	world.superseded = superseded
	world.stored = append(world.stored, ports.ClaimCompensationStanding{
		EarlierCompensation: domain.EarlierCompensation{Compensation: compensation}, Progress: ports.CompensationAwaitingStatement,
	})
	return ports.ClaimCompensationSaved, nil
}

func (world *compensationWorld) HandOffClaimCompensation(_ context.Context, _ domain.TenantID, compensation domain.ClaimCompensation, _ time.Time) error {
	world.handedOff = append(world.handedOff, compensation)
	return world.handoffError
}

type raisedPositionDouble struct{}

func (raisedPositionDouble) HandOffOperationalPositionRaised(context.Context, ports.OperationalPositionRaisedIntent) error {
	return nil
}

type compensationFixture struct {
	*compensationWorld
	resolutions *parcelResolutionDouble
	policies    *settlementTermsDouble
	accounts    *parcelAccountsDouble
	log         []string
	handler     *application.ClaimCompensationHandler
	tenant      domain.TenantID
	claimID     domain.CompensatedClaim
}

// newCompensationFixture：包裹 PCL-1 按申报货值 100.00 美元赔八成、每件封顶 60.00 美元，结算账户记人民币。
func newCompensationFixture(t *testing.T) *compensationFixture {
	t.Helper()
	tenant, err := domain.NewTenantID("tenant-1")
	if err != nil {
		t.Fatal(err)
	}
	claimID, err := domain.NewCompensatedClaim("batch-1", "item-1")
	if err != nil {
		t.Fatal(err)
	}
	usd, err := domain.NewOperatingConversion("USD", "CNY", "SYN-USD")
	if err != nil {
		t.Fatal(err)
	}
	resolution := billValue(t, domain.NewCommercialResolutionReference, "resolution-1")
	terms, err := domain.NewAdoptedSettlementTerms(billValue(t, domain.NewLegalEntityReference, "legal-1"),
		billValue(t, domain.NewSettlementCounterpartyReference, "customer-1"), billValue(t, domain.NewCurrencyCode, "CNY"),
		billValue(t, domain.NewSettlementPolicyReference, "policy-1"))
	if err != nil {
		t.Fatal(err)
	}
	key, err := terms.AccountKey(domain.ChargeReceivable)
	if err != nil {
		t.Fatal(err)
	}
	fixture := &compensationFixture{
		compensationWorld: &compensationWorld{
			claim: ports.ClaimForCompensation{
				Reference: "CLM-1", Customer: "customer-1", Kind: "LOSS", Target: "PCL-1",
				Liability: domain.ClaimLiabilityEstablished, ConclusionVersion: 1,
			},
			terms: domain.CompensationTerms{
				RuleVersion: "rule/v1", Basis: domain.CompensateDeclaredValue, RatioBasisPoints: 8000, Currency: "USD", ParcelCapMinor: 6000,
			},
			declared:    domain.CompensationMoney{Currency: "USD", AmountMinor: 10000},
			conversions: []domain.OperatingConversion{usd}, rateless: map[string]bool{},
		},
		resolutions: &parcelResolutionDouble{resolutions: map[string]domain.CommercialResolutionReference{"PCL-1": resolution}},
		policies:    &settlementTermsDouble{terms: map[string]domain.AdoptedSettlementTerms{resolution.String(): terms}},
		accounts: &parcelAccountsDouble{accounts: map[string]domain.SettlementAccountID{
			parcelAccountKeyString(key): billValue(t, domain.NewSettlementAccountID, "account-1"),
		}},
		tenant: tenant, claimID: claimID,
	}
	books := &scopeBooksDouble{log: &fixture.log}
	world := fixture.compensationWorld
	fixture.handler, err = application.NewClaimCompensationHandler(application.ClaimCompensationDeps{
		Claims: world, Resolutions: fixture.resolutions, Terms: fixture.policies, Accounts: fixture.accounts, Rules: world,
		DeclaredValues: world, Weights: world, Freight: world, Conversions: world, Rates: world, Compensations: world,
		Balances: books, Books: books, PositionRaised: raisedPositionDouble{}, Downstream: world, Clock: fixedClock{at: compensationNow},
	})
	if err != nil {
		t.Fatal(err)
	}
	return fixture
}

func (fixture *compensationFixture) standing(t *testing.T, loss *domain.CompensationMoney) (application.CompensationStanding, application.LossRefusal) {
	t.Helper()
	standing, refusal, err := fixture.handler.Standing(t.Context(), fixture.tenant, application.CompensationQuery{Claim: fixture.claimID, Loss: loss})
	if err != nil {
		t.Fatal(err)
	}
	return standing, refusal
}

func (fixture *compensationFixture) decide(t *testing.T, change func(*application.DecideClaimCompensationCommand)) application.ClaimCompensationResult {
	t.Helper()
	command := application.DecideClaimCompensationCommand{
		TenantID: fixture.tenant, Claim: fixture.claimID, ConclusionVersion: 1, GoodsMinor: 43200,
		Method: domain.CompensationOffset, DecidedBy: "syn-operator",
	}
	if change != nil {
		change(&command)
	}
	result, err := fixture.handler.Decide(t.Context(), command)
	if err != nil {
		t.Fatal(err)
	}
	return result
}

// Covers: 照条款算出建议——申报货值打八折、封顶 60 美元、折成账户的人民币；按原样核定不用写依据，定下之后重算余额、交出。
func TestACompensationIsProposedFromTheTermsAndDecidedAsProposed(t *testing.T) {
	fixture := newCompensationFixture(t)
	standing, _ := fixture.standing(t, nil)
	if standing.Hold != "" || standing.Scope.Account().String() != "account-1" || standing.Scope.Currency().String() != "CNY" {
		t.Fatalf("全貌：停在 %q，账户 %s %s", standing.Hold, standing.Scope.Account(), standing.Scope.Currency())
	}
	if computed := standing.Computation; !computed.Complete() || computed.GoodsMinor != 43200 || computed.LossSource != domain.CompensationLossDeclared {
		t.Fatalf("建议 = %d（%s，%v），want 60 美元 = 432.00 元", computed.GoodsMinor, computed.LossSource, computed.Blocks)
	}
	if fixture.weightAsked != 0 {
		t.Fatal("条款不按重量封顶，却去取了重量")
	}

	result := fixture.decide(t, nil)
	if result.Outcome != application.ClaimCompensationDecided || len(result.Standing.Decisions) != 1 {
		t.Fatalf("核定 = %s %s，读回 %d 次", result.Outcome, result.Refusal, len(result.Standing.Decisions))
	}
	decided := result.Standing.Decisions[0].Compensation
	if decided.TotalMinor() != 43200 || !decided.DecidedAt().Equal(compensationNow.Truncate(time.Microsecond)) {
		t.Fatalf("定下 %d，时刻 %s", decided.TotalMinor(), decided.DecidedAt())
	}
	if len(fixture.handedOff) != 1 || fixture.handedOff[0].ID() != decided.ID() {
		t.Fatalf("交出 %d 份", len(fixture.handedOff))
	}
	if len(fixture.log) < 2 || fixture.log[0] != "scope:account-1" || fixture.log[len(fixture.log)-1] != "advance:account-1" {
		t.Fatalf("没有锁着作用域重算余额：%v", fixture.log)
	}
	if !fixture.ratesAsked[0].Equal(compensationNow) {
		t.Fatalf("汇率取的是 %s，want 核定这一刻", fixture.ratesAsked[0])
	}
}

// Covers: 此刻核定不了的各种情形各有名字，不拿一个猜的账户或数顶上。
func TestWhatHoldsACompensationIsNamed(t *testing.T) {
	for name, probe := range map[string]struct {
		change func(*compensationFixture)
		want   application.CompensationHold
	}{
		"还没有责任结论": {func(fixture *compensationFixture) { fixture.claim.Liability = domain.ClaimLiabilityPending }, application.CompensationHoldLiabilityPending},
		"责任不成立":   {func(fixture *compensationFixture) { fixture.claim.Liability = domain.ClaimLiabilityNotEstablished }, application.CompensationHoldNothingDue},
		"对象不是在册的包裹": {func(fixture *compensationFixture) {
			fixture.resolutions.resolutions = map[string]domain.CommercialResolutionReference{}
		}, application.CompensationHoldParcelUnresolved},
		"没采用结算政策": {func(fixture *compensationFixture) {
			fixture.policies.terms = map[string]domain.AdoptedSettlementTerms{}
		}, application.CompensationHoldPolicyNotAdopted},
		"应收账户没登记": {func(fixture *compensationFixture) {
			fixture.accounts.accounts = map[string]domain.SettlementAccountID{}
		}, application.CompensationHoldAccountNotRegistered},
	} {
		t.Run(name, func(t *testing.T) {
			fixture := newCompensationFixture(t)
			probe.change(fixture)
			if standing, _ := fixture.standing(t, nil); standing.Hold != probe.want {
				t.Fatalf("停在 %q，want %q", standing.Hold, probe.want)
			}
			if result := fixture.decide(t, nil); result.Outcome != application.ClaimCompensationHeld || len(fixture.handedOff) != 0 {
				t.Fatalf("核定 = %s，交出 %d 份", result.Outcome, len(fixture.handedOff))
			}
		})
	}

	fixture := newCompensationFixture(t)
	fixture.claimAbsent = true
	if _, _, err := fixture.handler.Standing(t.Context(), fixture.tenant, application.CompensationQuery{Claim: fixture.claimID}); !errors.Is(err, application.ErrClaimNotFound) {
		t.Fatalf("没有这一项索赔 err = %v", err)
	}
}

// Covers: 以申报货值为限——部分受损可以往下填，填的要写依据；往上填、换币种都不收。按凭据赔的只能由人填。
func TestTheEnteredLossIsBoundByTheBasis(t *testing.T) {
	fixture := newCompensationFixture(t)
	partial := &domain.CompensationMoney{Currency: "USD", AmountMinor: 5000}
	standing, refusal := fixture.standing(t, partial)
	if refusal != application.LossAccepted || standing.Computation.GoodsMinor != 28800 || standing.Computation.LossSource != domain.CompensationLossEntered {
		t.Fatalf("部分受损 = %d（%s，%q），want 288.00 元", standing.Computation.GoodsMinor, standing.Computation.LossSource, refusal)
	}
	withLoss := func(reason string) func(*application.DecideClaimCompensationCommand) {
		return func(command *application.DecideClaimCompensationCommand) {
			command.Loss, command.GoodsMinor, command.Reason = partial, 28800, reason
		}
	}
	if result := fixture.decide(t, withLoss("")); result.Refusal != application.CompensationRefusedReason {
		t.Fatalf("人填的货损没写依据 = %s %s", result.Outcome, result.Refusal)
	}
	if result := fixture.decide(t, withLoss("外包装破损，照拆箱照片定五成")); result.Outcome != application.ClaimCompensationDecided {
		t.Fatalf("写了依据 = %s %s", result.Outcome, result.Refusal)
	}

	for name, probe := range map[string]struct {
		loss domain.CompensationMoney
		want application.LossRefusal
	}{
		"超过申报货值": {domain.CompensationMoney{Currency: "USD", AmountMinor: 10001}, application.LossOverDeclared},
		"换了币种":   {domain.CompensationMoney{Currency: "EUR", AmountMinor: 1}, application.LossOverDeclared},
		"认不出的币种": {domain.CompensationMoney{Currency: "ZZZ", AmountMinor: 1}, application.LossCurrencyUnknown},
	} {
		if _, refusal := newCompensationFixture(t).standing(t, &probe.loss); refusal != probe.want {
			t.Fatalf("%s = %q，want %q", name, refusal, probe.want)
		}
	}
	if same, _ := newCompensationFixture(t).standing(t, &domain.CompensationMoney{Currency: "USD", AmountMinor: 10000}); same.Computation.LossSource != domain.CompensationLossDeclared {
		t.Fatalf("填的就是申报货值，不算人改过：%s", same.Computation.LossSource)
	}

	proven := newCompensationFixture(t)
	proven.terms = domain.CompensationTerms{RuleVersion: "rule/v1", Basis: domain.CompensateProvenValue, RatioBasisPoints: 10000}
	if standing, _ := proven.standing(t, nil); standing.Computation.GoodsKnown || standing.DeclaredValue.Currency != "" {
		t.Fatalf("按凭据赔却没等凭据就算了：%+v", standing.Computation)
	}
	if standing, _ := proven.standing(t, &domain.CompensationMoney{Currency: "USD", AmountMinor: 2000}); standing.Computation.GoodsMinor != 14400 {
		t.Fatalf("照凭据 20 美元 = %d，want 144.00 元", standing.Computation.GoodsMinor)
	}
}

// Covers: 页面打开之后结论变了、或别人已先定过，答已变化；取不到汇率时算不出来，有权的人写明依据可以定。
func TestAStaleOrUncomputableDecisionIsNotGuessedAt(t *testing.T) {
	fixture := newCompensationFixture(t)
	fixture.claim.ConclusionVersion = 2
	if result := fixture.decide(t, nil); result.Outcome != application.ClaimCompensationStale {
		t.Fatalf("结论变了 = %s", result.Outcome)
	}
	fixture.claim.ConclusionVersion = 1
	fixture.decide(t, nil)
	if result := fixture.decide(t, nil); result.Outcome != application.ClaimCompensationStale || len(result.Standing.Decisions) != 1 {
		t.Fatalf("别人先定过 = %s，读回 %d 次", result.Outcome, len(result.Standing.Decisions))
	}
	raced := newCompensationFixture(t)
	raced.taken = true
	if result := raced.decide(t, nil); result.Outcome != application.ClaimCompensationStale || len(raced.handedOff) != 0 {
		t.Fatalf("写的时候被抢先 = %s，交出 %d 份", result.Outcome, len(raced.handedOff))
	}

	rateless := newCompensationFixture(t)
	rateless.rateless["SYN-USD"] = true
	if standing, _ := rateless.standing(t, nil); standing.Computation.GoodsKnown {
		t.Fatalf("没有汇率却算出了 %d", standing.Computation.GoodsMinor)
	}
	if result := rateless.decide(t, nil); result.Refusal != application.CompensationRefusedReason {
		t.Fatalf("算不出来又没写依据 = %s %s", result.Outcome, result.Refusal)
	}
	if result := rateless.decide(t, func(command *application.DecideClaimCompensationCommand) { command.Reason = "照当日银行牌价折" }); result.Outcome != application.ClaimCompensationDecided {
		t.Fatalf("写了依据 = %s %s", result.Outcome, result.Refusal)
	}
}

// Covers: 改定替掉还没给出去的；同一时刻交接失败整笔上抛，不留一次没人知道的核定。
func TestARedecisionNamesWhatItReplaces(t *testing.T) {
	fixture := newCompensationFixture(t)
	first := fixture.decide(t, nil).Standing.Decisions[0].Compensation
	result := fixture.decide(t, func(command *application.DecideClaimCompensationCommand) {
		command.PriorDecisions, command.GoodsMinor, command.Reason = 1, 20000, "客户同意折价"
	})
	if result.Outcome != application.ClaimCompensationDecided || len(fixture.superseded) != 1 || fixture.superseded[0] != first.ID() {
		t.Fatalf("改定 = %s %s，替掉 %v", result.Outcome, result.Refusal, fixture.superseded)
	}
	if second := result.Standing.Decisions[1].Compensation; second.ID() == first.ID() || second.Sequence() != 2 {
		t.Fatalf("第二次核定用了 %s 第 %d 次", second.ID(), second.Sequence())
	}

	broken := newCompensationFixture(t)
	broken.handoffError = errors.New("outbox down")
	if _, err := broken.handler.Decide(t.Context(), application.DecideClaimCompensationCommand{
		TenantID: broken.tenant, Claim: broken.claimID, ConclusionVersion: 1, GoodsMinor: 43200, Method: domain.CompensationOffset, DecidedBy: "syn-operator",
	}); err == nil {
		t.Fatal("交不出去却答已核定")
	}
}

func TestTheCompensationHandlerRefusesMissingDependencies(t *testing.T) {
	if _, err := application.NewClaimCompensationHandler(application.ClaimCompensationDeps{}); !errors.Is(err, application.ErrNilDependency) {
		t.Fatalf("缺依赖却构造成功：%v", err)
	}
}
