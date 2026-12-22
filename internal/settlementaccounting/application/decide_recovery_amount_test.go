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

// recoveryWorld 顶齐核定应追偿金额要读的各口；货值、重量、汇率与赔给客户的数借核定赔付那一只。
type recoveryWorld struct {
	*compensationWorld
	matter    ports.RecoveryForAmount
	absent    bool
	suppliers []ports.ParcelSupplier
	agreed    domain.CompensationTerms
	unwritten bool
	decided   []domain.RecoveryAmount
	sent      []domain.RecoveryAmount
	raced     bool
}

func (world *recoveryWorld) LoadRecoveryForAmount(context.Context, domain.TenantID, domain.RecoveryMatterReference) (ports.RecoveryForAmount, bool, error) {
	return world.matter, !world.absent, nil
}

func (world *recoveryWorld) SuppliersOfParcel(context.Context, domain.TenantID, domain.ParcelReference) ([]ports.ParcelSupplier, error) {
	return world.suppliers, nil
}

func (world *recoveryWorld) SupplierCompensationTermsFor(
	_ context.Context, _ domain.TenantID, agreement, _ string,
) (domain.CompensationTerms, bool, error) {
	terms := world.agreed
	terms.RuleVersion = agreement
	return terms, !world.unwritten, nil
}

func (world *recoveryWorld) ListRecoveryAmounts(context.Context, domain.TenantID, domain.RecoveryMatterReference) ([]domain.RecoveryAmount, error) {
	return world.decided, nil
}

func (world *recoveryWorld) SaveRecoveryAmount(_ context.Context, _ domain.TenantID, amount domain.RecoveryAmount, _ time.Time) (ports.RecoveryAmountSaveOutcome, error) {
	if world.raced {
		return ports.RecoveryAmountSequenceTaken, nil
	}
	world.decided = append(world.decided, amount)
	return ports.RecoveryAmountSaved, nil
}

func (world *recoveryWorld) HandOffRecoveryAmount(_ context.Context, _ domain.TenantID, amount domain.RecoveryAmount, _ time.Time) error {
	world.sent = append(world.sent, amount)
	return nil
}

type recoveryFixture struct {
	*recoveryWorld
	handler *application.RecoveryAmountHandler
	matter  domain.RecoveryMatterReference
	tenant  domain.TenantID
}

// newRecoveryFixture：包裹 PCL-1 由 SYN-CARRIER-1 承运，收了 30.00 美元；它的协议照申报货值（100.00 美元）赔五成、退全部运费。
func newRecoveryFixture(t *testing.T) *recoveryFixture {
	t.Helper()
	shared := newCompensationFixture(t)
	world := &recoveryWorld{
		compensationWorld: shared.compensationWorld,
		matter: ports.RecoveryForAmount{
			Parcel: "PCL-1", Kind: "LOSS", Counterparty: "SYN-CARRIER-1", Agreement: "SYN-AGREEMENT-01/v2", LegalEntity: "SYN-LE-01",
			Claim: &shared.claimID,
		},
		suppliers: []ports.ParcelSupplier{
			{Supplier: "SYN-CARRIER-1", Agreement: "SYN-AGREEMENT-01/v2", LegalEntity: "SYN-LE-01", Costs: []ports.ParcelSupplierCost{
				{Source: "COST-1", FeeItem: "SYN-FEE-FREIGHT", Currency: "USD", AmountMinor: 2500, Parcels: 1},
				{Source: "ADJUST-1", Currency: "USD", AmountMinor: 500, Parcels: 1},
			}},
			{Supplier: "SYN-CARRIER-1", Agreement: "SYN-AGREEMENT-01/v1", LegalEntity: "SYN-LE-01", Costs: []ports.ParcelSupplierCost{
				{Source: "COST-OLD", Currency: "USD", AmountMinor: 9900, Parcels: 1}}},
			{Supplier: "SYN-CARRIER-2", Agreement: "SYN-AGREEMENT-01/v2", LegalEntity: "SYN-LE-01", Costs: []ports.ParcelSupplierCost{
				{Source: "COST-OTHER", Currency: "USD", AmountMinor: 9900, Parcels: 1}}},
		},
		agreed: domain.CompensationTerms{Basis: domain.CompensateDeclaredValue, RatioBasisPoints: 5000, FreightRefundBasisPoints: 10000},
	}
	handler, err := application.NewRecoveryAmountHandler(application.RecoveryAmountDeps{
		Matters: world, Suppliers: world, Terms: world, DeclaredValues: world, Weights: world, Conversions: world, Rates: world,
		Amounts: world, Compensations: world, Downstream: world, Clock: fixedClock{at: compensationNow},
	})
	if err != nil {
		t.Fatal(err)
	}
	return &recoveryFixture{recoveryWorld: world, handler: handler, matter: fundsRef(t, domain.NewRecoveryMatterReference, "RM-1"), tenant: shared.tenant}
}

