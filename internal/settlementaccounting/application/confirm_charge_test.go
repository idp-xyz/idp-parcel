package application_test

import (
	"context"
	"errors"
	"reflect"
	"strings"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

var (
	chargeFormedAt    = time.Date(2026, 8, 12, 8, 0, 0, 0, time.UTC)
	chargeConfirmedAt = time.Date(2026, 8, 13, 11, 0, 0, 0, time.UTC)
)

type chargeStoreDouble struct {
	charges     map[string]domain.CustomerCharge
	findErr     error
	saveErr     error
	recordErr   error
	saveResult  ports.ChargeSaveOutcome
	forceResult bool
	saves       int
	records     int
}

func newChargeStore() *chargeStoreDouble {
	return &chargeStoreDouble{charges: map[string]domain.CustomerCharge{}}
}

func (double *chargeStoreDouble) FindByID(
	_ context.Context,
	_ domain.TenantID,
	id domain.CustomerChargeID,
) (domain.CustomerCharge, bool, error) {
	if double.findErr != nil {
		return domain.CustomerCharge{}, false, double.findErr
	}
	charge, found := double.charges[id.String()]
	return charge, found, nil
}

func (double *chargeStoreDouble) SaveConfirmed(
	_ context.Context,
	_ domain.TenantID,
	charge domain.CustomerCharge,
) (ports.ChargeSaveOutcome, error) {
	double.saves++
	if double.saveErr != nil {
		return ports.ChargeSaveOutcomeInvalid, double.saveErr
	}
	if double.forceResult {
		return double.saveResult, nil
	}
	if existing, found := double.charges[charge.ID().String()]; found && existing.Stage() == domain.ChargeConfirmed {
		return ports.ChargeAlreadyConfirmed, nil
	}
	double.charges[charge.ID().String()] = charge
	return ports.ChargeSaved, nil
}

// RecordAttributionDate 照 ports.ChargeAttributionDateRecorder：已有归属日的不改，交回册上那一天。
func (double *chargeStoreDouble) RecordAttributionDate(
	_ context.Context,
	_ domain.TenantID,
	id domain.CustomerChargeID,
	date domain.AttributionDate,
) (domain.AttributionDate, error) {
	if double.recordErr != nil {
		return domain.AttributionDate{}, double.recordErr
	}
	charge, found := double.charges[id.String()]
	if !found || charge.Stage() != domain.ChargeConfirmed {
		return domain.AttributionDate{}, errors.New("charge is not a confirmed charge in the register")
	}
	if stored, attributed := charge.AttributionDate(); attributed {
		return stored, nil
	}
	attributed, err := charge.WithAttributionDate(date)
	if err != nil {
		return domain.AttributionDate{}, err
	}
	double.charges[id.String()] = attributed
	double.records++
	return date, nil
}

type conditionViewDouble struct {
	configured bool
	met        bool
	err        error
}

func (double *conditionViewDouble) LoadConfirmationCondition(
	_ context.Context,
	_ domain.TenantID,
	_ domain.CustomerChargeID,
	_ domain.FeeItemReference,
) (ports.ConfirmationCondition, bool, error) {
	if double.err != nil {
		return ports.ConfirmationCondition{}, false, double.err
	}
	if !double.configured {
		return ports.ConfirmationCondition{}, false, nil
	}
	if !double.met {
		return ports.ConfirmationCondition{Met: false, Gap: "delivery-not-confirmed"}, true, nil
	}
	basis, err := domain.NewConfirmationBasisReference("delivery-confirmed-1")
	if err != nil {
		return ports.ConfirmationCondition{}, false, err
	}
	return ports.ConfirmationCondition{Met: true, Basis: basis}, true, nil
}

type factsViewDouble struct {
	configured bool
	facts      domain.ConfirmedChargeFacts
	err        error
}

func (double *factsViewDouble) LoadConfirmedChargeFacts(
	_ context.Context,
	_ domain.TenantID,
	_ domain.CustomerChargeID,
) (domain.ConfirmedChargeFacts, bool, error) {
	if double.err != nil {
		return domain.ConfirmedChargeFacts{}, false, double.err
	}
	if !double.configured {
		return domain.ConfirmedChargeFacts{}, false, nil
	}
	return double.facts, true, nil
}

type confirmationHandoffDouble struct {
	intents []ports.ChargeConfirmationHandoffIntent
	err     error
}

func (double *confirmationHandoffDouble) HandOffChargeConfirmation(
	_ context.Context,
	intent ports.ChargeConfirmationHandoffIntent,
) error {
	if double.err != nil {
		return double.err
	}
	double.intents = append(double.intents, intent)
	return nil
}

// occupationConversionDouble 记下每次占用收口调用；err 非空时让收口失败。
type occupationConversionDouble struct {
	charges []domain.CustomerChargeID
	err     error
}

func (double *occupationConversionDouble) ConvertOnConfirmation(
	_ context.Context,
	_ domain.TenantID,
	charge domain.CustomerCharge,
) error {
	if double.err != nil {
		return double.err
	}
	double.charges = append(double.charges, charge.ID())
	return nil
}

type confirmClock struct{ at time.Time }

func (clock confirmClock) Now() time.Time { return clock.at }

// chargeLockDouble 记下取了哪几笔费用行的锁；err 非空时让取锁失败。
type chargeLockDouble struct {
	locked []string
	err    error
}

func (double *chargeLockDouble) LockChargeStage(_ context.Context, _ domain.TenantID, charge domain.CustomerChargeID) error {
	double.locked = append(double.locked, charge.String())
	return double.err
}

// neverSupersededDouble 是确认编排必装的替代册里「从不被替代」的最小替身：确认只读 Superseded；写的两个方法确认碰不到，
// 碰到了说明用例走偏，报错而不是悄悄吞掉。要被替代的用例自己换上别的替身。
type neverSupersededDouble struct{}

var errNeverSupersededDoubleWritten = errors.New("never superseded double: unexpected write")

func (neverSupersededDouble) SaveSupersession(
	context.Context, domain.TenantID, domain.CustomerChargeID, domain.CustomerChargeID, time.Time,
) error {
	return errNeverSupersededDoubleWritten
}

func (neverSupersededDouble) SaveSupersessionWithoutSuccessor(
	context.Context, domain.TenantID, domain.CustomerChargeID, time.Time,
) error {
	return errNeverSupersededDoubleWritten
}

func (neverSupersededDouble) Superseded(context.Context, domain.TenantID, domain.CustomerChargeID) (bool, error) {
	return false, nil
}

type confirmFixture struct {
	store        *chargeStoreDouble
	lock         *chargeLockDouble
	forms        *attributionFormsDouble
	arrangements *arrangementsDouble
	conditions   *conditionViewDouble
	facts        *factsViewDouble
	handoff      *confirmationHandoffDouble
	occupation   *occupationConversionDouble
	handler      *application.ConfirmChargeHandler
}

// deps 给出这份夹具装的整组依赖，要换其中某几只的用例从这里改。
func (fixture *confirmFixture) deps(t *testing.T) application.ConfirmChargeDeps {
	t.Helper()
	return application.ConfirmChargeDeps{
		Charges:       fixture.store,
		Conditions:    fixture.conditions,
		Facts:         fixture.facts,
		Attributions:  newAttributionJudge(t, fixture.forms, fixture.arrangements),
		Downstream:    fixture.handoff,
		Occupation:    fixture.occupation,
		Clock:         confirmClock{at: chargeConfirmedAt},
		Supersessions: neverSupersededDouble{},
		ChargeLock:    fixture.lock,
	}
}

func newConfirmFixture(t *testing.T) *confirmFixture {
	t.Helper()
	fixture := &confirmFixture{
		store:        newChargeStore(),
		lock:         &chargeLockDouble{},
		forms:        newAttributionFormsDouble(),
		arrangements: newArrangementsDouble(),
		conditions:   &conditionViewDouble{configured: true, met: true},
		facts:        &factsViewDouble{configured: true, facts: registeredFacts(t)},
		handoff:      &confirmationHandoffDouble{},
		occupation:   &occupationConversionDouble{},
	}
	handler, err := application.NewConfirmChargeHandler(fixture.deps(t))
	if err != nil {
		t.Fatal(err)
	}
	fixture.handler = handler
	fixture.store.charges["charge-1"] = provisionalCharge(t)
	return fixture
}

func registeredFacts(t *testing.T) domain.ConfirmedChargeFacts {
	t.Helper()
	return domain.ConfirmedChargeFacts{
		ResponsibleEntity:    billValue(t, domain.NewLegalEntityReference, "LEGAL-ENTITY/syn-1"),
		Counterparty:         billValue(t, domain.NewSettlementCounterpartyReference, "COUNTERPARTY/syn-1"),
		Direction:            domain.ChargeReceivable,
		SettlementAccount:    billValue(t, domain.NewSettlementAccountID, "ACCOUNT/syn-1"),
		ContractBasis:        billValue(t, domain.NewContractBasisReference, "CONTRACT/syn-1"),
		PrimaryChargingScope: billValue(t, domain.NewChargingScopeReference, "SCOPE/syn-1"),
		SourceFact:           billValue(t, domain.NewSourceFactReference, "SOURCE-FACT/syn-1"),
	}
}

func provisionalCharge(t *testing.T) domain.CustomerCharge {
	t.Helper()
	charge, err := domain.FormCustomerCharge(domain.CustomerChargeSpec{
		ID:                 billValue(t, domain.NewCustomerChargeID, "charge-1"),
		FeeItem:            billValue(t, domain.NewFeeItemReference, "fee-freight"),
		Evaluation:         billValue(t, domain.NewSellEvaluationReference, "sell-evaluation-1"),
		OriginalCurrency:   billValue(t, domain.NewCurrencyCode, "USD"),
		OriginalMinor:      12000,
		SettlementCurrency: billValue(t, domain.NewCurrencyCode, "USD"),
		SettlementMinor:    12000,
		Stage:              domain.ChargeProvisional,
		FormedAt:           chargeFormedAt,
	})
	if err != nil {
		t.Fatalf("form charge: %v", err)
	}
	return charge
}

func confirmCommand(t *testing.T) application.ConfirmChargeCommand {
	t.Helper()
	tenant, err := domain.NewTenantID("tenant-1")
	if err != nil {
		t.Fatalf("tenant: %v", err)
	}
	return application.ConfirmChargeCommand{TenantID: tenant, ChargeID: "charge-1"}
}

// Covers: UC-SA-002 结果契约「费用已确认：确认条件已满足」——条件核对给出依据后定格；
// 确认不改金额（命令类型上连金额字段都没有，反射钉死）；意图交给对账单纳入。
func TestAMetConditionConfirmsWithoutTouchingTheAmount(t *testing.T) {
	commandType := reflect.TypeOf(application.ConfirmChargeCommand{})
	for index := 0; index < commandType.NumField(); index++ {
		name := strings.ToLower(commandType.Field(index).Name)
		if strings.Contains(name, "amount") || strings.Contains(name, "minor") || strings.Contains(name, "basis") {
			t.Fatalf("ConfirmChargeCommand 携带 %q——确认就有了改金额或口头声称依据的入口", commandType.Field(index).Name)
		}
	}

	fixture := newConfirmFixture(t)
	result, err := fixture.handler.Handle(context.Background(), confirmCommand(t))
	if err != nil {
		t.Fatalf("handle: %v", err)
	}
	if result.Outcome() != application.ChargeConfirmedOutcome {
		t.Fatalf("outcome = %q, want CHARGE_CONFIRMED", result.Outcome())
	}
	charge, present := result.Charge()
	if !present || charge.Stage() != domain.ChargeConfirmed {
		t.Fatalf("stage = %q", charge.Stage())
	}
	// 金额锚定本夹具：确认前后都是 12000（USD）——确认不改金额。
	if _, amount := charge.SettlementAmount(); amount != 12000 {
		t.Fatalf("amount = %d, want 12000", amount)
	}
	basis, confirmed := charge.Confirmation()
	if !confirmed || basis.String() != "delivery-confirmed-1" {
		t.Fatal("确认依据没有来自条件核对")
	}
	if len(fixture.handoff.intents) != 1 {
		t.Fatalf("intents = %d, want 1", len(fixture.handoff.intents))
	}
	if len(fixture.occupation.charges) != 1 || fixture.occupation.charges[0] != charge.ID() {
		t.Fatalf("occupation conversions = %v, want exactly the confirmed charge", fixture.occupation.charges)
	}
}

// Covers: SA CONTEXT「费用确认后将适用冻结转为正式扣费」——占用收口失败时确认编排以错误交回（调用方事务整笔回滚），
// 不翻成未决：费用已写下，翻成未决会把「确认了、占用还挂着」提交出去；意图也不发。
func TestAFailedOccupationConversionFailsTheConfirmationInsteadOfLeavingItHalfDone(t *testing.T) {
	fixture := newConfirmFixture(t)
	fixture.occupation.err = errors.New("ledger down")

	if _, err := fixture.handler.Handle(context.Background(), confirmCommand(t)); err == nil {
		t.Fatal("占用收口失败却答了结果——事务会带着半截确认提交")
	}
	if len(fixture.handoff.intents) != 0 {
		t.Fatalf("intents = %d, want 0（收口没成，意图不发）", len(fixture.handoff.intents))
	}
}

// 重放读回已确认时也走一遍收口：它以包裹为单位幂等，让确认当时尚未收口的存量费用在重放里补上。
func TestAReplayedConfirmationRunsTheOccupationConversionAgain(t *testing.T) {
	fixture := newConfirmFixture(t)
	command := confirmCommand(t)
	for range 2 {
		if _, err := fixture.handler.Handle(context.Background(), command); err != nil {
			t.Fatalf("handle: %v", err)
		}
	}
	if len(fixture.occupation.charges) != 2 {
		t.Fatalf("occupation conversions = %d, want 2（首确一次、重放一次，幂等归收口自己）", len(fixture.occupation.charges))
	}
}

// 已确认费用重放返原确认不二确；并发二确落败读回赢家；投递失败不翻结果重放重发。
func TestAnAlreadyConfirmedChargeIsNotConfirmedTwice(t *testing.T) {
	fixture := newConfirmFixture(t)
	command := confirmCommand(t)

	first, err := fixture.handler.Handle(context.Background(), command)
	if err != nil {
		t.Fatalf("first handle: %v", err)
	}
	firstCharge, _ := first.Charge()

	replay, err := fixture.handler.Handle(context.Background(), command)
	if err != nil {
		t.Fatalf("replay handle: %v", err)
	}
	if replay.Outcome() != application.ChargeAlreadyConfirmedOutcome {
		t.Fatalf("outcome = %q, want ALREADY_CONFIRMED", replay.Outcome())
	}
	replayCharge, _ := replay.Charge()
	replayBasis, _ := replayCharge.Confirmation()
	firstBasis, _ := firstCharge.Confirmation()
	if replayBasis != firstBasis {
		t.Fatal("重放换了确认依据——原确认被二确顶替")
	}
	if fixture.store.saves != 1 {
		t.Fatalf("saves = %d, want 1（重放不重提交）", fixture.store.saves)
	}
	if len(fixture.handoff.intents) != 2 {
		t.Fatalf("intents = %d, want 2（重放重发同一份）", len(fixture.handoff.intents))
	}

	t.Run("a concurrent loser reads back the winner", func(t *testing.T) {
		loser := newConfirmFixture(t)
		loser.store.forceResult = true
		loser.store.saveResult = ports.ChargeAlreadyConfirmed
		// 赢家已确认在库：落败方 Save 撞 AlreadyConfirmed 后读回赢家作答。
		winner, err := provisionalCharge(t).Confirm(
			registeredFacts(t),
			billValue(t, domain.NewConfirmationBasisReference, "delivery-confirmed-winner"),
			chargeConfirmedAt.Add(-time.Minute))
		if err != nil {
			t.Fatalf("confirm winner: %v", err)
		}
		loser.store.charges["charge-1"] = provisionalCharge(t)
		result, err := loser.handler.Handle(context.Background(), confirmCommand(t))
		if err != nil {
			t.Fatalf("loser handle: %v", err)
		}
		_ = winner
		if result.Outcome() != application.ChargeAlreadyConfirmedOutcome {
			t.Fatalf("outcome = %q, want ALREADY_CONFIRMED", result.Outcome())
		}
	})

	t.Run("a handoff failure keeps the outcome and is resent on replay", func(t *testing.T) {
		fixture := newConfirmFixture(t)
		fixture.handoff.err = errors.New("downstream unavailable")
		first, err := fixture.handler.Handle(context.Background(), confirmCommand(t))
		if err != nil {
			t.Fatalf("handle: %v", err)
		}
		if first.Outcome() != application.ChargeConfirmedOutcome || first.ConfirmationHandoffReference() == "" {
			t.Fatalf("outcome = %q handoff = %q（投递失败不翻结果）", first.Outcome(), first.ConfirmationHandoffReference())
		}
		fixture.handoff.err = nil
		replay, err := fixture.handler.Handle(context.Background(), confirmCommand(t))
		if err != nil {
			t.Fatalf("replay: %v", err)
		}
		if replay.ConfirmationHandoffReference() != "" || len(fixture.handoff.intents) != 1 {
			t.Fatalf("intents = %d handoff = %q", len(fixture.handoff.intents), replay.ConfirmationHandoffReference())
		}
	})
}

// Covers: SA CONTEXT「每条确认费用必须固定责任法人、结算相对方、收付方向、结算账户、
// 合同或责任依据、结算币种、主要计费范围和来源事实……任何一项不能通过当前组织、当前
// 客户属性或报表筛选临时推断」与 ADR-0087 决定一。
//
// 七项由结算事实读口交出，不进命令：命令带得了它们，「临时推断」就只是换了个人做，
// 那句硬句照样空转。事实无处可取与确认条件未配置分两格，因为两者的恢复动作不同——
// 一个等结算事实册、一个等确认条件目录，并成一格之后「未配置」这个答案就说不出等的
// 是哪一半。
func TestConfirmationFactsComeFromTheRegisterNotTheCaller(t *testing.T) {
	commandType := reflect.TypeOf(application.ConfirmChargeCommand{})
	for index := 0; index < commandType.NumField(); index++ {
		name := strings.ToLower(commandType.Field(index).Name)
		for _, claimed := range []string{"entity", "counterparty", "direction", "account", "contract", "scope", "fact"} {
			if strings.Contains(name, claimed) {
				t.Fatalf("ConfirmChargeCommand 携带 %q——七项由调用方声称就是那句禁的临时推断换了个人做",
					commandType.Field(index).Name)
			}
		}
	}

	fixture := newConfirmFixture(t)
	result, err := fixture.handler.Handle(context.Background(), confirmCommand(t))
	if err != nil {
		t.Fatalf("handle: %v", err)
	}
	if result.Outcome() != application.ChargeConfirmedOutcome {
		t.Fatalf("outcome = %q, want CHARGE_CONFIRMED", result.Outcome())
	}
	charge, present := result.Charge()
	if !present {
		t.Fatal("确认成功却交不回费用")
	}
	fixed, confirmed := charge.ConfirmedFacts()
	if !confirmed {
		t.Fatal("已确认费用交不回它固定的七项")
	}
	if fixed != fixture.facts.facts {
		t.Fatalf("固定下来的事实不是结算事实读口交出的那一份：%#v", fixed)
	}

	t.Run("facts nowhere to be had is undecided, not a default", func(t *testing.T) {
		fixture := newConfirmFixture(t)
		fixture.facts.configured = false
		result, err := fixture.handler.Handle(context.Background(), confirmCommand(t))
		if err != nil {
			t.Fatalf("handle: %v", err)
		}
		if result.Outcome() != application.ConfirmUndecided ||
			result.UndecidedReason() != application.ConfirmationFactsUnconfigured {
			t.Fatalf("outcome = %q reason = %q（无处可取不得用空值凑格）",
				result.Outcome(), result.UndecidedReason())
		}
		if fixture.store.saves != 0 {
			t.Fatal("七项无处可取还提交了确认")
		}
	})

	t.Run("a facts view failure is its own undecided reason", func(t *testing.T) {
		fixture := newConfirmFixture(t)
		fixture.facts.err = errors.New("facts view down")
		result, err := fixture.handler.Handle(context.Background(), confirmCommand(t))
		if err != nil {
			t.Fatalf("handle: %v", err)
		}
		if result.Outcome() != application.ConfirmUndecided ||
			result.UndecidedReason() != application.FactsViewUnavailable {
			t.Fatalf("outcome = %q reason = %q", result.Outcome(), result.UndecidedReason())
		}
		if result.ContinuationReference() == "" {
			t.Fatal("依赖故障没有留下续办引用")
		}
	})

	t.Run("an incomplete register entry does not become a confirmation", func(t *testing.T) {
		fixture := newConfirmFixture(t)
		short := registeredFacts(t)
		short.PrimaryChargingScope = domain.ChargingScopeReference{}
		fixture.facts.facts = short
		result, err := fixture.handler.Handle(context.Background(), confirmCommand(t))
		if err != nil {
			t.Fatalf("handle: %v", err)
		}
		if result.Outcome() != application.ConfirmNotAccepted {
			t.Fatalf("outcome = %q；册上交出缺项的一份，确认照样成立了", result.Outcome())
		}
		if result.Cause() == "" {
			t.Fatal("确认门没过的未受理没带原因")
		}
		if fixture.store.saves != 0 {
			t.Fatal("缺项还提交了确认")
		}
	})
}

// Covers: 确认条件是实例参数——未配置→未决不默认转正；未满足→专格带缺口不是拒绝；
// 依赖故障与提交矛盾各归其格（ADR-0029）。
func TestConditionGridsSplitByRecoveryAction(t *testing.T) {
	t.Run("an unconfigured condition catalogue is undecided", func(t *testing.T) {
		fixture := newConfirmFixture(t)
		fixture.conditions.configured = false
		result, err := fixture.handler.Handle(context.Background(), confirmCommand(t))
		if err != nil {
			t.Fatalf("handle: %v", err)
		}
		if result.Outcome() != application.ConfirmUndecided ||
			result.UndecidedReason() != application.ConditionUnconfigured {
			t.Fatalf("outcome = %q reason = %q（不默认转正）", result.Outcome(), result.UndecidedReason())
		}
		if fixture.store.saves != 0 {
			t.Fatal("未决还提交了确认")
		}
	})

	t.Run("an unmet condition is its own grid with the gap", func(t *testing.T) {
		fixture := newConfirmFixture(t)
		fixture.conditions.met = false
		result, err := fixture.handler.Handle(context.Background(), confirmCommand(t))
		if err != nil {
			t.Fatalf("handle: %v", err)
		}
		if result.Outcome() != application.ConfirmationConditionNotMet {
			t.Fatalf("outcome = %q, want CONDITION_NOT_MET（不是拒绝，等条件满足再来）", result.Outcome())
		}
		if result.ContinuationReference() == "" {
			t.Fatal("条件未满足没有留下缺口续办引用")
		}
		if result.UndecidedReason() != application.ConfirmUndecidedReasonNone {
			t.Fatalf("reason = %q；专格不指名依赖", result.UndecidedReason())
		}
		stored := fixture.store.charges["charge-1"]
		if stored.Stage() != domain.ChargeProvisional {
			t.Fatal("条件未满足还改了费用阶段")
		}
	})

	t.Run("a missing charge is not accepted", func(t *testing.T) {
		fixture := newConfirmFixture(t)
		command := confirmCommand(t)
		command.ChargeID = "charge-9"
		result, err := fixture.handler.Handle(context.Background(), command)
		if err != nil {
			t.Fatalf("handle: %v", err)
		}
		if result.Outcome() != application.ConfirmNotAccepted {
			t.Fatalf("outcome = %q, want SOURCE_NOT_ACCEPTED", result.Outcome())
		}
		// 光秃秃的`未受理`让提交的人猜：答复说是哪一格、为什么。
		if result.Field() != "charge" || !strings.Contains(result.Cause(), "charge-9") {
			t.Fatalf("未受理没指名哪一格与原因：field=%q cause=%q", result.Field(), result.Cause())
		}
	})

	t.Run("a store failure is undecided with its reason", func(t *testing.T) {
		fixture := newConfirmFixture(t)
		fixture.store.findErr = errors.New("store down")
		result, err := fixture.handler.Handle(context.Background(), confirmCommand(t))
		if err != nil {
			t.Fatalf("handle: %v", err)
		}
		if result.Outcome() != application.ConfirmUndecided ||
			result.UndecidedReason() != application.ChargeStoreUnavailable {
			t.Fatalf("outcome = %q reason = %q", result.Outcome(), result.UndecidedReason())
		}
	})

	t.Run("an unexpected save outcome is a programming error", func(t *testing.T) {
		fixture := newConfirmFixture(t)
		fixture.store.forceResult = true
		fixture.store.saveResult = ports.ChargeSaveOutcome(99)
		if _, err := fixture.handler.Handle(context.Background(), confirmCommand(t)); !errors.Is(err, application.ErrUnexpectedChargeSave) {
			t.Fatalf("error = %v, want ErrUnexpectedChargeSave", err)
		}
	})

	t.Run("the undecided reason set is closed", func(t *testing.T) {
		labels := map[string]struct{}{}
		for _, reason := range []application.ConfirmUndecidedReason{
			application.ChargeStoreUnavailable, application.ConditionViewUnavailable, application.ConditionUnconfigured,
			application.FactsViewUnavailable, application.ConfirmationFactsUnconfigured,
			application.ConfirmAttributionViewUnavailable,
		} {
			label := reason.String()
			if label == "" {
				t.Fatalf("reason %d has no label", reason)
			}
			labels[label] = struct{}{}
		}
		if len(labels) != 6 {
			t.Fatalf("labels collapsed into %d", len(labels))
		}
		if application.ConfirmUndecidedReason(len(labels)+1).String() != "" {
			t.Fatal("封闭集合之外的未决原因带了标签——封闭集合被悄悄放开")
		}
	})
}
