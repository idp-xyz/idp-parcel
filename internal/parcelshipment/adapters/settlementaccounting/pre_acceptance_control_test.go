package settlementaccounting_test

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"testing"
	"time"

	adapter "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/settlementaccounting"
	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	psports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	saapplication "go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	saports "go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

var (
	controlAsOfAt = time.Date(2026, 6, 2, 10, 15, 0, 0, time.UTC)
	controlledAt  = time.Date(2026, 6, 2, 11, 0, 0, 0, time.UTC)
)

func value[T any](t *testing.T, construct func(string) (T, error), raw string) T {
	t.Helper()
	built, err := construct(raw)
	if err != nil {
		t.Fatalf("construct %q: %v", raw, err)
	}
	return built
}

// unconfigured 取反向默认，理由同 SA 应用层那个替身：既有用例给的都是已登记的策略。
type policyDouble struct {
	policy       sadomain.PreAcceptanceControlPolicy
	unconfigured bool
	err          error
	asked        int
	// askedWith 记下最后一次被问到的商业解析回指：本适配器铸的命令带没带对回指，
	// 只有到这一层才看得见。
	askedWith sadomain.CommercialResolutionReference
}

func (double *policyDouble) LoadControlPolicy(
	_ context.Context,
	_ sadomain.TenantID,
	_ sadomain.SettlementScope,
	resolution sadomain.CommercialResolutionReference,
) (sadomain.PreAcceptanceControlPolicy, bool, error) {
	double.asked++
	double.askedWith = resolution
	if double.err != nil {
		return sadomain.PreAcceptanceControlPolicy{}, false, double.err
	}
	if double.unconfigured {
		return sadomain.PreAcceptanceControlPolicy{}, false, nil
	}
	return double.policy, true, nil
}

type balanceDouble struct {
	balance sadomain.OperationalBalance
	err     error
}

func (double *balanceDouble) LoadBalance(
	_ context.Context,
	_ sadomain.TenantID,
	_ sadomain.SettlementScope,
) (sadomain.OperationalBalance, error) {
	if double.err != nil {
		return sadomain.OperationalBalance{}, double.err
	}
	return double.balance, nil
}

type ledgerDouble struct {
	ledger  *sadomain.FreezeLedger
	loadErr error
	saveErr error
	// scopes 按序留下每次读账本时问的作用域：释放要在施加时那一份作用域上认领，替身的账本不分作用域，只能从问法上看。
	scopes []sadomain.SettlementScope
}

func (double *ledgerDouble) LoadForScope(
	_ context.Context,
	_ sadomain.TenantID,
	scope sadomain.SettlementScope,
) (*sadomain.FreezeLedger, error) {
	double.scopes = append(double.scopes, scope)
	if double.loadErr != nil {
		return nil, double.loadErr
	}
	return double.ledger, nil
}

func (double *ledgerDouble) Save(
	_ context.Context,
	_ sadomain.TenantID,
	_ sadomain.SettlementScope,
	_ *sadomain.FreezeLedger,
) error {
	return double.saveErr
}

type creditDouble struct {
	standing sadomain.CreditStanding
	err      error
}

func (double *creditDouble) LoadCreditStanding(
	_ context.Context,
	_ sadomain.TenantID,
	_ sadomain.SettlementScope,
) (sadomain.CreditStanding, error) {
	if double.err != nil {
		return sadomain.CreditStanding{}, double.err
	}
	return double.standing, nil
}

// creditBasisDouble 替商业侧的授信依据口（ADR-0127 决定四），照 policyDouble 的写法三格可配：
// 零值答「闭包采用了信用政策、带 basis」，unconfigured 答未配置，err 答调不通。它进本夹具是为 SA
// contract 段铺路——那一段要把 `Deps.CreditBasis` 收成 mandatory，而本文件是全仓唯一一处在 SA 之外
// 直接构造那份 Deps 的地方。
type creditBasisDouble struct {
	basis        sadomain.CreditBasis
	unconfigured bool
	err          error
}

func (double *creditBasisDouble) LoadCreditBasis(
	_ context.Context,
	_ sadomain.TenantID,
	_ sadomain.SettlementScope,
	_ sadomain.CommercialResolutionReference,
) (sadomain.CreditBasis, bool, error) {
	if double.err != nil {
		return sadomain.CreditBasis{}, false, double.err
	}
	if double.unconfigured {
		return sadomain.CreditBasis{}, false, nil
	}
	return double.basis, true, nil
}

// authorizedBasis 造一份金额额度的授信依据：额度出自哪一版信用政策由字面量固定，金额由用例给。
func authorizedBasis(t *testing.T, amountMinor int64) *creditBasisDouble {
	t.Helper()
	basis, err := sadomain.NewCreditAmountBasis(
		value(t, sadomain.NewCreditPolicyReference, "PC-CREDIT-POLICY/v1"), amountMinor)
	if err != nil {
		t.Fatalf("new credit amount basis: %v", err)
	}
	return &creditBasisDouble{basis: basis}
}

// ratioBaseDouble 替 SA 基数取值那一口（ADR-0129 决定三）。本夹具只给金额额度，这一口不会被问到；它在这里
// 只为装配齐全——`Deps.RatioBases` 与其余依赖同一道构造门，缺了门就拒。
type ratioBaseDouble struct{}

func (ratioBaseDouble) LoadCreditRatioBase(
	_ context.Context,
	_ sadomain.TenantID,
	_ sadomain.SettlementScope,
	_ sadomain.CreditRatioBase,
) (int64, bool, error) {
	return 0, false, nil
}

type exposureLedgerDouble struct {
	ledger  *sadomain.CreditExposureLedger
	loadErr error
	saveErr error
}

func (double *exposureLedgerDouble) LoadForScope(
	_ context.Context,
	_ sadomain.TenantID,
	_ sadomain.SettlementScope,
) (*sadomain.CreditExposureLedger, error) {
	if double.loadErr != nil {
		return nil, double.loadErr
	}
	return double.ledger, nil
}

func (double *exposureLedgerDouble) Save(
	_ context.Context,
	_ sadomain.TenantID,
	_ sadomain.SettlementScope,
	_ *sadomain.CreditExposureLedger,
) error {
	return double.saveErr
}

type fixedClock struct{ at time.Time }

func (clock fixedClock) Now() time.Time { return clock.at }

// scopeLockDouble 替作用域锁：本文件的用例都是单路，排不排队与本文件要证的译法无关，排队另有真库用例证。
type scopeLockDouble struct{}

func (scopeLockDouble) LockControlScope(context.Context, sadomain.TenantID, sadomain.SettlementScope) error {
	return nil
}

var (
	_ saports.PreAcceptanceControlPolicyView = (*policyDouble)(nil)
	_ saports.OperationalBalanceView         = (*balanceDouble)(nil)
	_ saports.FreezeLedgerRepository         = (*ledgerDouble)(nil)
	_ saports.CreditStandingView             = (*creditDouble)(nil)
	_ saports.CreditBasisView                = (*creditBasisDouble)(nil)
	_ saports.CreditExposureLedgerRepository = (*exposureLedgerDouble)(nil)
)

type scopeSourceDouble struct {
	scope adapter.ControlScope
	gap   adapter.ControlScopeGap
	err   error
}

func (double *scopeSourceDouble) FormControlScope(
	_ context.Context,
	_ psdomain.SourceIdentity,
	_ psdomain.ShipmentRequestID,
	_ psdomain.SubmissionVersionID,
) (adapter.ControlScope, adapter.ControlScopeGap, error) {
	return double.scope, double.gap, double.err
}

// adoptionViewDouble 替 SA 采用册读口（ADR-0179 决定五）：零值答「这一户采用了逐件 SELL 试算合计」，missing 答册上没有，err 答
// 读不回。金额自 ADR-0179 起由 SA 形成，本夹具要拨的金额那几格都在这三只替身上，不在本适配器。
type adoptionViewDouble struct {
	missing bool
	err     error
}

func (double *adoptionViewDouble) FindAdoption(
	_ context.Context,
	_ sadomain.TenantID,
	account sadomain.SettlementAccountID,
) (sadomain.PreAcceptanceEstimateAdoption, bool, error) {
	if double.err != nil {
		return sadomain.PreAcceptanceEstimateAdoption{}, false, double.err
	}
	if double.missing {
		return sadomain.PreAcceptanceEstimateAdoption{}, false, nil
	}
	scope, err := sadomain.NewEstimatePricingScope("SCOPE-SELL-1")
	if err != nil {
		return sadomain.PreAcceptanceEstimateAdoption{}, false, err
	}
	adoption, err := sadomain.NewPreAcceptanceEstimateAdoption(account, sadomain.PerParcelSellTrialSum, scope)
	return adoption, err == nil, err
}

// trialSourceDouble 替 SA 的受理前试算口：交回 answer 或 err。
type trialSourceDouble struct {
	answer saports.PreAcceptanceTrialAnswer
	err    error
	asked  int
	// askedWith 记下最后一次的问法：本适配器交的委托与提交版本有没有原样到达试算那一口，只有到这一层才看得见。
	askedWith saports.PreAcceptanceTrialQuery
}

func (double *trialSourceDouble) FormPreAcceptanceTrials(
	_ context.Context,
	query saports.PreAcceptanceTrialQuery,
) (saports.PreAcceptanceTrialAnswer, error) {
	double.asked++
	double.askedWith = query
	if double.err != nil {
		return saports.PreAcceptanceTrialAnswer{}, double.err
	}
	return double.answer, nil
}

