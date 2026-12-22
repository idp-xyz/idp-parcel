package application

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// ErrRecoveryMatterNotFound 说明没有这一项追偿（他租户的与不存在的同答）。
var ErrRecoveryMatterNotFound = errors.New("settlement accounting: recovery matter was not found")

// RecoveryAmountHold 说这一项追偿此刻为什么核定不了应追偿金额。空就是可以核定。
type RecoveryAmountHold string

const (
	// RecoveryAmountHoldClosed：这一项已经不追了。
	RecoveryAmountHoldClosed RecoveryAmountHold = "MATTER_CLOSED"
	// RecoveryAmountHoldAccepted：对方已经照先前的数认可了，再改主张的数，认可的就不知道是对着哪一个数。
	RecoveryAmountHoldAccepted RecoveryAmountHold = "ALREADY_ACCEPTED"
	// RecoveryAmountHoldCurrency：说不出该用哪种币：供应商没收过费、条款没写、货值没报，也没设本位币。由人选一种再算。
	RecoveryAmountHoldCurrency RecoveryAmountHold = "CURRENCY_REQUIRED"
)

// RecoveryAmountQuery 指名要看哪一项追偿的应追偿金额。Currency 空就按默认；Loss 是核定的人填的货损，没填就按条款默认。
type RecoveryAmountQuery struct {
	Matter   domain.RecoveryMatterReference
	Currency string
	Loss     *domain.CompensationMoney
	// Customers 是看的人的客户可见范围：追偿是对供应商的事，人人看得见，只有赔给客户多少要看得见那家客户才带出。
	Customers domain.CustomerVisibility
}

// RecoveryAmountStanding 是核定一项追偿的应追偿金额要看的全部：向谁追、凭什么、按条款算出来的数、先前各次，以及这件货赔了客户多少。
// 赔了客户多少只给人参照，不进计算：向供应商能追多少由它的协议定，与赔给客户的数各算各的。
type RecoveryAmountStanding struct {
	Matter               ports.RecoveryForAmount
	Hold                 RecoveryAmountHold
	Currency             string
	DeclaredValue        domain.CompensationMoney
	DeclaredValueAbsence ports.DeclaredValueAbsence
	Computation          domain.CompensationComputation
	Decisions            []domain.RecoveryAmount
	// PaidToCustomer 是这一项追偿对应的那项索赔最近一次核定给客户的合计；没有对应索赔、还没核定、或看的人看不见那家客户就是零值。
	PaidToCustomer domain.CompensationMoney
}

// RecoveryAmountOutcome 是一次核定的业务答案。
type RecoveryAmountOutcome uint8

const (
	RecoveryAmountOutcomeInvalid RecoveryAmountOutcome = iota
	RecoveryAmountDecided
	// RecoveryAmountStale：页面打开之后已有别人核定过这一项，要重看再定。
	RecoveryAmountStale
	// RecoveryAmountHeld：此刻核定不了，为什么见 Standing.Hold。
	RecoveryAmountHeld
	// RecoveryAmountRefused：提交的内容不成立，为什么见 Refusal。
	RecoveryAmountRefused
)

func (outcome RecoveryAmountOutcome) String() string {
	switch outcome {
	case RecoveryAmountDecided:
		return "RECOVERY_AMOUNT_DECIDED"
	case RecoveryAmountStale:
		return "RECOVERY_AMOUNT_STALE"
	case RecoveryAmountHeld:
		return "RECOVERY_AMOUNT_HELD"
	case RecoveryAmountRefused:
		return "NOT_ACCEPTED"
	default:
		return ""
	}
}

// RecoveryAmountRefusal 指名提交里不成立的是哪一件。
type RecoveryAmountRefusal string