func (fixture *recoveryFixture) standing(t *testing.T, change func(*application.RecoveryAmountQuery)) application.RecoveryAmountStanding {
	t.Helper()
	query := application.RecoveryAmountQuery{Matter: fixture.matter, Customers: domain.NewCustomerVisibility(true, nil)}
	if change != nil {
		change(&query)
	}
	standing, _, err := fixture.handler.Standing(t.Context(), fixture.tenant, query)
	if err != nil {
		t.Fatal(err)
	}
	return standing
}

func (fixture *recoveryFixture) decide(t *testing.T, change func(*application.DecideRecoveryAmountCommand)) application.RecoveryAmountResult {
	t.Helper()
	command := application.DecideRecoveryAmountCommand{
		TenantID: fixture.tenant, Matter: fixture.matter, PriorDecisions: len(fixture.decided), GoodsMinor: 5000, FreightMinor: 3000,
		DecidedBy: "syn-operator",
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

// Covers: 照那家供应商那一版协议算——赔申报货值五成、退它凭这一版为这件收的钱（别的版、别家的不算）；照算核定不写依据，定下交给追偿那一侧。
func TestARecoveryAmountFollowsTheAgreementOfTheSupplierThatServed(t *testing.T) {
	fixture := newRecoveryFixture(t)
	standing := fixture.standing(t, nil)
	if standing.Hold != "" || standing.Currency != "USD" || !standing.Computation.Complete() ||
		standing.Computation.GoodsMinor != 5000 || standing.Computation.FreightMinor != 3000 {
		t.Fatalf("建议 = %s %d + %d（停在 %q，%v），要 50.00 + 30.00 美元", standing.Currency,
			standing.Computation.GoodsMinor, standing.Computation.FreightMinor, standing.Hold, standing.Computation.Blocks)
	}
	result := fixture.decide(t, nil)
	if result.Outcome != application.RecoveryAmountDecided || len(result.Standing.Decisions) != 1 || len(fixture.sent) != 1 {
		t.Fatalf("核定 = %s %s，交出 %d 封", result.Outcome, result.Refusal, len(fixture.sent))
	}
	sent := fixture.sent[0]
	if sent.TotalMinor() != 8000 || sent.Basis() != "SYN-AGREEMENT-01/v2" || sent.LegalEntity().String() != "SYN-LE-01" ||
		!sent.DecidedAt().Equal(compensationNow.Truncate(time.Microsecond)) {
		t.Fatalf("交出的 = %d %s %s %s", sent.TotalMinor(), sent.Basis(), sent.LegalEntity(), sent.DecidedAt())
	}
}

// Covers: 已经不追的、对方已经认可的核定不了，也不摆一份算出来的数；没有这一项另答。
func TestAClosedOrAcceptedRecoveryHoldsItsAmount(t *testing.T) {
	fixture := newRecoveryFixture(t)
	for hold, change := range map[application.RecoveryAmountHold]func(*ports.RecoveryForAmount){
		application.RecoveryAmountHoldClosed:   func(matter *ports.RecoveryForAmount) { matter.Closed = true },
		application.RecoveryAmountHoldAccepted: func(matter *ports.RecoveryForAmount) { matter.Accepted = true },
	} {
		probe := newRecoveryFixture(t)
		change(&probe.recoveryWorld.matter)
		if standing := probe.standing(t, nil); standing.Hold != hold || standing.Computation.GoodsMinor != 0 {
			t.Errorf("停在 %q（算出 %d），要 %q", standing.Hold, standing.Computation.GoodsMinor, hold)
		}
		if result := probe.decide(t, nil); result.Outcome != application.RecoveryAmountHeld || len(probe.sent) != 0 {
			t.Errorf("%s 仍核定了：%s", hold, result.Outcome)
		}
	}
	fixture.absent = true
	if _, _, err := fixture.handler.Standing(t.Context(), fixture.tenant, application.RecoveryAmountQuery{Matter: fixture.matter}); !errors.Is(err, application.ErrRecoveryMatterNotFound) {
		t.Fatalf("没有这一项：err = %v", err)
	}
}

// Covers: 用哪种币——人选了照选的；没选依次取上一次核定、对方收费、条款、货值、本位币；都没有就停下来等人选。
func TestTheRecoveryCurrencyFallsBackInOrder(t *testing.T) {
	fixture := newRecoveryFixture(t)
	if got := fixture.standing(t, func(query *application.RecoveryAmountQuery) { query.Currency = "EUR" }).Currency; got != "EUR" {
		t.Fatalf("人选的是 EUR，用了 %s", got)
	}
	fixture.suppliers = nil
	fixture.agreed.Currency, fixture.agreed.ParcelCapMinor = "EUR", 9000
	if got := fixture.standing(t, nil).Currency; got != "EUR" {
		t.Fatalf("没收过费时用了 %s，要条款写的 EUR", got)
	}
	fixture.agreed.Currency, fixture.agreed.ParcelCapMinor = "", 0
	if got := fixture.standing(t, nil).Currency; got != "USD" {
		t.Fatalf("条款没写时用了 %s，要货值的 USD", got)
	}
	fixture.absence, fixture.declared = ports.DeclaredValueNotDeclared, domain.CompensationMoney{}
	if got := fixture.standing(t, nil).Currency; got != "CNY" {
		t.Fatalf("没报货值时用了 %s，要本位币 CNY", got)
	}
	fixture.conversions = nil
	if standing := fixture.standing(t, nil); standing.Hold != application.RecoveryAmountHoldCurrency {
		t.Fatalf("说不出币种时停在 %q", standing.Hold)
	}
	if result := fixture.decide(t, func(command *application.DecideRecoveryAmountCommand) { command.Currency = "SYN" }); result.Refusal != application.RecoveryAmountRefusedCurrency {
		t.Fatalf("认不出的币种 = %s %s", result.Outcome, result.Refusal)
	}
}

// Covers: 不凭协议追的（保险方、没写条款的）由人定数并写依据，凭什么写进核定；它没有可退的运费。
func TestARecoveryWithoutAnAgreementIsDecidedByAPersonWithGrounds(t *testing.T) {
	fixture := newRecoveryFixture(t)
	fixture.recoveryWorld.matter.Agreement, fixture.recoveryWorld.matter.Counterparty, fixture.recoveryWorld.matter.Grounds = "", "SYN-INSURER-1", "SYN-POLICY-7"
	if standing := fixture.standing(t, nil); standing.Computation.Complete() || standing.Computation.FreightMinor != 0 {
		t.Fatalf("没有条款却算出了 %+v", standing.Computation)
	}
	if result := fixture.decide(t, nil); result.Refusal != application.RecoveryAmountRefusedReason {
		t.Fatalf("没写依据 = %s %s", result.Outcome, result.Refusal)
	}
	result := fixture.decide(t, func(command *application.DecideRecoveryAmountCommand) { command.Reason = "保单每件限额" })
	if result.Outcome != application.RecoveryAmountDecided || fixture.sent[0].Basis() != "SYN-POLICY-7" {
		t.Fatalf("核定 = %s %s，凭 %q", result.Outcome, result.Refusal, fixture.sent[0].Basis())
	}
}

// Covers: 页面打开之后别人先定了，答已变化；定成零、原样再定、填的货损超过申报货值各指名不成立的是哪一件。
func TestARecoveryDecisionIsRefusedByName(t *testing.T) {
	fixture := newRecoveryFixture(t)
	if result := fixture.decide(t, func(command *application.DecideRecoveryAmountCommand) { command.PriorDecisions = 1 }); result.Outcome != application.RecoveryAmountStale {
		t.Fatalf("次数对不上 = %s", result.Outcome)
	}
	fixture.raced = true
	if result := fixture.decide(t, nil); result.Outcome != application.RecoveryAmountStale || len(fixture.sent) != 0 {
		t.Fatalf("撞上同一次 = %s，交出 %d 封", result.Outcome, len(fixture.sent))
	}
	fixture.raced = false
	for want, change := range map[application.RecoveryAmountRefusal]func(*application.DecideRecoveryAmountCommand){
		application.RecoveryAmountRefusedNothing: func(command *application.DecideRecoveryAmountCommand) {
			command.GoodsMinor, command.FreightMinor, command.Reason = 0, 0, "不追"
		},
		application.RecoveryAmountRefusedInvalid: func(command *application.DecideRecoveryAmountCommand) { command.GoodsMinor = -1 },
		application.RecoveryAmountRefusedReason:  func(command *application.DecideRecoveryAmountCommand) { command.GoodsMinor = 1 },
		application.RecoveryAmountRefusedLossOverLimit: func(command *application.DecideRecoveryAmountCommand) {
			command.Loss = &domain.CompensationMoney{Currency: "USD", AmountMinor: 10001}
		},
	} {
		if result := fixture.decide(t, change); result.Outcome != application.RecoveryAmountRefused || result.Refusal != want {
			t.Errorf("= %s %s，要 %s", result.Outcome, result.Refusal, want)
		}
	}
	if result := fixture.decide(t, nil); result.Outcome != application.RecoveryAmountDecided {
		t.Fatalf("照算核定 = %s %s", result.Outcome, result.Refusal)
	}
	if result := fixture.decide(t, func(command *application.DecideRecoveryAmountCommand) { command.Reason = "再来" }); result.Refusal != application.RecoveryAmountRefusedUnchanged {
		t.Fatalf("原样再定 = %s %s", result.Outcome, result.Refusal)
	}
}

// Covers: 赔了客户多少只摆出来参照，不进应追偿的数：客户那边赔多赔少，向供应商要的照协议不变。
func TestWhatTheCustomerWasPaidDoesNotMoveTheRecovery(t *testing.T) {
	fixture := newRecoveryFixture(t)
	before := fixture.standing(t, nil)
	shared := newCompensationFixture(t)
	shared.decide(t, nil)
	fixture.compensationWorld.stored = shared.stored
	after := fixture.standing(t, nil)
	if after.PaidToCustomer.AmountMinor != 43200 || after.PaidToCustomer.Currency != "CNY" {
		t.Fatalf("赔给客户的 = %+v", after.PaidToCustomer)
	}
	if before.Computation.GoodsMinor != after.Computation.GoodsMinor || before.PaidToCustomer.AmountMinor != 0 {
		t.Fatalf("应追偿随赔付变了：%d → %d", before.Computation.GoodsMinor, after.Computation.GoodsMinor)
	}

	// 看不见那家客户的人照样看得见该向供应商追多少，看不见赔给客户多少。
	narrowed := fixture.standing(t, func(query *application.RecoveryAmountQuery) {
		query.Customers = domain.NewCustomerVisibility(false, []string{"SYN-OTHER-CUSTOMER"})
	})
	if narrowed.PaidToCustomer != (domain.CompensationMoney{}) || narrowed.Computation.GoodsMinor != after.Computation.GoodsMinor {
		t.Fatalf("看不见那家客户的人读到 = %+v", narrowed.PaidToCustomer)
	}
}

type acknowledgementsDouble struct {
	standing *domain.RecoveryAcknowledgement
	writes   int
}

func (double *acknowledgementsDouble) FindRecoveryAcknowledgement(
	context.Context, domain.TenantID, domain.RecoveryMatterReference,
) (domain.RecoveryAcknowledgement, bool, error) {
	if double.standing == nil {
		return domain.RecoveryAcknowledgement{}, false, nil
	}
	return *double.standing, true, nil
}

func (double *acknowledgementsDouble) RecordRecoveryAcknowledgement(
	_ context.Context, _ domain.TenantID, acknowledgement domain.RecoveryAcknowledgement, _ time.Time,
) (bool, error) {
	double.writes++
	if double.standing != nil && double.standing.Response >= acknowledgement.Response {
		return false, nil
	}
	double.standing = &acknowledgement
	return true, nil
}

// Covers: 认可多少记成要收的钱；先认后拒归零并留着先前的币种；没认可过的拒赔没有要记的；晚到的旧答复不是错。
func TestAVerdictBecomesWhatIsToBeCollected(t *testing.T) {
	store := &acknowledgementsDouble{}
	handler, err := application.NewRecordRecoveryAcknowledgementHandler(store, fixedClock{at: compensationNow})
	if err != nil {
		t.Fatal(err)
	}
	verdict := func(response int, currency string, accepted int64, sequence int) application.RecoveryVerdict {
		return application.RecoveryVerdict{
			TenantID: fundsRef(t, domain.NewTenantID, "tenant-1"), Matter: fundsRef(t, domain.NewRecoveryMatterReference, "RM-1"), Response: response,
			Parcel: fundsRef(t, domain.NewParcelReference, "PCL-1"), Counterparty: fundsRef(t, domain.NewRecoveryCounterpartyReference, "SYN-CARRIER-1"),
			LegalEntity: fundsRef(t, domain.NewLegalEntityReference, "SYN-LE-01"), Reference: "SYN-LETTER", Currency: currency,
			AcceptedMinor: accepted, AmountSequence: sequence, RespondedAt: compensationNow,
		}
	}
	if err := handler.Record(t.Context(), verdict(1, "", 0, 0)); err != nil || store.writes != 0 {
		t.Fatalf("没认可过的拒赔写了 %d 次（%v）", store.writes, err)
	}
	if err := handler.Record(t.Context(), verdict(2, "USD", 6000, 1)); err != nil || store.standing.AcknowledgedMinor != 6000 {
		t.Fatalf("认可 = %+v（%v）", store.standing, err)
	}
	if err := handler.Record(t.Context(), verdict(1, "USD", 100, 1)); err != nil || store.standing.AcknowledgedMinor != 6000 {
		t.Fatalf("晚到的旧答复 = %+v（%v）", store.standing, err)
	}
	if err := handler.Record(t.Context(), verdict(3, "", 0, 0)); err != nil || store.standing.AcknowledgedMinor != 0 ||
		store.standing.Currency.String() != "USD" || store.standing.AmountSequence != 1 {
		t.Fatalf("先认后拒 = %+v（%v）", store.standing, err)
	}
	if err := handler.Record(t.Context(), verdict(4, "USD", 500, 0)); !errors.Is(err, domain.ErrInvalidRecoveryAcknowledgement) {
		t.Fatalf("没说认的是哪一次核定：err = %v", err)
	}
}