// set 让试算交回一件、合计 minor（CNY）：控制金额就是它。
func (double *trialSourceDouble) set(t *testing.T, minor int64) {
	t.Helper()
	trial, err := sadomain.NewPreAcceptanceTrial("P-1", "EST-P-1", []string{"PRICE_CARD:SYN-PLAN-SELL@v1"}, minor,
		value(t, sadomain.NewCurrencyCode, "CNY"))
	if err != nil {
		t.Fatalf("new pre-acceptance trial: %v", err)
	}
	double.answer = saports.PreAcceptanceTrialAnswer{
		Outcome:   saports.PreAcceptanceTrialsFormed,
		PriceCard: "PRICE_CARD:SYN-PLAN-SELL@v1",
		Trials:    []sadomain.PreAcceptanceTrial{trial},
	}
}

// traceDouble 替 SA 留痕写口：按请求身份首写记下，同一请求换了金额再来答冲突。
type traceDouble struct {
	totals map[string]int64
	err    error
}

func (double *traceDouble) RecordEstimate(
	_ context.Context,
	trace saports.PreAcceptanceEstimateTrace,
) (saports.PreAcceptanceEstimateTraceEffect, error) {
	if double.err != nil {
		return 0, double.err
	}
	if double.totals == nil {
		double.totals = map[string]int64{}
	}
	total, found := double.totals[trace.Request.String()]
	switch {
	case !found:
		double.totals[trace.Request.String()] = trace.Estimate.TotalMinor()
		return saports.PreAcceptanceEstimateTraceRecorded, nil
	case total == trace.Estimate.TotalMinor():
		return saports.PreAcceptanceEstimateTraceReplay, nil
	default:
		return saports.PreAcceptanceEstimateTraceConflict, nil
	}
}

type controlFixture struct {
	adapter   *adapter.PreAcceptanceControlAdapter
	policy    *policyDouble
	balance   *balanceDouble
	ledger    *ledgerDouble
	scopes    *scopeSourceDouble
	adoptions *adoptionViewDouble
	trials    *trialSourceDouble
	traces    *traceDouble
}

// estimateViews 把夹具的三只估价替身交给 SA 的依赖：几个夹具变体共用同一组，用例拨的是夹具上那三只。
func (fixture *controlFixture) estimateViews(deps saapplication.ApplyPreAcceptanceControlDeps) saapplication.ApplyPreAcceptanceControlDeps {
	deps.Adoptions = fixture.adoptions
	deps.Trials = fixture.trials
	deps.Traces = fixture.traces
	deps.ScopeLock = scopeLockDouble{}
	if deps.SellPrices == nil {
		deps.SellPrices = controlNotDeclaredSellPrices{}
	}
	return deps
}

type controlNotDeclaredSellPrices struct{}

func (controlNotDeclaredSellPrices) LoadAdoptedSellPriceArrangement(
	context.Context, sadomain.TenantID, sadomain.CommercialResolutionReference,
) (sadomain.AdoptedSellPriceArrangement, error) {
	return sadomain.NewNotDeclaredSellPriceArrangement(), nil
}

func settlementScope(t *testing.T) sadomain.SettlementScope {
	t.Helper()
	scope, err := sadomain.NewSettlementScope(
		value(t, sadomain.NewLegalEntityReference, "legal-1"),
		value(t, sadomain.NewSettlementAccountID, "account-1"),
		value(t, sadomain.NewCurrencyCode, "CNY"),
	)
	if err != nil {
		t.Fatalf("new settlement scope: %v", err)
	}
	return scope
}

// requiredPolicy 造一份`要求`控制的策略答复（ADR-0122 形状）：控制项按给定种类各一项、按给定次序
// 排，共同通过条件取首发唯一值；结算方式与两份采用依据按夹具固定。
func requiredPolicy(t *testing.T, method sadomain.SettlementMethod, kinds ...sadomain.ControlKind) sadomain.PreAcceptanceControlPolicy {
	t.Helper()
	items := make([]sadomain.ControlItem, 0, len(kinds))
	for index, kind := range kinds {
		item, err := sadomain.NewControlItem(kind, uint32(index+1))
		if err != nil {
			t.Fatalf("new control item: %v", err)
		}
		items = append(items, item)
	}
	policy, err := sadomain.NewRequiredControlPolicy(
		items,
		sadomain.AllControlsPass,
		value(t, sadomain.NewControlPolicyReference, "PC-CONTROL-POLICY/v1"),
		method,
		value(t, sadomain.NewAdoptedPolicyReference, "PC-SETTLEMENT-POLICY-V3"),
	)
	if err != nil {
		t.Fatalf("new required control policy: %v", err)
	}
	return policy
}

// controlScope 把资金作用域与商业解析回指装成 ControlScopeSource 交回的那一件。回指用
// 与 scope_source_test 同一个字面量，两处夹具因此说的是同一次解析。
func controlScope(t *testing.T, settlement sadomain.SettlementScope) adapter.ControlScope {
	t.Helper()
	return adapter.ControlScope{
		Settlement: settlement,
		Resolution: value(t, sadomain.NewCommercialResolutionReference, "RES-1"),
	}
}

func newControlFixture(t *testing.T) *controlFixture {
	t.Helper()

	scope := settlementScope(t)
	policy := requiredPolicy(t, sadomain.PrepaidSettlement, sadomain.PrepaidFreezeControl)
	balance, err := sadomain.NewOperationalBalance(scope, 10_000, 0, 0, 0)
	if err != nil {
		t.Fatalf("new operational balance: %v", err)
	}

	fixture := &controlFixture{
		policy:    &policyDouble{policy: policy},
		balance:   &balanceDouble{balance: balance},
		ledger:    &ledgerDouble{ledger: sadomain.NewFreezeLedger()},
		scopes:    &scopeSourceDouble{scope: controlScope(t, scope), gap: adapter.ControlScopeFormed},
		adoptions: &adoptionViewDouble{},
		trials:    &trialSourceDouble{},
		traces:    &traceDouble{},
	}
	fixture.trials.set(t, 4_000)
	exposures := &exposureLedgerDouble{ledger: sadomain.NewCreditExposureLedger()}
	fixture.adapter = adapter.NewPreAcceptanceControlAdapter(adapter.PreAcceptanceControlAdapterDeps{
		Apply: mustApplyHandler(t, fixture.estimateViews(saapplication.ApplyPreAcceptanceControlDeps{
			Policy:  fixture.policy,
			Balance: fixture.balance,
			Freezes: fixture.ledger,
			// 预付路不读信用；两份信用依赖给零值 / 任意额度只为装配齐全，不是本夹具要证的东西。
			Credit:      &creditDouble{},
			CreditBasis: authorizedBasis(t, 10_000),
			RatioBases:  ratioBaseDouble{},
			Exposures:   exposures,
			Clock:       fixedClock{at: controlledAt},
		})),
		Release: saapplication.NewReleasePreAcceptanceControlHandler(
			fixture.ledger, exposures, scopeLockDouble{}, fixedClock{at: controlledAt.Add(time.Hour)}),
		Scopes: fixture.scopes,
	})
	return fixture
}

// mustApplyHandler 走 SA 的构造门。本夹具证的是适配器的译法，不是那道门；门拒了就是夹具没配齐。
func mustApplyHandler(t *testing.T, deps saapplication.ApplyPreAcceptanceControlDeps) *saapplication.ApplyPreAcceptanceControlHandler {
	t.Helper()
	handler, err := saapplication.NewApplyPreAcceptanceControlHandler(deps)
	if err != nil {
		t.Fatalf("new apply pre-acceptance control handler: %v", err)
	}
	return handler
}

func (fixture *controlFixture) request(t *testing.T) psports.FinancialControlRequest {
	t.Helper()
	identity, err := psdomain.NewSourceIdentity(
		value(t, psdomain.NewTenantID, "tenant-1"),
		value(t, psdomain.NewCustomerAccountID, "customer-1"),
		value(t, psdomain.NewSource, "source-a"),
		value(t, psdomain.NewSourceRequestKey, "key-1"),
	)
	if err != nil {
		t.Fatalf("new source identity: %v", err)
	}
	echoed, err := psdomain.NewEchoedAsOfPolicy(
		psdomain.FinancialControlJudgmentKind,
		value(t, psdomain.NewAsOfSemanticsReference, "CONTROL_EVALUATION_AT"),
		value(t, psdomain.NewAsOfPolicyVersion, "asof-policy-v1"),
	)
	if err != nil {
		t.Fatalf("new echoed policy: %v", err)
	}
	asOf, err := psdomain.NewJudgmentAsOf(controlAsOfAt, echoed)
	if err != nil {
		t.Fatalf("new judgment as-of: %v", err)
	}
	return psports.FinancialControlRequest{
		Identity:          identity,
		ShipmentRequestID: value(t, psdomain.NewShipmentRequestID, "request-1"),
		SubmissionVersion: value(t, psdomain.NewSubmissionVersionID, "version-1"),
		AsOf:              asOf,
	}
}