const (
	RecoveryAmountRefusedCurrency      RecoveryAmountRefusal = "CURRENCY_UNKNOWN"
	RecoveryAmountRefusedLossCurrency  RecoveryAmountRefusal = "LOSS_CURRENCY_UNKNOWN"
	RecoveryAmountRefusedLossOverLimit RecoveryAmountRefusal = "LOSS_OVER_DECLARED_VALUE"
	RecoveryAmountRefusedLossNotUsed   RecoveryAmountRefusal = "LOSS_NOT_USED"
	RecoveryAmountRefusedReason        RecoveryAmountRefusal = "REASON_REQUIRED"
	RecoveryAmountRefusedNothing       RecoveryAmountRefusal = "NOTHING_TO_RECOVER"
	RecoveryAmountRefusedUnchanged     RecoveryAmountRefusal = "UNCHANGED"
	RecoveryAmountRefusedInvalid       RecoveryAmountRefusal = "INVALID_AMOUNT"
)

// ErrRecoveryCurrencyUnknown 说明选的币种认不出。
var ErrRecoveryCurrencyUnknown = errors.New("settlement accounting: recovery currency is unknown")

// DecideRecoveryAmountCommand 携带一次核定。PriorDecisions 是核定的人当时看到先前核定过几次，对不上就答已变化。
type DecideRecoveryAmountCommand struct {
	TenantID       domain.TenantID
	Matter         domain.RecoveryMatterReference
	PriorDecisions int
	Currency       string
	Loss           *domain.CompensationMoney
	GoodsMinor     int64
	FreightMinor   int64
	Reason         string
	DecidedBy      string
	Customers      domain.CustomerVisibility
}

// RecoveryAmountResult 是核定的答案，连同定下之后（或没定成时）的全貌。
type RecoveryAmountResult struct {
	Outcome  RecoveryAmountOutcome
	Refusal  RecoveryAmountRefusal
	Standing RecoveryAmountStanding
}

// RecoveryAmountDeps 收拢协作方，一个都不许缺。
type RecoveryAmountDeps struct {
	Matters        ports.RecoveryMatterView
	Suppliers      ports.ParcelSupplierView
	Terms          ports.SupplierCompensationTermsView
	DeclaredValues ports.ParcelDeclaredValueView
	Weights        ports.CompensationWeightView
	Conversions    ports.OperatingConversionStore
	Rates          ports.OperatingRateView
	Amounts        ports.RecoveryAmountStore
	Compensations  ports.ClaimCompensationStore
	Downstream     ports.RecoveryAmountHandoff
	Clock          ports.Clock
}

// RecoveryAmountHandler 算、定向供应商应追偿多少。它只认追偿那一侧立下的事项，不另判该不该追；对方认多少、钱收没收到都不在这里。
type RecoveryAmountHandler struct {
	deps     RecoveryAmountDeps
	computer compensationComputer
}

func NewRecoveryAmountHandler(deps RecoveryAmountDeps) (*RecoveryAmountHandler, error) {
	if deps.Matters == nil || deps.Suppliers == nil || deps.Terms == nil || deps.DeclaredValues == nil || deps.Weights == nil ||
		deps.Conversions == nil || deps.Rates == nil || deps.Amounts == nil || deps.Compensations == nil ||
		deps.Downstream == nil || deps.Clock == nil {
		return nil, fmt.Errorf("%w: recovery amount", ErrNilDependency)
	}
	return &RecoveryAmountHandler{deps: deps, computer: compensationComputer{
		declaredValues: deps.DeclaredValues, weights: deps.Weights, conversions: deps.Conversions, rates: deps.Rates, clock: deps.Clock,
	}}, nil
}

// Standing 交回一项追偿的应追偿金额全貌；填了币种、货损就照它算。第二个返回值是货损哪里不成立，此时仍交按条款默认算的那一份。
func (handler *RecoveryAmountHandler) Standing(
	ctx context.Context,
	tenant domain.TenantID,
	query RecoveryAmountQuery,
) (RecoveryAmountStanding, LossRefusal, error) {
	matter, found, err := handler.deps.Matters.LoadRecoveryForAmount(ctx, tenant, query.Matter)
	if err != nil {
		return RecoveryAmountStanding{}, LossAccepted, fmt.Errorf("recovery amount: matter: %w", err)
	}
	if !found {
		return RecoveryAmountStanding{}, LossAccepted, ErrRecoveryMatterNotFound
	}
	decisions, err := handler.deps.Amounts.ListRecoveryAmounts(ctx, tenant, query.Matter)
	if err != nil {
		return RecoveryAmountStanding{}, LossAccepted, fmt.Errorf("recovery amount: decisions: %w", err)
	}
	return handler.assemble(ctx, tenant, matter, decisions, query)
}