// expectedAsOf 是按提供方回显重建的时点——回显取自答复而非转手请求，两者在夹具里数值
// 相同（提供方回显的就是收到的），断言等值即钉住整条译回链。
func (fixture *controlFixture) expectedAsOf(t *testing.T) psdomain.JudgmentAsOf {
	t.Helper()
	echoed, err := psdomain.NewEchoedAsOfPolicy(
		psdomain.FinancialControlJudgmentKind,
		value(t, psdomain.NewAsOfSemanticsReference, "CONTROL_EVALUATION_AT"),
		value(t, psdomain.NewAsOfPolicyVersion, "asof-policy-v1"),
	)
	if err != nil {
		t.Fatalf("new echoed policy: %v", err)
	}
	asOf, err := psdomain.NewJudgmentAsOf(controlAsOfAt, echoed)
	if err != nil {
		t.Fatalf("new judgment as-of: %v", err)
	}
	return asOf
}

// Covers: UC-SA-002 `AT-SA-044` 冻结半边经消费侧适配器成为 UC-PS-001 步骤 7 的控制结果——
// `已冻结`带结果标识；标识取控制请求身份（冻结标识是提供方账本的内部编号，不出上下文），
// 时点按提供方回显重建。
func TestAHeldFreezeBecomesAFormedHeldResult(t *testing.T) {
	fixture := newControlFixture(t)

	assessment, err := fixture.adapter.ApplyPreAcceptanceFinancialControl(context.Background(), fixture.request(t))
	if err != nil {
		t.Fatalf("apply pre-acceptance financial control: %v", err)
	}

	if assessment.Outcome != psports.PreAcceptanceControlFormed {
		t.Fatalf("outcome = %q reason = %q, want FORMED", assessment.Outcome, assessment.Reason)
	}
	if assessment.Result.Outcome() != psdomain.FinancialControlHeld {
		t.Fatalf("control outcome = %q, want HELD", assessment.Result.Outcome())
	}
	if assessment.Result.ResultID().String() != "request-1/version-1" {
		t.Fatalf("result ID = %q, want the control request identity", assessment.Result.ResultID())
	}
	if assessment.Result.AsOf() != fixture.expectedAsOf(t) {
		t.Fatalf("as-of = %#v, want the provider echo", assessment.Result.AsOf())
	}
}

// Covers: sa-preacceptance-policy-view/01 —— 本适配器铸的命令带上作用域源交回的那个商业
// 解析回指，一路到达提供方的控制策略视图。
//
// 断言落在视图被问到的值上而不是命令字段上：命令是本包内部的中间物，钉住它只证明字段被
// 赋过值；钉住视图收到什么，才证明这条回指真的走完了「作用域源 → 命令 → 编排 → 视图」
// 全程。中途任何一段丢了它，提供方就会拿不到键，而那一格已由 SA 编排答`未受理`。
func TestTheAdapterCarriesTheResolutionEchoThroughToThePolicyView(t *testing.T) {
	fixture := newControlFixture(t)
	fixture.scopes.scope.Resolution = value(t, sadomain.NewCommercialResolutionReference, "RES-ECHOED-2")

	if _, err := fixture.adapter.ApplyPreAcceptanceFinancialControl(
		context.Background(), fixture.request(t)); err != nil {
		t.Fatalf("apply pre-acceptance financial control: %v", err)
	}

	if fixture.policy.askedWith.String() != "RES-ECHOED-2" {
		t.Fatalf("视图被问到的回指 = %q, want 作用域源交回的 RES-ECHOED-2", fixture.policy.askedWith)
	}
}

// Covers: ADR-0179 决定一——本适配器不再交金额，交的是委托与提交版本；两者原样到达 SA 的试算那一口，判断时点按请求带的那一个。
// 断言落在试算口收到什么上，理由同上一条：命令是中间物，钉住口上的值才证明这两格走完了全程。
func TestTheAdapterHandsTheShipmentRequestAndVersionThroughToTheTrials(t *testing.T) {
	fixture := newControlFixture(t)

	assessment, err := fixture.adapter.ApplyPreAcceptanceFinancialControl(context.Background(), fixture.request(t))
	if err != nil {
		t.Fatalf("apply pre-acceptance financial control: %v", err)
	}
	if assessment.Outcome != psports.PreAcceptanceControlFormed || assessment.Result.Outcome() != psdomain.FinancialControlHeld {
		t.Fatalf("outcome = %q / %q, want FORMED / HELD", assessment.Outcome, assessment.Result.Outcome())
	}
	query := fixture.trials.askedWith
	if fixture.trials.asked != 1 || query.ShipmentRequest != "request-1" || query.SubmissionVersion != "version-1" ||
		!query.At.Equal(controlAsOfAt) {
		t.Fatalf("试算被问 %d 次、问法 %+v, want 委托 request-1、版本 version-1、时点取请求的判断时点", fixture.trials.asked, query)
	}
	if held := fixture.ledger.ledger.HeldMinor(); held != 4_000 {
		t.Fatalf("held = %d, want 4000——冻结的是 SA 形成的估价", held)
	}
}

// Covers: `AT-PS-035` 依赖的「业务限制」一格——余额不足是已执行的控制，带限制依据与结果
// 标识译回。`业务限制`在提供方没有冻结标识，请求身份作标识让这一格不再缺标识。
func TestARestrictedFreezeCarriesItsLimitBasisAndAnIdentity(t *testing.T) {
	fixture := newControlFixture(t)
	fixture.trials.set(t, 50_000)

	assessment, err := fixture.adapter.ApplyPreAcceptanceFinancialControl(context.Background(), fixture.request(t))
	if err != nil {
		t.Fatalf("apply pre-acceptance financial control: %v", err)
	}

	if assessment.Outcome != psports.PreAcceptanceControlFormed {
		t.Fatalf("outcome = %q, want FORMED——业务限制同样是一次已执行的控制", assessment.Outcome)
	}
	if assessment.Result.Outcome() != psdomain.FinancialControlRestricted {
		t.Fatalf("control outcome = %q, want RESTRICTED", assessment.Result.Outcome())
	}
	if assessment.Result.Basis().String() != "AVAILABLE_BALANCE_INSUFFICIENT" {
		t.Fatalf("basis = %q, want the provider's restriction reason", assessment.Result.Basis())
	}
	if assessment.Result.ResultID().String() == "" {
		t.Fatal("业务限制没带结果标识——释放与追溯都无从按它认领")
	}
}

// Covers: UC-SA-002 `AT-SA-049`「合同明确无控制 → 保存不适用依据，不造零额冻结」经适配器
// 译回 `明确无控制`——依据随行、不带结果标识（那一支下提供方不形成冻结）。
func TestAnExplicitNoControlCarriesItsCommercialBasis(t *testing.T) {
	fixture := newControlFixture(t)
	policy, err := sadomain.NewNoControlPolicy(
		value(t, sadomain.NewControlBasisReference, "PC-NO-CONTROL-BASIS-1"),
	)
	if err != nil {
		t.Fatalf("new control policy: %v", err)
	}
	fixture.policy.policy = policy

	assessment, err := fixture.adapter.ApplyPreAcceptanceFinancialControl(context.Background(), fixture.request(t))
	if err != nil {
		t.Fatalf("apply pre-acceptance financial control: %v", err)
	}

	if assessment.Outcome != psports.PreAcceptanceControlFormed {
		t.Fatalf("outcome = %q, want FORMED", assessment.Outcome)
	}
	if assessment.Result.Outcome() != psdomain.FinancialControlNotApplicable {
		t.Fatalf("control outcome = %q, want NOT_APPLICABLE", assessment.Result.Outcome())
	}
	if assessment.Result.Basis().String() != "PC-NO-CONTROL-BASIS-1" {
		t.Fatalf("basis = %q, want the commercial inapplicability basis", assessment.Result.Basis())
	}
}

// termsFixture 把夹具切到账期分支：TERMS 政策 + 信用状况，预付那本账留空。授信依据的额度取状况里
// 登记的那一格同值：额度自 ADR-0127 起出自政策而不出自登记状况，两处给同一个数，用例读起来仍是
// 「额度 10_000 / 1_000」，钉的是译回，不是额度来源——那是 SA 应用层测试的事。
func termsFixture(t *testing.T, standing sadomain.CreditStanding) *controlFixture {
	t.Helper()
	fixture := newControlFixture(t)
	fixture.policy.policy = requiredPolicy(t, sadomain.TermsSettlement, sadomain.CreditCheckControl)
	exposures := &exposureLedgerDouble{ledger: sadomain.NewCreditExposureLedger()}
	fixture.adapter = adapter.NewPreAcceptanceControlAdapter(adapter.PreAcceptanceControlAdapterDeps{
		Apply: mustApplyHandler(t, fixture.estimateViews(saapplication.ApplyPreAcceptanceControlDeps{
			Policy:      fixture.policy,
			Balance:     fixture.balance,
			Freezes:     fixture.ledger,
			Credit:      &creditDouble{standing: standing},
			CreditBasis: authorizedBasis(t, standing.LimitMinor()),
			RatioBases:  ratioBaseDouble{},
			Exposures:   exposures,
			Clock:       fixedClock{at: controlledAt},
		})),
		Release: saapplication.NewReleasePreAcceptanceControlHandler(
			fixture.ledger, exposures, scopeLockDouble{}, fixedClock{at: controlledAt.Add(time.Hour)}),
		Scopes: fixture.scopes,
	})
	return fixture
}

// combinedFixture 把夹具切到组合策略：同一份策略先预付冻结、后信用校验（ADR-0115 允许、ADR-0122
// 执行的组合），两本账都真在。
func combinedFixture(t *testing.T, standing sadomain.CreditStanding) *controlFixture {
	t.Helper()
	fixture := termsFixture(t, standing)
	fixture.policy.policy = requiredPolicy(t, sadomain.TermsSettlement,
		sadomain.PrepaidFreezeControl, sadomain.CreditCheckControl)
	return fixture
}

// Covers: ADR-0125 决定三——适配器把 SA 的 `ExecutedControls` 与 `JointPassCondition` 全函数译成本上下文
// 的逐项结果与条件，结论由领域按条件推出：组合策略两项都成立时 `HELD`（暴露留在提供方账本由同一身份
// 释放），逐项两项都在、按判断顺序排；排在后面的一项形成`业务限制`时 `RESTRICTED`、依据是那一项自己
// 的原因，而第一项占下的资金仍算形成了占用（`OccupationFormed`），不因结论受限而消失。
func TestACombinedControlCarriesEveryItemAndTheJointPassCondition(t *testing.T) {
	scope := settlementScope(t)
	roomy, err := sadomain.NewCreditStanding(scope, 10_000, 0, false)
	if err != nil {
		t.Fatalf("new credit standing: %v", err)
	}
	fixture := combinedFixture(t, roomy)
	assessment, err := fixture.adapter.ApplyPreAcceptanceFinancialControl(context.Background(), fixture.request(t))
	if err != nil {
		t.Fatalf("apply pre-acceptance financial control: %v", err)
	}
	if assessment.Outcome != psports.PreAcceptanceControlFormed ||
		assessment.Result.Outcome() != psdomain.FinancialControlHeld {
		t.Fatalf("outcome = %q / %q, want FORMED / HELD", assessment.Outcome, assessment.Result.Outcome())
	}
	if assessment.Result.JointPassCondition() != psdomain.AllControlsPass {
		t.Fatalf("joint pass condition = %q, want ALL_CONTROLS_PASS", assessment.Result.JointPassCondition())
	}
	items := assessment.Result.Items()
	if len(items) != 2 ||
		items[0].Kind() != psdomain.PrepaidFreezeControlItem || items[0].Order() != 1 || !items[0].Satisfied() ||
		items[1].Kind() != psdomain.CreditCheckControlItem || items[1].Order() != 2 || !items[1].Satisfied() {
		t.Fatalf("items = %+v; 两项都成立时逐项两项都要在、按判断顺序排", items)
	}

	tight, err := sadomain.NewCreditStanding(scope, 1_000, 0, false)
	if err != nil {
		t.Fatalf("new credit standing: %v", err)
	}
	restricted := combinedFixture(t, tight)
	assessment, err = restricted.adapter.ApplyPreAcceptanceFinancialControl(context.Background(), restricted.request(t))
	if err != nil {
		t.Fatalf("apply pre-acceptance financial control: %v", err)
	}
	if assessment.Result.Outcome() != psdomain.FinancialControlRestricted {
		t.Fatalf("control outcome = %q, want RESTRICTED——第一项冻结成立不能放行第二项的超额", assessment.Result.Outcome())
	}
	if assessment.Result.Basis().String() != "AVAILABLE_CREDIT_INSUFFICIENT" {
		t.Fatalf("reason = %q, want the restricting item's own reason", assessment.Result.Basis())
	}
	items = assessment.Result.Items()
	if len(items) != 2 || !items[0].Satisfied() || items[1].Satisfied() ||
		items[1].Basis().String() != "AVAILABLE_CREDIT_INSUFFICIENT" {
		t.Fatalf("items = %+v; 第一项成立、第二项带原因受限，两项都要原样在场", items)
	}
	if !assessment.Result.OccupationFormed() {
		t.Fatal("结论受限就报没有占用——第一项占下的 4000 会成孤儿")
	}
	if restricted.ledger.ledger.HeldMinor() != 4_000 {
		t.Fatalf("held = %d; 第一项占下的资金留在账本上等释放，不因第二项受限而消失", restricted.ledger.ledger.HeldMinor())
	}
}

// Covers: ADR-0047 决策三经适配器落地——账期控制通过译成 `CREDIT_EXPOSED` 而不冒用
// `HELD`（没有资金被冻结），结果标识同一来源可供释放认领；超额译成带原因的 `RESTRICTED`，
// 与预付分支同格。
func TestATermsControlTranslatesToCreditExposedNotHeld(t *testing.T) {
	scope := settlementScope(t)
	standing, err := sadomain.NewCreditStanding(scope, 10_000, 0, false)
	if err != nil {
		t.Fatalf("new credit standing: %v", err)
	}
	fixture := termsFixture(t, standing)

	assessment, err := fixture.adapter.ApplyPreAcceptanceFinancialControl(context.Background(), fixture.request(t))
	if err != nil {
		t.Fatalf("apply pre-acceptance financial control: %v", err)
	}

	if assessment.Outcome != psports.PreAcceptanceControlFormed {
		t.Fatalf("outcome = %q, want FORMED", assessment.Outcome)
	}
	if assessment.Result.Outcome() != psdomain.FinancialControlCreditExposed {
		t.Fatalf("result = %q, want CREDIT_EXPOSED——账期通过不是一笔冻结", assessment.Result.Outcome())
	}
	if assessment.Result.ResultID().String() != "request-1/version-1" {
		t.Fatalf("result ID = %q; 结果标识必须与释放认领同一来源", assessment.Result.ResultID())
	}

	restrictedStanding, err := sadomain.NewCreditStanding(scope, 1_000, 0, false)
	if err != nil {
		t.Fatalf("new restricted standing: %v", err)
	}
	restricted := termsFixture(t, restrictedStanding)
	answer, err := restricted.adapter.ApplyPreAcceptanceFinancialControl(context.Background(), restricted.request(t))
	if err != nil {
		t.Fatalf("apply restricted control: %v", err)
	}
	if answer.Result.Outcome() != psdomain.FinancialControlRestricted ||
		answer.Result.Basis().String() != "AVAILABLE_CREDIT_INSUFFICIENT" {
		t.Fatalf("restricted = %q/%q; 超额是带原因的业务限制", answer.Result.Outcome(), answer.Result.Basis())
	}
}

// Covers: 实例半边纪律——作用域没形成时停下且不问提供方：作用域该来自结算政策（ADR-0044），代拟一个就是
// 拿别人的钱做实验。这几格登记都推不动（票 routing-first-cut/19）：作用域源或它的解析口、账户目录没接上是
// 装配缺口，解析没采用结算政策要改解析键，都留在`未形成`。账户没登记那一格推得动，另见下一条用例。金额那几格
// 自 ADR-0179 起在提供方，见 TestNotFormedReasonsLandOnTheCellOfTheirRecoveryAction。
func TestUnconfiguredSourcesStopAtNotFormedWithoutAskingTheProvider(t *testing.T) {
	cases := map[string]struct {
		arrange     func(*controlFixture) *adapter.PreAcceptanceControlAdapter
		wantOutcome psports.PreAcceptanceControlOutcome
		wantReason  string
	}{
		"no scope source": {
			arrange: func(fixture *controlFixture) *adapter.PreAcceptanceControlAdapter {
				return adapter.NewPreAcceptanceControlAdapter(adapter.PreAcceptanceControlAdapterDeps{
					Apply: mustApplyHandler(t, fixture.estimateViews(saapplication.ApplyPreAcceptanceControlDeps{
						Policy:      fixture.policy,
						Balance:     fixture.balance,
						Freezes:     fixture.ledger,
						Credit:      &creditDouble{},
						CreditBasis: authorizedBasis(t, 10_000),
						RatioBases:  ratioBaseDouble{},
						Exposures:   &exposureLedgerDouble{ledger: sadomain.NewCreditExposureLedger()},
						Clock:       fixedClock{at: controlledAt},
					})),
				})
			},
			wantOutcome: psports.PreAcceptanceControlNotFormed,
			wantReason:  "CONTROL_SCOPE_NOT_ASSEMBLED",
		},
		"scope source halves not assembled": {
			arrange: func(fixture *controlFixture) *adapter.PreAcceptanceControlAdapter {
				fixture.scopes.gap = adapter.ControlScopeNotAssembled
				return fixture.adapter
			},
			wantOutcome: psports.PreAcceptanceControlNotFormed,
			wantReason:  "CONTROL_SCOPE_NOT_ASSEMBLED",
		},
		"resolution adopted no settlement policy": {
			arrange: func(fixture *controlFixture) *adapter.PreAcceptanceControlAdapter {
				fixture.scopes.gap = adapter.ControlScopeSettlementPolicyNotAdopted
				return fixture.adapter
			},
			wantOutcome: psports.PreAcceptanceControlNotFormed,
			wantReason:  "CONTROL_SCOPE_SETTLEMENT_POLICY_NOT_ADOPTED",
		},
	}

	for name, testCase := range cases {
		t.Run(name, func(t *testing.T) {
			fixture := newControlFixture(t)
			subject := testCase.arrange(fixture)

			assessment, err := subject.ApplyPreAcceptanceFinancialControl(context.Background(), fixture.request(t))
			if err != nil {
				t.Fatalf("apply pre-acceptance financial control: %v", err)
			}

			if assessment.Outcome != testCase.wantOutcome {
				t.Fatalf("outcome = %q, want %q", assessment.Outcome, testCase.wantOutcome)
			}
			if assessment.Reason.String() != testCase.wantReason {
				t.Fatalf("reason = %q, want %q", assessment.Reason, testCase.wantReason)
			}
			if fixture.policy.asked != 0 || fixture.trials.asked != 0 {
				t.Fatal("实例半边未配置仍去问了提供方")
			}
		})
	}
}