func (handler *RecoveryAmountHandler) assemble(
	ctx context.Context,
	tenant domain.TenantID,
	matter ports.RecoveryForAmount,
	decisions []domain.RecoveryAmount,
	query RecoveryAmountQuery,
) (RecoveryAmountStanding, LossRefusal, error) {
	standing := RecoveryAmountStanding{Matter: matter, Decisions: decisions}
	switch {
	case matter.Closed:
		standing.Hold = RecoveryAmountHoldClosed
	case matter.Accepted:
		standing.Hold = RecoveryAmountHoldAccepted
	}
	if matter.Claim != nil {
		given, err := handler.deps.Compensations.ListForClaim(ctx, tenant, *matter.Claim)
		if err != nil {
			return RecoveryAmountStanding{}, LossAccepted, fmt.Errorf("recovery amount: paid to customer: %w", err)
		}
		if len(given) > 0 {
			if latest := given[len(given)-1].Compensation; query.Customers.Sees(latest.Customer()) {
				standing.PaidToCustomer = domain.CompensationMoney{Currency: latest.Scope().Currency().String(), AmountMinor: latest.TotalMinor()}
			}
		}
	}
	// 核定不了的不再算：算出一份数摆在那里，看的人会以为还能照它定。
	if standing.Hold != "" {
		return standing, LossAccepted, nil
	}

	parcel, err := domain.NewParcelReference(matter.Parcel)
	if err != nil {
		return RecoveryAmountStanding{}, LossAccepted, fmt.Errorf("recovery amount: parcel: %w", err)
	}
	freight, err := handler.costsOf(ctx, tenant, parcel, matter)
	if err != nil {
		return RecoveryAmountStanding{}, LossAccepted, err
	}
	var terms *domain.CompensationTerms
	if matter.Agreement != "" {
		agreed, written, err := handler.deps.Terms.SupplierCompensationTermsFor(ctx, tenant, matter.Agreement, matter.Kind)
		if err != nil {
			return RecoveryAmountStanding{}, LossAccepted, fmt.Errorf("recovery amount: terms: %w", err)
		}
		if written {
			terms = &agreed
		}
	}
	if standing.Currency, err = handler.currencyOf(ctx, tenant, parcel, query.Currency, decisions, freight, terms); err != nil {
		return RecoveryAmountStanding{}, LossAccepted, err
	}
	if standing.Currency == "" {
		standing.Hold = RecoveryAmountHoldCurrency
		return standing, LossAccepted, nil
	}
	computed, err := handler.computer.compute(ctx, tenant, compensationCase{
		Parcel: parcel, Terms: terms, Freight: freight, Currency: standing.Currency, Entered: query.Loss,
	})
	if err != nil {
		return RecoveryAmountStanding{}, LossAccepted, fmt.Errorf("recovery amount: %w", err)
	}
	standing.DeclaredValue, standing.DeclaredValueAbsence = computed.DeclaredValue, computed.DeclaredValueAbsence
	standing.Computation = computed.Computation
	return standing, computed.Loss, nil
}