// Covers: 账户没登记是作用域那几格里唯一推得动的一格——登记结算账户会发信封来重驱，所以落`未配置`，原因
// 照 ADR-0158 决定三报 CONTROL_SCOPE_NOT_CONFIGURED；同样不问提供方。
func TestAnUnregisteredSettlementAccountStopsAtNotConfiguredWithoutAskingTheProvider(t *testing.T) {
	fixture := newControlFixture(t)
	fixture.scopes.gap = adapter.ControlScopeAccountNotRegistered

	assessment, err := fixture.adapter.ApplyPreAcceptanceFinancialControl(context.Background(), fixture.request(t))
	if err != nil {
		t.Fatalf("apply pre-acceptance financial control: %v", err)
	}
	if assessment.Outcome != psports.PreAcceptanceControlNotConfigured {
		t.Fatalf("outcome = %q, want NOT_CONFIGURED", assessment.Outcome)
	}
	if assessment.Reason.String() != "CONTROL_SCOPE_NOT_CONFIGURED" {
		t.Fatalf("reason = %q, want CONTROL_SCOPE_NOT_CONFIGURED", assessment.Reason)
	}
	if fixture.policy.asked != 0 {
		t.Fatal("账户没登记仍去问了提供方")
	}
}

// Covers: ADR-0025「翻译必须是全函数」在控制一侧——冲突/未受理/未形成各落各格，未形成的
// 封闭原因冠 SA- 前缀原样带回。
func TestEveryProviderAnswerLandsOnItsOwnConsumerValue(t *testing.T) {
	t.Run("conflict", func(t *testing.T) {
		fixture := newControlFixture(t)
		if _, err := fixture.adapter.ApplyPreAcceptanceFinancialControl(context.Background(), fixture.request(t)); err != nil {
			t.Fatalf("first apply: %v", err)
		}
		fixture.trials.set(t, 5_000)

		assessment, err := fixture.adapter.ApplyPreAcceptanceFinancialControl(context.Background(), fixture.request(t))
		if err != nil {
			t.Fatalf("second apply: %v", err)
		}
		if assessment.Outcome != psports.PreAcceptanceControlRequestConflict {
			t.Fatalf("outcome = %q, want REQUEST_CONFLICT", assessment.Outcome)
		}
	})

	t.Run("not accepted", func(t *testing.T) {
		// 作用域源交回一个立不起来的作用域：命令按零值交过去，由提供方短路作答`未受理`（applyCommandFor 的纪律）。
		fixture := newControlFixture(t)
		fixture.scopes.scope.Settlement = sadomain.SettlementScope{}

		assessment, err := fixture.adapter.ApplyPreAcceptanceFinancialControl(context.Background(), fixture.request(t))
		if err != nil {
			t.Fatalf("apply: %v", err)
		}
		if assessment.Outcome != psports.PreAcceptanceControlRequestNotAccepted {
			t.Fatalf("outcome = %q, want REQUEST_NOT_ACCEPTED", assessment.Outcome)
		}
	})

	t.Run("not formed carries the provider reason", func(t *testing.T) {
		fixture := newControlFixture(t)
		fixture.policy.err = errors.New("policy view unavailable")

		assessment, err := fixture.adapter.ApplyPreAcceptanceFinancialControl(context.Background(), fixture.request(t))
		if err != nil {
			t.Fatalf("apply: %v", err)
		}
		if assessment.Outcome != psports.PreAcceptanceControlNotFormed {
			t.Fatalf("outcome = %q, want NOT_FORMED", assessment.Outcome)
		}
		if assessment.Reason.String() != "SA-CONTROL_POLICY_UNAVAILABLE" {
			t.Fatalf("reason = %q, want SA-CONTROL_POLICY_UNAVAILABLE", assessment.Reason)
		}
	})
}

// Covers: 票 routing-first-cut/19 拆格那一笔 —— 提供方的未形成原因按恢复动作分到端口两格：控制策略未配置与
// 比例额度没声明基数落`未配置`（发布对应声明时交「参数已登记」），授信依据未配置、基数尚无事实与各读口答
// 不出（`*_UNAVAILABLE` 一族逐个列）留在`未形成`。原因引用照旧冠 SA- 原样带回，编排不必认得它也能让几种停
// 各拿一条续办引用。估价那一口（ADR-0179）的各格同表：金额未配置落`未配置`（登记采用行时交信封，票
// product-strategy-boundary/25 第 6 条）；价卡一侧答不出的那几格——没有在用价卡、价卡适用冲突、试算没有合计、合计
// 不为正、某件为负——落`未配置`（ADR-0383 决定一，计价「参数已登记」来重驱）；币种对不上、不可见、缺件、一件试算
// 都没有与合计溢出留在`未形成`。结算答未形成的每一格另把原因码原样（不冠 SA-）交在 SettlementReason 上（ADR-0383
// 决定三）。缺件自 ADR-0381 起按缺项分流，这里只留「缺项缺席」那一格；分流的几种落点另见
// TestADeclarationIncompleteAnswerSplitsByWhoSuppliesTheGaps。
func TestNotFormedReasonsLandOnTheCellOfTheirRecoveryAction(t *testing.T) {
	policyVersion := func(t *testing.T) sadomain.CreditPolicyReference {
		return value(t, sadomain.NewCreditPolicyReference, "PC-CREDIT-POLICY/v1")
	}
	trialsAnswering := func(t *testing.T, outcome saports.PreAcceptanceTrialOutcome) *controlFixture {
		fixture := newControlFixture(t)
		fixture.trials.answer = saports.PreAcceptanceTrialAnswer{Outcome: outcome, PriceCard: "PRICE_CARD:SYN-PLAN-SELL@v1"}
		return fixture
	}
	withSecondTrial := func(t *testing.T, second func() (sadomain.PreAcceptanceTrial, error)) *controlFixture {
		fixture := newControlFixture(t)
		trial, err := second()
		if err != nil {
			t.Fatalf("second trial: %v", err)
		}
		fixture.trials.answer.Trials = append(fixture.trials.answer.Trials, trial)
		return fixture
	}
	cases := map[string]struct {
		arrange     func(t *testing.T) *controlFixture
		wantOutcome psports.PreAcceptanceControlOutcome
		wantReason  string
	}{
		"金额未配置": {
			arrange: func(t *testing.T) *controlFixture {
				fixture := newControlFixture(t)
				fixture.adoptions.missing = true
				return fixture
			},
			wantOutcome: psports.PreAcceptanceControlNotConfigured,
			wantReason:  "SA-CONTROL_AMOUNT_NOT_CONFIGURED",
		},
		"采用册读不回": {
			arrange: func(t *testing.T) *controlFixture {
				fixture := newControlFixture(t)
				fixture.adoptions.err = errors.New("adoption register unavailable")
				return fixture
			},
			wantOutcome: psports.PreAcceptanceControlNotFormed,
			wantReason:  "SA-ESTIMATE_ADOPTION_UNAVAILABLE",
		},
		"试算读不回": {
			arrange: func(t *testing.T) *controlFixture {
				fixture := newControlFixture(t)
				fixture.trials.err = saports.ErrPreAcceptanceTrialsUnavailable
				return fixture
			},
			wantOutcome: psports.PreAcceptanceControlNotFormed,
			wantReason:  "SA-ESTIMATE_TRIALS_UNAVAILABLE",
		},
		"留痕写不进": {
			arrange: func(t *testing.T) *controlFixture {
				fixture := newControlFixture(t)
				fixture.traces.err = errors.New("trace register unavailable")
				return fixture
			},
			wantOutcome: psports.PreAcceptanceControlNotFormed,
			wantReason:  "SA-ESTIMATE_TRACE_UNAVAILABLE",
		},
		"选卡未配置": {
			arrange: func(t *testing.T) *controlFixture {
				return trialsAnswering(t, saports.PreAcceptanceTrialPriceCardNotConfigured)
			},
			wantOutcome: psports.PreAcceptanceControlNotConfigured,
			wantReason:  "SA-ESTIMATE_PRICE_CARD_NOT_CONFIGURED",
		},
		"选卡适用冲突": {
			arrange: func(t *testing.T) *controlFixture {
				return trialsAnswering(t, saports.PreAcceptanceTrialPriceCardConflict)
			},
			wantOutcome: psports.PreAcceptanceControlNotConfigured,
			wantReason:  "SA-ESTIMATE_PRICE_CARD_CONFLICT",
		},
		"提交版本不可见": {
			arrange: func(t *testing.T) *controlFixture {
				return trialsAnswering(t, saports.PreAcceptanceTrialSubmissionNotVisible)
			},
			wantOutcome: psports.PreAcceptanceControlNotFormed,
			wantReason:  "SA-ESTIMATE_SUBMISSION_NOT_VISIBLE",
		},
		"缺件但缺项缺席": {
			// 申报不全自 ADR-0381 起按缺项分流，缺项的几种落点另见
			// TestADeclarationIncompleteAnswerSplitsByWhoSuppliesTheGaps；一格缺项都点不出的留在`未形成`
			// 内部重试（ADR-0381 决定一）——没名字的缺口不知道催谁。
			arrange:     func(t *testing.T) *controlFixture { return trialsAnswering(t, saports.PreAcceptanceTrialsIncomplete) },
			wantOutcome: psports.PreAcceptanceControlNotFormed,
			wantReason:  "SA-ESTIMATE_DECLARATION_INCOMPLETE",
		},
		"一份试算都没有": {
			arrange:     func(t *testing.T) *controlFixture { return trialsAnswering(t, saports.PreAcceptanceTrialsFormed) },
			wantOutcome: psports.PreAcceptanceControlNotFormed,
			wantReason:  "SA-ESTIMATE_HAS_NO_TRIAL",
		},
		"一份没有合计": {
			arrange: func(t *testing.T) *controlFixture {
				return withSecondTrial(t, func() (sadomain.PreAcceptanceTrial, error) {
					return sadomain.NewUntotaledPreAcceptanceTrial("P-2", "EST-P-2", nil)
				})
			},
			wantOutcome: psports.PreAcceptanceControlNotConfigured,
			wantReason:  "SA-ESTIMATE_TRIAL_WITHOUT_TOTAL",
		},
		"币种不是作用域的": {
			arrange: func(t *testing.T) *controlFixture {
				return withSecondTrial(t, func() (sadomain.PreAcceptanceTrial, error) {
					return sadomain.NewPreAcceptanceTrial("P-2", "EST-P-2", nil, 100, value(t, sadomain.NewCurrencyCode, "USD"))
				})
			},
			wantOutcome: psports.PreAcceptanceControlNotFormed,
			wantReason:  "SA-ESTIMATE_CURRENCY_MISMATCH",
		},
		"合计不是正数": {
			arrange: func(t *testing.T) *controlFixture {
				fixture := newControlFixture(t)
				fixture.trials.set(t, 0)
				return fixture
			},
			wantOutcome: psports.PreAcceptanceControlNotConfigured,
			wantReason:  "SA-ESTIMATE_NOT_POSITIVE",
		},
		"一份为负": {
			arrange: func(t *testing.T) *controlFixture {
				return withSecondTrial(t, func() (sadomain.PreAcceptanceTrial, error) {
					return sadomain.NewPreAcceptanceTrial("P-2", "EST-P-2", nil, -1, value(t, sadomain.NewCurrencyCode, "CNY"))
				})
			},
			wantOutcome: psports.PreAcceptanceControlNotConfigured,
			wantReason:  "SA-ESTIMATE_TRIAL_NEGATIVE",
		},
		"合计加不进 int64": {
			arrange: func(t *testing.T) *controlFixture {
				return withSecondTrial(t, func() (sadomain.PreAcceptanceTrial, error) {
					return sadomain.NewPreAcceptanceTrial("P-2", "EST-P-2", nil, 1<<63-1, value(t, sadomain.NewCurrencyCode, "CNY"))
				})
			},
			wantOutcome: psports.PreAcceptanceControlNotFormed,
			wantReason:  "SA-ESTIMATE_SUM_OVERFLOW",
		},
		"控制策略未配置": {
			arrange: func(t *testing.T) *controlFixture {
				fixture := newControlFixture(t)
				fixture.policy.unconfigured = true
				return fixture
			},
			wantOutcome: psports.PreAcceptanceControlNotConfigured,
			wantReason:  "SA-CONTROL_POLICY_NOT_CONFIGURED",
		},
		"比例额度没声明基数": {
			arrange: func(t *testing.T) *controlFixture {
				basis, err := sadomain.NewUndeclaredCreditRatioBasis(policyVersion(t), 5_000)
				if err != nil {
					t.Fatalf("new undeclared credit ratio basis: %v", err)
				}
				return termsFixtureWithBasis(t, &creditBasisDouble{basis: basis})
			},
			wantOutcome: psports.PreAcceptanceControlNotConfigured,
			wantReason:  "SA-CREDIT_RATIO_BASE_UNDECIDED",
		},
		"授信依据未配置": {
			arrange: func(t *testing.T) *controlFixture {
				return termsFixtureWithBasis(t, &creditBasisDouble{unconfigured: true})
			},
			wantOutcome: psports.PreAcceptanceControlNotFormed,
			wantReason:  "SA-CREDIT_BASIS_NOT_CONFIGURED",
		},
		"比例基数尚无事实": {
			arrange: func(t *testing.T) *controlFixture {
				basis, err := sadomain.NewCreditRatioBasis(policyVersion(t), 5_000, sadomain.PostedBalanceBase)
				if err != nil {
					t.Fatalf("new credit ratio basis: %v", err)
				}
				return termsFixtureWithBasis(t, &creditBasisDouble{basis: basis})
			},
			wantOutcome: psports.PreAcceptanceControlNotFormed,
			wantReason:  "SA-CREDIT_RATIO_BASE_NOT_ESTABLISHED",
		},
		"控制策略读不回": {
			arrange: func(t *testing.T) *controlFixture {
				fixture := newControlFixture(t)
				fixture.policy.err = errors.New("policy view unavailable")
				return fixture
			},
			wantOutcome: psports.PreAcceptanceControlNotFormed,
			wantReason:  "SA-CONTROL_POLICY_UNAVAILABLE",
		},
		"余额读不回": {
			arrange: func(t *testing.T) *controlFixture {
				fixture := newControlFixture(t)
				fixture.balance.err = errors.New("balance view unavailable")
				return fixture
			},
			wantOutcome: psports.PreAcceptanceControlNotFormed,
			wantReason:  "SA-BALANCE_UNAVAILABLE",
		},
		"余额从没登过": {
			arrange: func(t *testing.T) *controlFixture {
				fixture := newControlFixture(t)
				fixture.balance.err = fmt.Errorf("load: %w", saports.ErrOperationalBalanceNotRegistered)
				return fixture
			},
			wantOutcome: psports.PreAcceptanceControlNotConfigured,
			wantReason:  "SA-BALANCE_NOT_REGISTERED",
		},
		"冻结账本读不回": {
			arrange: func(t *testing.T) *controlFixture {
				fixture := newControlFixture(t)
				fixture.ledger.loadErr = errors.New("freeze ledger unavailable")
				return fixture
			},
			wantOutcome: psports.PreAcceptanceControlNotFormed,
			wantReason:  "SA-FREEZE_LEDGER_UNAVAILABLE",
		},
		"信用状况读不回": {
			arrange: func(t *testing.T) *controlFixture {
				return termsFixtureWithViews(t, creditViews{credit: &creditDouble{err: errors.New("credit standing unavailable")}})
			},
			wantOutcome: psports.PreAcceptanceControlNotFormed,
			wantReason:  "SA-CREDIT_STANDING_UNAVAILABLE",
		},
		"信用状况从没登过": {
			arrange: func(t *testing.T) *controlFixture {
				return termsFixtureWithViews(t, creditViews{credit: &creditDouble{err: saports.ErrCreditStandingNotRegistered}})
			},
			wantOutcome: psports.PreAcceptanceControlNotConfigured,
			wantReason:  "SA-CREDIT_STANDING_NOT_REGISTERED",
		},
		"暴露账本读不回": {
			arrange: func(t *testing.T) *controlFixture {
				return termsFixtureWithViews(t, creditViews{
					exposures: &exposureLedgerDouble{loadErr: errors.New("exposure ledger unavailable")},
				})
			},
			wantOutcome: psports.PreAcceptanceControlNotFormed,
			wantReason:  "SA-EXPOSURE_LEDGER_UNAVAILABLE",
		},
		"授信依据读不回": {
			arrange: func(t *testing.T) *controlFixture {
				return termsFixtureWithBasis(t, &creditBasisDouble{err: errors.New("credit basis unavailable")})
			},
			wantOutcome: psports.PreAcceptanceControlNotFormed,
			wantReason:  "SA-CREDIT_BASIS_UNAVAILABLE",
		},
		"比例基数读不回": {
			arrange: func(t *testing.T) *controlFixture {
				basis, err := sadomain.NewCreditRatioBasis(policyVersion(t), 5_000, sadomain.PostedBalanceBase)
				if err != nil {
					t.Fatalf("new credit ratio basis: %v", err)
				}
				return termsFixtureWithViews(t, creditViews{
					basis:      &creditBasisDouble{basis: basis},
					ratioBases: failingRatioBaseDouble{err: errors.New("ratio base unavailable")},
				})
			},
			wantOutcome: psports.PreAcceptanceControlNotFormed,
			wantReason:  "SA-CREDIT_RATIO_BASE_UNAVAILABLE",
		},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			fixture := tc.arrange(t)
			assessment, err := fixture.adapter.ApplyPreAcceptanceFinancialControl(context.Background(), fixture.request(t))
			if err != nil {
				t.Fatalf("apply: %v", err)
			}
			if assessment.Outcome != tc.wantOutcome {
				t.Fatalf("outcome = %q, want %q", assessment.Outcome, tc.wantOutcome)
			}
			if assessment.Reason.String() != tc.wantReason {
				t.Fatalf("reason = %q, want %q", assessment.Reason, tc.wantReason)
			}
			if want := strings.TrimPrefix(tc.wantReason, "SA-"); assessment.SettlementReason.String() != want {
				t.Fatalf("settlement reason = %q, want %q——结算的原因码要原样另交一格", assessment.SettlementReason, want)
			}
			if assessment.Result.ResultID().String() != "" {
				t.Fatal("一次没形成的控制交回了结果")
			}
		})
	}
}