// costsOf 取这一方凭这一版协议为这件包裹收的钱，条款写了退运费时按它退。成本由价卡算出、或凭原件登记，本来就作数，不等账单来确认。
// 不凭协议追的没有这一项：没说凭哪一版，也就说不出退哪几笔。
func (handler *RecoveryAmountHandler) costsOf(
	ctx context.Context,
	tenant domain.TenantID,
	parcel domain.ParcelReference,
	matter ports.RecoveryForAmount,
) ([]domain.FreightCharge, error) {
	if matter.Agreement == "" {
		return nil, nil
	}
	suppliers, err := handler.deps.Suppliers.SuppliersOfParcel(ctx, tenant, parcel)
	if err != nil {
		return nil, fmt.Errorf("recovery amount: suppliers: %w", err)
	}
	var freight []domain.FreightCharge
	for _, supplier := range suppliers {
		if supplier.Supplier != matter.Counterparty || supplier.Agreement != matter.Agreement || supplier.LegalEntity != matter.LegalEntity {
			continue
		}
		for _, cost := range supplier.Costs {
			charge := domain.FreightCharge{
				Charge: cost.Source, Currency: cost.Currency, NetMinor: cost.AmountMinor, Confirmed: true, SharedCount: cost.Parcels,
			}
			if cost.FeeItem != "" {
				if charge.FeeItem, err = domain.NewFeeItemReference(cost.FeeItem); err != nil {
					return nil, fmt.Errorf("recovery amount: fee item: %w", err)
				}
			}
			freight = append(freight, charge)
		}
	}
	return freight, nil
}

// currencyOf 定用哪种币主张。人选了就照选的；没选先取上一次核定的，再依次取这一方向我们收费的、条款写的、货值报的、租户的本位币。
func (handler *RecoveryAmountHandler) currencyOf(
	ctx context.Context,
	tenant domain.TenantID,
	parcel domain.ParcelReference,
	asked string,
	decisions []domain.RecoveryAmount,
	freight []domain.FreightCharge,
	terms *domain.CompensationTerms,
) (string, error) {
	if asked = strings.TrimSpace(asked); asked != "" {
		if _, known := handler.deps.Rates.MinorScale(asked); !known {
			return "", ErrRecoveryCurrencyUnknown
		}
		return asked, nil
	}
	if len(decisions) > 0 {
		return decisions[len(decisions)-1].Currency().String(), nil
	}
	if len(freight) > 0 {
		return freight[0].Currency, nil
	}
	if terms != nil && terms.Currency != "" {
		return terms.Currency, nil
	}
	declared, absence, err := handler.deps.DeclaredValues.LoadParcelDeclaredValue(ctx, tenant, parcel)
	if err != nil {
		return "", fmt.Errorf("recovery amount: declared value: %w", err)
	}
	if absence == ports.DeclaredValueKnown {
		return declared.Currency, nil
	}
	conversions, err := handler.deps.Conversions.ListOperatingConversions(ctx, tenant)
	if err != nil {
		return "", fmt.Errorf("recovery amount: conversions: %w", err)
	}
	if len(conversions) > 0 {
		return conversions[0].Reporting(), nil
	}
	return "", nil
}