// Covers: ADR-0381 决定一、四经适配器落地——申报不全按「缺项该谁补」分到端口三格，缺项码在适配器里译成
// 本上下文的封闭缺口码，编排一个码都不解析：
//
//   - 全是客户补得上的缺项落`等受控补充`：按件的缺项（MEASUREMENT、DIMENSIONS）译成指名件的缺口，邮编两格
//     （POSTAL_ROUTE、ORIGIN_POSTAL）是委托级、逐件重复并成一条；
//   - 混着登记才解得开的缺项（ZONE、ADDRESS_NATURE）落`未配置`（两类同场登记优先），不交译后缺口；
//   - 两路都原样带回去重后的缺项码（处理尝试那一格的料），结算原因码照旧 ESTIMATE_DECLARATION_INCOMPLETE；
//   - 封闭集外的缺项码报错不吸收（ADR-0025），不静默归进某一路。
func TestADeclarationIncompleteAnswerSplitsByWhoSuppliesTheGaps(t *testing.T) {
	incompleteWith := func(t *testing.T, gaps ...saports.PreAcceptanceTrialGap) *controlFixture {
		fixture := newControlFixture(t)
		fixture.trials.answer = saports.PreAcceptanceTrialAnswer{
			Outcome:   saports.PreAcceptanceTrialsIncomplete,
			PriceCard: "PRICE_CARD:SYN-PLAN-SELL@v1",
			Gaps:      gaps,
		}
		return fixture
	}

	t.Run("customer-suppliable gaps await controlled supplement", func(t *testing.T) {
		fixture := incompleteWith(t,
			saports.PreAcceptanceTrialGap{Parcel: "P-1", Missing: []string{"MEASUREMENT", "POSTAL_ROUTE", "DIMENSIONS"}},
			saports.PreAcceptanceTrialGap{Parcel: "P-2", Missing: []string{"POSTAL_ROUTE", "ORIGIN_POSTAL"}},
		)
		assessment, err := fixture.adapter.ApplyPreAcceptanceFinancialControl(context.Background(), fixture.request(t))
		if err != nil {
			t.Fatalf("apply: %v", err)
		}
		if assessment.Outcome != psports.PreAcceptanceControlCustomerSupplementRequired {
			t.Fatalf("outcome = %q, want CUSTOMER_SUPPLEMENT_REQUIRED", assessment.Outcome)
		}
		if assessment.SettlementReason.String() != "ESTIMATE_DECLARATION_INCOMPLETE" {
			t.Fatalf("settlement reason = %q——分流不改结算的原因码", assessment.SettlementReason)
		}
		type gapShape struct{ parcel, reason string }
		var got []gapShape
		for _, gap := range assessment.SupplementGaps {
			if gap.Group() != psdomain.PreAcceptanceFinancialControlCheck {
				t.Fatalf("gap group = %q, want 接受前财务控制判组", gap.Group())
			}
			parcel, _ := gap.Parcel()
			got = append(got, gapShape{parcel: parcel.String(), reason: gap.Reason().String()})
		}
		want := []gapShape{
			{parcel: "P-1", reason: "ESTIMATE_MEASUREMENT_MISSING"},
			{parcel: "", reason: "ESTIMATE_RECIPIENT_POSTAL_MISSING"},
			{parcel: "P-1", reason: "ESTIMATE_DIMENSIONS_MISSING"},
			{parcel: "", reason: "ESTIMATE_ORIGIN_POSTAL_MISSING"},
		}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("supplement gaps = %v, want %v——按件的指名件、委托级的去重并成一条", got, want)
		}
		if wantCodes := []string{"MEASUREMENT", "POSTAL_ROUTE", "DIMENSIONS", "ORIGIN_POSTAL"}; !reflect.DeepEqual(assessment.EstimateGapCodes, wantCodes) {
			t.Fatalf("estimate gap codes = %v, want %v（原样、先见先记去重）", assessment.EstimateGapCodes, wantCodes)
		}
	})

	t.Run("a registration-side gap routes to operator registration first", func(t *testing.T) {
		fixture := incompleteWith(t,
			saports.PreAcceptanceTrialGap{Parcel: "P-1", Missing: []string{"MEASUREMENT", "ZONE"}},
		)
		assessment, err := fixture.adapter.ApplyPreAcceptanceFinancialControl(context.Background(), fixture.request(t))
		if err != nil {
			t.Fatalf("apply: %v", err)
		}
		if assessment.Outcome != psports.PreAcceptanceControlNotConfigured {
			t.Fatalf("outcome = %q, want NOT_CONFIGURED——两类同场登记优先", assessment.Outcome)
		}
		if len(assessment.SupplementGaps) != 0 {
			t.Fatalf("supplement gaps = %v——登记那一路不落补充缺口", assessment.SupplementGaps)
		}
		if wantCodes := []string{"MEASUREMENT", "ZONE"}; !reflect.DeepEqual(assessment.EstimateGapCodes, wantCodes) {
			t.Fatalf("estimate gap codes = %v, want %v——登记那一路同样留痕", assessment.EstimateGapCodes, wantCodes)
		}
		if assessment.SettlementReason.String() != "ESTIMATE_DECLARATION_INCOMPLETE" {
			t.Fatalf("settlement reason = %q", assessment.SettlementReason)
		}
	})

	t.Run("address nature is registration-side too", func(t *testing.T) {
		fixture := incompleteWith(t,
			saports.PreAcceptanceTrialGap{Parcel: "P-1", Missing: []string{"ADDRESS_NATURE"}},
		)
		assessment, err := fixture.adapter.ApplyPreAcceptanceFinancialControl(context.Background(), fixture.request(t))
		if err != nil {
			t.Fatalf("apply: %v", err)
		}
		if assessment.Outcome != psports.PreAcceptanceControlNotConfigured {
			t.Fatalf("outcome = %q, want NOT_CONFIGURED", assessment.Outcome)
		}
	})

	t.Run("a gap code outside the closed set fails loudly", func(t *testing.T) {
		fixture := incompleteWith(t,
			saports.PreAcceptanceTrialGap{Parcel: "P-1", Missing: []string{"SOMETHING_NEW"}},
		)
		_, err := fixture.adapter.ApplyPreAcceptanceFinancialControl(context.Background(), fixture.request(t))
		if !errors.Is(err, psports.ErrUntranslatableProviderAnswer) {
			t.Fatalf("err = %v, want ErrUntranslatableProviderAnswer——集外缺项码不得静默归进某一路", err)
		}
	})
}

// termsFixtureWithBasis 把夹具切到只做信用校验的策略，授信依据由用例给：要证的是授信那几格的译法，
// 状况与暴露账本只为装配齐全。
func termsFixtureWithBasis(t *testing.T, basis *creditBasisDouble) *controlFixture {
	t.Helper()
	return termsFixtureWithViews(t, creditViews{basis: basis})
}

// creditViews 是信用校验那条路上 SA 要问的几口。零值格取装配齐全的默认：状况与暴露账本答得出、授信依据是
// 一份金额额度、基数口不会被问到——用例只拨它要证的那一口。
type creditViews struct {
	credit     *creditDouble
	basis      *creditBasisDouble
	ratioBases saports.CreditRatioBaseView
	exposures  *exposureLedgerDouble
}

func termsFixtureWithViews(t *testing.T, views creditViews) *controlFixture {
	t.Helper()
	if views.credit == nil {
		// 零值状况过不了 SA 的 CreditStanding.WithAuthorizedLimit：信用校验停在套额度那一步，问不到暴露账本。
		standing, err := sadomain.NewCreditStanding(settlementScope(t), 10_000, 0, false)
		if err != nil {
			t.Fatalf("new credit standing: %v", err)
		}
		views.credit = &creditDouble{standing: standing}
	}
	if views.basis == nil {
		views.basis = authorizedBasis(t, 10_000)
	}
	if views.ratioBases == nil {
		views.ratioBases = ratioBaseDouble{}
	}
	if views.exposures == nil {
		views.exposures = &exposureLedgerDouble{ledger: sadomain.NewCreditExposureLedger()}
	}
	fixture := newControlFixture(t)
	fixture.policy.policy = requiredPolicy(t, sadomain.TermsSettlement, sadomain.CreditCheckControl)
	fixture.adapter = adapter.NewPreAcceptanceControlAdapter(adapter.PreAcceptanceControlAdapterDeps{
		Apply: mustApplyHandler(t, fixture.estimateViews(saapplication.ApplyPreAcceptanceControlDeps{
			Policy:      fixture.policy,
			Balance:     fixture.balance,
			Freezes:     fixture.ledger,
			Credit:      views.credit,
			CreditBasis: views.basis,
			RatioBases:  views.ratioBases,
			Exposures:   views.exposures,
			Clock:       fixedClock{at: controlledAt},
		})),
		Scopes: fixture.scopes,
	})
	return fixture
}

// failingRatioBaseDouble 替基数取值那一口答「读不回」，好让比例额度那条路停在 CREDIT_RATIO_BASE_UNAVAILABLE。
type failingRatioBaseDouble struct{ err error }

func (double failingRatioBaseDouble) LoadCreditRatioBase(
	_ context.Context,
	_ sadomain.TenantID,
	_ sadomain.SettlementScope,
	_ sadomain.CreditRatioBase,
) (int64, bool, error) {
	return 0, false, double.err
}