// Decide 核定一次，须在事务里。两个人同时定同一次，后到的那个落库时撞上同一个次序，答已变化。
func (handler *RecoveryAmountHandler) Decide(
	ctx context.Context,
	command DecideRecoveryAmountCommand,
) (RecoveryAmountResult, error) {
	standing, lossRefusal, err := handler.Standing(ctx, command.TenantID, RecoveryAmountQuery{
		Customers: command.Customers,
		Matter:    command.Matter, Currency: command.Currency, Loss: command.Loss,
	})
	if errors.Is(err, ErrRecoveryCurrencyUnknown) {
		return RecoveryAmountResult{Outcome: RecoveryAmountRefused, Refusal: RecoveryAmountRefusedCurrency}, nil
	}
	if err != nil {
		return RecoveryAmountResult{}, err
	}
	result := RecoveryAmountResult{Standing: standing}
	switch {
	case len(standing.Decisions) != command.PriorDecisions:
		result.Outcome = RecoveryAmountStale
		return result, nil
	case standing.Hold != "":
		result.Outcome = RecoveryAmountHeld
		return result, nil
	case lossRefusal != LossAccepted:
		result.Outcome, result.Refusal = RecoveryAmountRefused, recoveryRefusalOfLoss(lossRefusal)
		return result, nil
	}
	// 截到微秒：库里的时刻只到微秒，带着纳秒交出去的与读回来的就不是同一个时刻。
	now := handler.deps.Clock.Now().UTC().Truncate(time.Microsecond)
	decision, err := recoveryDecisionOf(command, standing, now)
	if err != nil {
		return RecoveryAmountResult{}, err
	}
	amount, err := domain.DecideRecoveryAmount(decision, standing.Decisions)
	if err != nil {
		refusal, refused := recoveryRefusalOfDecision(err)
		if !refused {
			return RecoveryAmountResult{}, err
		}
		result.Outcome, result.Refusal = RecoveryAmountRefused, refusal
		return result, nil
	}
	saved, err := handler.deps.Amounts.SaveRecoveryAmount(ctx, command.TenantID, amount, now)
	if err != nil {
		return RecoveryAmountResult{}, fmt.Errorf("recovery amount: save: %w", err)
	}
	if saved == ports.RecoveryAmountSequenceTaken {
		result.Outcome = RecoveryAmountStale
		return result, nil
	}
	if err := handler.deps.Downstream.HandOffRecoveryAmount(ctx, command.TenantID, amount, now); err != nil {
		return RecoveryAmountResult{}, fmt.Errorf("recovery amount: hand off: %w", err)
	}
	result.Standing.Decisions = append(result.Standing.Decisions, amount)
	result.Outcome = RecoveryAmountDecided
	return result, nil
}

func recoveryDecisionOf(
	command DecideRecoveryAmountCommand,
	standing RecoveryAmountStanding,
	now time.Time,
) (domain.RecoveryAmountDecision, error) {
	matter := standing.Matter
	decision := domain.RecoveryAmountDecision{
		Matter: command.Matter, Basis: matter.Agreement, GoodsMinor: command.GoodsMinor, FreightMinor: command.FreightMinor,
		Computation: standing.Computation, Reason: command.Reason, DecidedBy: command.DecidedBy, DecidedAt: now,
	}
	if decision.Basis == "" {
		decision.Basis = matter.Grounds
	}
	var err error
	if decision.Parcel, err = domain.NewParcelReference(matter.Parcel); err != nil {
		return domain.RecoveryAmountDecision{}, fmt.Errorf("recovery amount: parcel: %w", err)
	}
	if decision.Counterparty, err = domain.NewRecoveryCounterpartyReference(matter.Counterparty); err != nil {
		return domain.RecoveryAmountDecision{}, fmt.Errorf("recovery amount: counterparty: %w", err)
	}
	if decision.LegalEntity, err = domain.NewLegalEntityReference(matter.LegalEntity); err != nil {
		return domain.RecoveryAmountDecision{}, fmt.Errorf("recovery amount: legal entity: %w", err)
	}
	if decision.Currency, err = domain.NewCurrencyCode(standing.Currency); err != nil {
		return domain.RecoveryAmountDecision{}, fmt.Errorf("recovery amount: currency: %w", err)
	}
	return decision, nil
}

func recoveryRefusalOfLoss(refusal LossRefusal) RecoveryAmountRefusal {
	switch refusal {
	case LossOverDeclared:
		return RecoveryAmountRefusedLossOverLimit
	case LossNotUsed:
		return RecoveryAmountRefusedLossNotUsed
	default:
		return RecoveryAmountRefusedLossCurrency
	}
}

func recoveryRefusalOfDecision(err error) (RecoveryAmountRefusal, bool) {
	switch {
	case errors.Is(err, domain.ErrRecoveryAmountReasonMissing):
		return RecoveryAmountRefusedReason, true
	case errors.Is(err, domain.ErrRecoveryAmountNothing):
		return RecoveryAmountRefusedNothing, true
	case errors.Is(err, domain.ErrRecoveryAmountUnchanged):
		return RecoveryAmountRefusedUnchanged, true
	case errors.Is(err, domain.ErrInvalidRecoveryAmount):
		return RecoveryAmountRefusedInvalid, true
	default:
		return "", false
	}
}