// Covers: UC-PS-005/UC-PS-001 的释放补偿经适配器按原关联认领——本上下文记下的结果标识
// 译回提供方的控制请求身份，原冻结被释放、答`已收口`；`无可释放`同样是`已收口`，补偿据此收口（AT-PS-074
// 的 SA 半边）；账本读不回是`可重试未形成`，带提供方的原因，不是错误（ADR-0282 决定一）。
func TestAReleaseByTheRecordedResultIdentityFreesTheOriginalFreeze(t *testing.T) {
	fixture := newControlFixture(t)
	assessment, err := fixture.adapter.ApplyPreAcceptanceFinancialControl(context.Background(), fixture.request(t))
	if err != nil {
		t.Fatalf("apply: %v", err)
	}

	release := releaseRequestFor(t, fixture, assessment.Result)
	answer, err := fixture.adapter.ReleasePreAcceptanceControl(context.Background(), release)
	if err != nil || answer.Outcome != psports.ControlReleaseSettled {
		t.Fatalf("release = %+v err = %v, want SETTLED", answer, err)
	}

	requestID := value(t, sadomain.NewControlRequestID, "request-1/version-1")
	freeze, found := fixture.ledger.ledger.FindByRequest(requestID)
	if !found || freeze.Status() != sadomain.FreezeReleased {
		t.Fatalf("freeze = %#v found = %v, want the original freeze RELEASED", freeze, found)
	}

	t.Run("nothing to release is settled", func(t *testing.T) {
		fresh := newControlFixture(t)
		answer, err := fresh.adapter.ReleasePreAcceptanceControl(context.Background(), release)
		if err != nil || answer.Outcome != psports.ControlReleaseSettled {
			t.Fatalf("release with nothing frozen = %+v err = %v——对着一笔不存在的占用不收口，补偿会无休止重试", answer, err)
		}
	})

	t.Run("an unreachable ledger keeps the release retryable", func(t *testing.T) {
		broken := newControlFixture(t)
		broken.ledger.loadErr = errors.New("ledger unavailable")
		answer, err := broken.adapter.ReleasePreAcceptanceControl(context.Background(), release)
		if err != nil {
			t.Fatalf("账本读不回答成了错误 %v——依赖答不出在`可重试未形成`里答", err)
		}
		if answer.Outcome != psports.ControlReleaseNotFormed || answer.Reason.String() != "SA-FREEZE_LEDGER_UNAVAILABLE" {
			t.Fatalf("answer = %+v, want NOT_FORMED / SA-FREEZE_LEDGER_UNAVAILABLE", answer)
		}
	})
}

// releaseRequestFor 按一份已形成的控制结果装释放请求：结果标识与存下的作用域都取结果自己的。
func releaseRequestFor(t *testing.T, fixture *controlFixture, result psdomain.FinancialControlResult) psports.ControlReleaseRequest {
	t.Helper()
	request := fixture.request(t)
	return psports.ControlReleaseRequest{
		Identity:          request.Identity,
		ShipmentRequestID: request.ShipmentRequestID,
		SubmissionVersion: request.SubmissionVersion,
		ControlResultID:   result.ResultID(),
		Scope:             result.Scope(),
	}
}

// Covers: ADR-0282 决定四——施加用的那一份作用域随结果交回，三段与提供方冻结所在的作用域逐段相同。
func TestAnAppliedControlCarriesTheScopeItOccupied(t *testing.T) {
	fixture := newControlFixture(t)
	assessment, err := fixture.adapter.ApplyPreAcceptanceFinancialControl(context.Background(), fixture.request(t))
	if err != nil {
		t.Fatalf("apply: %v", err)
	}
	scope := assessment.Result.Scope()
	want := settlementScope(t)
	if !scope.Recorded() || scope.LegalEntity() != want.LegalEntity().String() ||
		scope.Account() != want.Account().String() || scope.Currency() != want.Currency().String() {
		t.Fatalf("结果上的作用域 = %+v, want 施加时那一份 %v/%v/%v", scope,
			want.LegalEntity(), want.Account(), want.Currency())
	}
}

// Covers: ADR-0282 决定四；票 code/71 风险一节（评审 N6）——释放按施加时存下的那一份作用域认领，不在释放时问作用域源。
// 施加之后作用域源变了（这里是答不出、换了一份账户两种），释放照样在原作用域上放掉原冻结；现查的话，前者放不了，
// 后者去另一个作用域认领、答无可释放，原占用静默成孤儿。
func TestAReleaseClaimsInTheScopeRecordedAtApplyTime(t *testing.T) {
	for name, drift := range map[string]func(*testing.T, *controlFixture){
		"作用域源答不出": func(_ *testing.T, fixture *controlFixture) {
			fixture.scopes.gap = adapter.ControlScopeNotAssembled
		},
		"账户换了一份": func(t *testing.T, fixture *controlFixture) {
			moved, err := sadomain.NewSettlementScope(
				value(t, sadomain.NewLegalEntityReference, "SYN-LEGAL-ENTITY-MOVED"),
				value(t, sadomain.NewSettlementAccountID, "SYN-ACCOUNT-MOVED"),
				value(t, sadomain.NewCurrencyCode, "USD"))
			if err != nil {
				t.Fatalf("new settlement scope: %v", err)
			}
			fixture.scopes.scope.Settlement = moved
		},
	} {
		t.Run(name, func(t *testing.T) {
			fixture := newControlFixture(t)
			assessment, err := fixture.adapter.ApplyPreAcceptanceFinancialControl(context.Background(), fixture.request(t))
			if err != nil {
				t.Fatalf("apply: %v", err)
			}
			drift(t, fixture)
			fixture.ledger.scopes = nil

			answer, err := fixture.adapter.ReleasePreAcceptanceControl(context.Background(),
				releaseRequestFor(t, fixture, assessment.Result))
			if err != nil || answer.Outcome != psports.ControlReleaseSettled {
				t.Fatalf("release = %+v err = %v, want SETTLED", answer, err)
			}
			if len(fixture.ledger.scopes) == 0 || fixture.ledger.scopes[0] != settlementScope(t) {
				t.Fatalf("释放读账本问的作用域 = %v, want 施加时那一份 %v", fixture.ledger.scopes, settlementScope(t))
			}
			freeze, found := fixture.ledger.ledger.FindByRequest(value(t, sadomain.NewControlRequestID, "request-1/version-1"))
			if !found || freeze.Status() != sadomain.FreezeReleased {
				t.Fatalf("freeze = %#v found = %v, want 原冻结已释放", freeze, found)
			}
		})
	}
}

// Covers: ADR-0282 决定一、四——没存下作用域的存量结果，适配器照样交零值作用域给提供方，由它短路答`未受理`，译成
// `确定未受理`、带提供方的原因；不去账本上认领，原冻结原样占着、等人处理。
func TestAReleaseWithoutARecordedScopeIsNotAccepted(t *testing.T) {
	fixture := newControlFixture(t)
	assessment, err := fixture.adapter.ApplyPreAcceptanceFinancialControl(context.Background(), fixture.request(t))
	if err != nil {
		t.Fatalf("apply: %v", err)
	}
	release := releaseRequestFor(t, fixture, assessment.Result)
	release.Scope = psdomain.OccupationScope{}
	fixture.ledger.scopes = nil

	answer, err := fixture.adapter.ReleasePreAcceptanceControl(context.Background(), release)
	if err != nil {
		t.Fatalf("release: %v——提供方的拒收是封闭集合里的一格，不是错误", err)
	}
	if answer.Outcome != psports.ControlReleaseNotAccepted || answer.Reason.String() != "SA-RELEASE_REQUEST_NOT_ACCEPTED" {
		t.Fatalf("answer = %+v, want NOT_ACCEPTED / SA-RELEASE_REQUEST_NOT_ACCEPTED", answer)
	}
	if len(fixture.ledger.scopes) != 0 {
		t.Fatalf("拒收前读了账本 %v", fixture.ledger.scopes)
	}
	freeze, found := fixture.ledger.ledger.FindByRequest(value(t, sadomain.NewControlRequestID, "request-1/version-1"))
	if !found || freeze.Status() != sadomain.FreezeHeld {
		t.Fatalf("freeze = %#v found = %v, want 原冻结原样占着", freeze, found)
	}
}

// Covers: 票 code/71「控制端口同此」——译不动的答复交回的错误包着端口的 ErrUntranslatableProviderAnswer，编排凭它认出这一格、
// 响亮上抛，不折成依赖不可用；本包自己的 ErrUntranslatableAnswer 照旧认得出。
func TestAnUntranslatableControlAnswerCarriesThePortSentinel(t *testing.T) {
	fixture := newControlFixture(t)
	fixture.scopes.gap = adapter.ControlScopeGap(99)

	_, err := fixture.adapter.ApplyPreAcceptanceFinancialControl(context.Background(), fixture.request(t))
	if !errors.Is(err, psports.ErrUntranslatableProviderAnswer) || !errors.Is(err, adapter.ErrUntranslatableAnswer) {
		t.Fatalf("err = %v, want 同时认得出端口哨兵与本包哨兵", err)
	}
}

// Covers: code/71 评审 N1；ADR-0282 决定一——提供方的施加编排交 error 只为编程错误（这里是试算口答了端口约定之外的错误），
// 适配器把它落进译不动那一格、带上端口哨兵，编排上抛而不是折成`财务控制不可用`内部重试。
func TestAnErrorFromTheProvidersApplyHandlerCarriesThePortSentinel(t *testing.T) {
	fixture := newControlFixture(t)
	fixture.trials.err = errors.New("pre-acceptance trials adapter: untranslatable price card answer")

	_, err := fixture.adapter.ApplyPreAcceptanceFinancialControl(context.Background(), fixture.request(t))
	if !errors.Is(err, psports.ErrUntranslatableProviderAnswer) || !errors.Is(err, adapter.ErrUntranslatableAnswer) {
		t.Fatalf("err = %v, want 带端口哨兵与本包哨兵的错误", err)
	}
}
