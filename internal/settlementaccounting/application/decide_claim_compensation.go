package application

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// CompensationHold 说这一项索赔此刻为什么核定不了赔付。空就是可以核定。
type CompensationHold string

const (
	// CompensationHoldLiabilityPending：还没有责任结论。
	CompensationHoldLiabilityPending CompensationHold = "LIABILITY_PENDING"
	// CompensationHoldNothingDue：责任不成立或认定不了，先前也没赔过，没有要核定的。
	CompensationHoldNothingDue CompensationHold = "NOTHING_DUE"
	// CompensationHoldParcelUnresolved：索赔的对象不是一件已接受委托里的包裹，找不到该赔进哪个账户。
	CompensationHoldParcelUnresolved CompensationHold = "PARCEL_UNRESOLVED"
	// CompensationHoldPolicyNotAdopted：接受委托时没有采用结算政策，说不出结算账户与币种。
	CompensationHoldPolicyNotAdopted CompensationHold = "SETTLEMENT_POLICY_NOT_ADOPTED"
	// CompensationHoldAccountNotRegistered：结算政策有，对应的应收账户还没登记。
	CompensationHoldAccountNotRegistered CompensationHold = "SETTLEMENT_ACCOUNT_NOT_REGISTERED"
)

// ErrClaimNotFound 说明没有这一项索赔（他租户的与不存在的同答）。
var ErrClaimNotFound = errors.New("settlement accounting: claim to compensate was not found")

// CompensationQuery 指名要看哪一项索赔的赔付。Loss 是核定的人填的货损金额，没填就按条款默认。
type CompensationQuery struct {
	Claim domain.CompensatedClaim
	Loss  *domain.CompensationMoney
}

// CompensationStanding 是核定一项索赔的赔付要看的全部：索赔的责任结论、该进哪个账户、按条款算出来的数，以及先前各次。
type CompensationStanding struct {
	Claim         ports.ClaimForCompensation
	Hold          CompensationHold
	Scope         domain.SettlementScope
	DeclaredValue domain.CompensationMoney
	// DeclaredValueAbsence 只在条款以申报货值为限时有意义。
	DeclaredValueAbsence ports.DeclaredValueAbsence
	Computation          domain.CompensationComputation
	Decisions            []ports.ClaimCompensationStanding
}

// LossRefusal 是填的货损金额不成立。
type LossRefusal string

const (
	LossAccepted LossRefusal = ""
	// LossCurrencyUnknown：认不出的币种。
	LossCurrencyUnknown LossRefusal = "CURRENCY_UNKNOWN"
	// LossOverDeclared：条款以申报货值为限，填的货损超过了申报货值或换了币种。
	LossOverDeclared LossRefusal = "OVER_DECLARED"
	// LossNotUsed：条款不赔货值，填货损没有用处。
	LossNotUsed LossRefusal = "NOT_USED"
)

// ClaimCompensationOutcome 是一次核定的业务答案。
type ClaimCompensationOutcome uint8

const (
	ClaimCompensationOutcomeInvalid ClaimCompensationOutcome = iota
	ClaimCompensationDecided
	// ClaimCompensationStale：页面打开之后责任结论变了，或已有别人核定过这一项，要重看再定。
	ClaimCompensationStale
	// ClaimCompensationHeld：此刻核定不了，为什么见 Standing.Hold。
	ClaimCompensationHeld
	// ClaimCompensationRefused：提交的内容不成立，为什么见 Refusal。
	ClaimCompensationRefused
)

func (outcome ClaimCompensationOutcome) String() string {
	switch outcome {
	case ClaimCompensationDecided:
		return "COMPENSATION_DECIDED"
	case ClaimCompensationStale:
		return "COMPENSATION_STALE"
	case ClaimCompensationHeld:
		return "COMPENSATION_HELD"
	case ClaimCompensationRefused:
		return "NOT_ACCEPTED"
	default:
		return ""
	}
}

// ClaimCompensationRefusal 指名提交里不成立的是哪一件。
type ClaimCompensationRefusal string

const (
	CompensationRefusedLossCurrency  ClaimCompensationRefusal = "LOSS_CURRENCY_UNKNOWN"
	CompensationRefusedLossOverLimit ClaimCompensationRefusal = "LOSS_OVER_DECLARED_VALUE"
	CompensationRefusedLossNotUsed   ClaimCompensationRefusal = "LOSS_NOT_USED"
	CompensationRefusedReason        ClaimCompensationRefusal = "REASON_REQUIRED"
	CompensationRefusedNoLiability   ClaimCompensationRefusal = "LIABILITY_NOT_ESTABLISHED"
	CompensationRefusedRecovery      ClaimCompensationRefusal = "RECOVERY_CANNOT_BE_PAID_OUT"
	CompensationRefusedNothingToPay  ClaimCompensationRefusal = "NOTHING_TO_PAY_OUT"
	CompensationRefusedUnchanged     ClaimCompensationRefusal = "UNCHANGED"
	CompensationRefusedInvalid       ClaimCompensationRefusal = "INVALID_AMOUNT"
)

// DecideClaimCompensationCommand 携带一次核定。ConclusionVersion 与 PriorDecisions 是核定的人当时看到的那一版结论与先前
// 核定过几次：对不上就答已变化，不拿一份旧页面上定的数盖过别人刚定的。
type DecideClaimCompensationCommand struct {
	TenantID          domain.TenantID
	Claim             domain.CompensatedClaim
	ConclusionVersion int
	PriorDecisions    int
	Loss              *domain.CompensationMoney
	GoodsMinor        int64
	FreightMinor      int64
	Method            domain.CompensationMethod
	Reason            string
	DecidedBy         string
}

// ClaimCompensationResult 是核定的答案，连同定下之后（或没定成时）的全貌。
type ClaimCompensationResult struct {
	Outcome  ClaimCompensationOutcome
	Refusal  ClaimCompensationRefusal
	Standing CompensationStanding
}

// ClaimCompensationDeps 收拢协作方，一个都不许缺。
type ClaimCompensationDeps struct {
	Claims         ports.CompensationClaimView
	Resolutions    ports.ParcelCommercialResolutionView
	Terms          ports.AdoptedSettlementTermsView
	Accounts       ports.SettlementAccountView
	Rules          ports.CompensationTermsView
	DeclaredValues ports.ParcelDeclaredValueView
	Weights        ports.CompensationWeightView
	Freight        ports.ParcelFreightView
	Conversions    ports.OperatingConversionStore
	Rates          ports.OperatingRateView
	Compensations  ports.ClaimCompensationStore
	Balances       ports.OperationalBalanceAdvance
	Books          ports.CustomerReceiptBooks
	PositionRaised ports.OperationalPositionRaisedHandoff
	Downstream     ports.ClaimCompensationHandoff
	Clock          ports.Clock
}

// ClaimCompensationHandler 算、定索赔的赔付。它只认索赔那一侧已有的责任结论，不另判责任；定下之后同一事务里重算客户余额、
// 交出「赔付已核定」。
type ClaimCompensationHandler struct {
	deps ClaimCompensationDeps
}

func NewClaimCompensationHandler(deps ClaimCompensationDeps) (*ClaimCompensationHandler, error) {
	if deps.Claims == nil || deps.Resolutions == nil || deps.Terms == nil || deps.Accounts == nil || deps.Rules == nil ||
		deps.DeclaredValues == nil || deps.Weights == nil || deps.Freight == nil || deps.Conversions == nil ||
		deps.Rates == nil || deps.Compensations == nil || deps.Balances == nil || deps.Books == nil ||
		deps.PositionRaised == nil || deps.Downstream == nil || deps.Clock == nil {
		return nil, fmt.Errorf("%w: claim compensation", ErrNilDependency)
	}
	return &ClaimCompensationHandler{deps: deps}, nil
}

// Standing 交回一项索赔的赔付全貌；填了货损就照它算。第二个返回值是货损哪里不成立，此时仍交按条款默认算的那一份。
func (handler *ClaimCompensationHandler) Standing(
	ctx context.Context,
	tenant domain.TenantID,
	query CompensationQuery,
) (CompensationStanding, LossRefusal, error) {
	claim, found, err := handler.deps.Claims.LoadClaimForCompensation(ctx, tenant, query.Claim)
	if err != nil {
		return CompensationStanding{}, LossAccepted, fmt.Errorf("claim compensation: claim: %w", err)
	}
	if !found {
		return CompensationStanding{}, LossAccepted, ErrClaimNotFound
	}
	decisions, err := handler.deps.Compensations.ListForClaim(ctx, tenant, query.Claim)
	if err != nil {
		return CompensationStanding{}, LossAccepted, fmt.Errorf("claim compensation: decisions: %w", err)
	}
	return handler.assemble(ctx, tenant, claim, decisions, query.Loss)
}

func (handler *ClaimCompensationHandler) assemble(
	ctx context.Context,
	tenant domain.TenantID,
	claim ports.ClaimForCompensation,
	decisions []ports.ClaimCompensationStanding,
	entered *domain.CompensationMoney,
) (CompensationStanding, LossRefusal, error) {
	standing := CompensationStanding{Claim: claim, Decisions: decisions}
	switch {
	case claim.Liability == domain.ClaimLiabilityPending:
		standing.Hold = CompensationHoldLiabilityPending
		return standing, LossAccepted, nil
	case claim.Liability != domain.ClaimLiabilityEstablished && len(decisions) == 0:
		standing.Hold = CompensationHoldNothingDue
		return standing, LossAccepted, nil
	}
	parcel, err := domain.NewParcelReference(claim.Target)
	if err != nil {
		standing.Hold = CompensationHoldParcelUnresolved
		return standing, LossAccepted, nil
	}
	scope, hold, err := handler.scopeOf(ctx, tenant, parcel)
	if err != nil || hold != "" {
		standing.Hold = hold
		return standing, LossAccepted, err
	}
	standing.Scope = scope

	input := domain.CompensationInput{AccountCurrency: scope.Currency().String()}
	if input.Freight, err = handler.deps.Freight.LoadParcelFreight(ctx, tenant, parcel); err != nil {
		return CompensationStanding{}, LossAccepted, fmt.Errorf("claim compensation: freight: %w", err)
	}
	terms, registered, err := handler.deps.Rules.CompensationTermsFor(ctx, tenant, parcel, claim.Kind)
	if err != nil {
		return CompensationStanding{}, LossAccepted, fmt.Errorf("claim compensation: terms: %w", err)
	}
	// 没有规则时也读申报货值：金额由人填，得有个依据摆在眼前，计算不用它。
	if !registered || terms.Basis == domain.CompensateDeclaredValue {
		standing.DeclaredValue, standing.DeclaredValueAbsence, err = handler.deps.DeclaredValues.LoadParcelDeclaredValue(ctx, tenant, parcel)
		if err != nil {
			return CompensationStanding{}, LossAccepted, fmt.Errorf("claim compensation: declared value: %w", err)
		}
	}
	refusal := LossAccepted
	if registered {
		input.Terms = &terms
		input.Loss, input.LossSource, refusal = handler.lossOf(terms, standing, entered)
		if terms.KilogramCapMinor > 0 {
			if input.Weight, err = handler.deps.Weights.LoadCompensationWeight(ctx, tenant, parcel); err != nil {
				return CompensationStanding{}, LossAccepted, fmt.Errorf("claim compensation: weight: %w", err)
			}
		}
		if input.Exchange, err = handler.exchangeFor(ctx, tenant, input.Loss.Currency, terms.Currency, input.AccountCurrency); err != nil {
			return CompensationStanding{}, LossAccepted, err
		}
	}
	if standing.Computation, err = domain.ComputeClaimCompensation(input); err != nil {
		return CompensationStanding{}, LossAccepted, fmt.Errorf("claim compensation: %w", err)
	}
	return standing, refusal, nil
}

// lossOf 定货损金额。以申报货值为限的，默认就是申报货值，往下改是部分受损；申报货值读不出来时才收核定的人填的数，它要写明依据。
func (handler *ClaimCompensationHandler) lossOf(
	terms domain.CompensationTerms,
	standing CompensationStanding,
	entered *domain.CompensationMoney,
) (domain.CompensationMoney, domain.CompensationLossSource, LossRefusal) {
	declared, known := standing.DeclaredValue, standing.DeclaredValueAbsence == ports.DeclaredValueKnown
	fallback, source := domain.CompensationMoney{}, domain.CompensationLossSource("")
	if terms.Basis == domain.CompensateDeclaredValue && known {
		fallback, source = declared, domain.CompensationLossDeclared
	}
	if entered == nil {
		return fallback, source, LossAccepted
	}
	if terms.Basis == domain.CompensateNoGoods {
		return fallback, source, LossNotUsed
	}
	if _, recognised := handler.deps.Rates.MinorScale(entered.Currency); !recognised || entered.AmountMinor < 0 {
		return fallback, source, LossCurrencyUnknown
	}
	if source == domain.CompensationLossDeclared {
		if entered.Currency != declared.Currency || entered.AmountMinor > declared.AmountMinor {
			return fallback, source, LossOverDeclared
		}
		if entered.AmountMinor == declared.AmountMinor {
			return fallback, source, LossAccepted
		}
	}
	return *entered, domain.CompensationLossEntered, LossAccepted
}

// scopeOf 走「包裹 → 接受时的商业解析 → 采用的结算政策 → 应收账户」那条链，与给这件包裹计费时落到的是同一个账户。
func (handler *ClaimCompensationHandler) scopeOf(
	ctx context.Context,
	tenant domain.TenantID,
	parcel domain.ParcelReference,
) (domain.SettlementScope, CompensationHold, error) {
	resolution, resolved, err := handler.deps.Resolutions.LoadParcelCommercialResolution(ctx, tenant, parcel)
	if err != nil {
		return domain.SettlementScope{}, "", fmt.Errorf("claim compensation: commercial resolution: %w", err)
	}
	if !resolved {
		return domain.SettlementScope{}, CompensationHoldParcelUnresolved, nil
	}
	terms, adopted, err := handler.deps.Terms.LoadAdoptedSettlementTerms(ctx, tenant, resolution)
	if err != nil {
		return domain.SettlementScope{}, "", fmt.Errorf("claim compensation: settlement terms: %w", err)
	}
	if !adopted {
		return domain.SettlementScope{}, CompensationHoldPolicyNotAdopted, nil
	}
	key, err := terms.AccountKey(domain.ChargeReceivable)
	if err != nil {
		return domain.SettlementScope{}, "", fmt.Errorf("claim compensation: account key: %w", err)
	}
	account, registered, err := handler.deps.Accounts.Find(ctx, tenant, key)
	if err != nil {
		return domain.SettlementScope{}, "", fmt.Errorf("claim compensation: settlement account: %w", err)
	}
	if !registered {
		return domain.SettlementScope{}, CompensationHoldAccountNotRegistered, nil
	}
	scope, err := domain.NewSettlementScope(key.LegalEntity(), account, key.Currency())
	if err != nil {
		return domain.SettlementScope{}, "", fmt.Errorf("claim compensation: scope: %w", err)
	}
	return scope, "", nil
}

// exchangeFor 取这次折算要的汇率，取的是此刻的：赔付按核定那天的汇率折，与费用、成本各按自己发生那天折是同一条道理。
// 只有一种币就不取；取不到的那一种不补，计算停在缺汇率上。
func (handler *ClaimCompensationHandler) exchangeFor(
	ctx context.Context,
	tenant domain.TenantID,
	currencies ...string,
) (domain.CompensationExchange, error) {
	exchange := domain.CompensationExchange{Scales: map[string]int{}}
	for _, currency := range currencies {
		if currency == "" {
			continue
		}
		if scale, known := handler.deps.Rates.MinorScale(currency); known {
			exchange.Scales[currency] = scale
		}
	}
	if len(exchange.Scales) < 2 {
		return exchange, nil
	}
	conversions, err := handler.deps.Conversions.ListOperatingConversions(ctx, tenant)
	if err != nil {
		return domain.CompensationExchange{}, fmt.Errorf("claim compensation: conversions: %w", err)
	}
	for _, conversion := range conversions {
		exchange.Reporting = conversion.Reporting()
		if _, needed := exchange.Scales[conversion.From()]; !needed {
			continue
		}
		rate, found, err := handler.deps.Rates.RateAt(ctx, tenant, conversion.Series(), handler.deps.Clock.Now())
		if err != nil {
			return domain.CompensationExchange{}, fmt.Errorf("claim compensation: rate %s: %w", conversion.Series(), err)
		}
		if found {
			exchange.Rates = append(exchange.Rates, domain.CompensationRate{
				Currency: conversion.From(), Series: rate.Series, SeriesVersion: rate.SeriesVersion, Rate: rate.Rate,
			})
		}
	}
	return exchange, nil
}

// Decide 核定一次，须在事务里。先锁这一项先前的各次核定，再锁客户作用域（资金侧同一条锁序），锁住之后读到的「给出去没有」
// 与余额到提交都作数。
func (handler *ClaimCompensationHandler) Decide(
	ctx context.Context,
	command DecideClaimCompensationCommand,
) (ClaimCompensationResult, error) {
	earlier, err := handler.deps.Compensations.LockForClaim(ctx, command.TenantID, command.Claim)
	if err != nil {
		return ClaimCompensationResult{}, fmt.Errorf("claim compensation: lock: %w", err)
	}
	claim, found, err := handler.deps.Claims.LoadClaimForCompensation(ctx, command.TenantID, command.Claim)
	if err != nil {
		return ClaimCompensationResult{}, fmt.Errorf("claim compensation: claim: %w", err)
	}
	if !found {
		return ClaimCompensationResult{}, ErrClaimNotFound
	}
	standing, lossRefusal, err := handler.assemble(ctx, command.TenantID, claim, earlier, command.Loss)
	if err != nil {
		return ClaimCompensationResult{}, err
	}
	result := ClaimCompensationResult{Standing: standing}
	switch {
	case claim.ConclusionVersion != command.ConclusionVersion || len(earlier) != command.PriorDecisions:
		result.Outcome = ClaimCompensationStale
		return result, nil
	case standing.Hold != "":
		result.Outcome = ClaimCompensationHeld
		return result, nil
	case lossRefusal != LossAccepted:
		result.Outcome, result.Refusal = ClaimCompensationRefused, refusalOfLoss(lossRefusal)
		return result, nil
	}

	parcel, err := domain.NewParcelReference(claim.Target)
	if err != nil {
		return ClaimCompensationResult{}, fmt.Errorf("claim compensation: parcel: %w", err)
	}
	if err := handler.deps.Balances.LockOperationalBalanceScope(ctx, command.TenantID, standing.Scope); err != nil {
		return ClaimCompensationResult{}, fmt.Errorf("claim compensation: lock scope: %w", err)
	}
	// 截到微秒：库里的时刻只到微秒，带着纳秒交出去的与读回来的就不是同一个时刻。
	now := handler.deps.Clock.Now().UTC().Truncate(time.Microsecond)
	id, err := compensationIDOf(command.TenantID, command.Claim, len(earlier)+1)
	if err != nil {
		return ClaimCompensationResult{}, err
	}
	history := make([]domain.EarlierCompensation, 0, len(earlier))
	for _, previous := range earlier {
		history = append(history, previous.EarlierCompensation)
	}
	compensation, superseded, err := domain.DecideClaimCompensation(domain.ClaimCompensationDecision{
		ID: id, Claim: command.Claim, Reference: claim.Reference, Customer: claim.Customer, Parcel: parcel,
		ConclusionVersion: claim.ConclusionVersion, Liability: claim.Liability, Scope: standing.Scope,
		GoodsMinor: command.GoodsMinor, FreightMinor: command.FreightMinor, Method: command.Method,
		Computation: standing.Computation, Reason: command.Reason,
		DecidedBy: command.DecidedBy, DecidedAt: now,
	}, history)
	if err != nil {
		refusal, refused := refusalOfDecision(err)
		if !refused {
			return ClaimCompensationResult{}, err
		}
		result.Outcome, result.Refusal = ClaimCompensationRefused, refusal
		return result, nil
	}

	saved, err := handler.deps.Compensations.Save(ctx, command.TenantID, compensation, superseded, now)
	if err != nil {
		return ClaimCompensationResult{}, fmt.Errorf("claim compensation: save: %w", err)
	}
	if saved == ports.ClaimCompensationSequenceTaken {
		result.Outcome = ClaimCompensationStale
		return result, nil
	}
	if _, err := recomputeCustomerScope(ctx, command.TenantID, standing.Scope, handler.deps.Balances, handler.deps.Books,
		handler.deps.Clock, handler.deps.PositionRaised); err != nil {
		return ClaimCompensationResult{}, fmt.Errorf("claim compensation: recompute: %w", err)
	}
	if err := handler.deps.Downstream.HandOffClaimCompensation(ctx, command.TenantID, compensation, now); err != nil {
		return ClaimCompensationResult{}, fmt.Errorf("claim compensation: hand off: %w", err)
	}
	if result.Standing.Decisions, err = handler.deps.Compensations.ListForClaim(ctx, command.TenantID, command.Claim); err != nil {
		return ClaimCompensationResult{}, fmt.Errorf("claim compensation: read back: %w", err)
	}
	result.Outcome = ClaimCompensationDecided
	return result, nil
}

func refusalOfLoss(refusal LossRefusal) ClaimCompensationRefusal {
	switch refusal {
	case LossOverDeclared:
		return CompensationRefusedLossOverLimit
	case LossNotUsed:
		return CompensationRefusedLossNotUsed
	default:
		return CompensationRefusedLossCurrency
	}
}

func refusalOfDecision(err error) (ClaimCompensationRefusal, bool) {
	switch {
	case errors.Is(err, domain.ErrCompensationReasonMissing):
		return CompensationRefusedReason, true
	case errors.Is(err, domain.ErrCompensationWithoutLiability):
		return CompensationRefusedNoLiability, true
	case errors.Is(err, domain.ErrCompensationRecoversByPayout):
		return CompensationRefusedRecovery, true
	case errors.Is(err, domain.ErrCompensationPayoutOfNothing):
		return CompensationRefusedNothingToPay, true
	case errors.Is(err, domain.ErrCompensationUnchanged):
		return CompensationRefusedUnchanged, true
	case errors.Is(err, domain.ErrInvalidClaimCompensation):
		return CompensationRefusedInvalid, true
	default:
		return "", false
	}
}

// compensationIDOf 从租户、索赔项与第几次核定派生标识：同一次核定重试是同一个标识，财务对付款时有一个短而唯一的号可报。
func compensationIDOf(tenant domain.TenantID, claim domain.CompensatedClaim, sequence int) (domain.ClaimCompensationID, error) {
	sum := sha256.Sum256([]byte(strings.Join([]string{
		tenant.String(), claim.Batch(), claim.Item(), strconv.Itoa(sequence),
	}, "\x00")))
	return domain.NewClaimCompensationID("COMP-" + strings.ToUpper(hex.EncodeToString(sum[:8])))
}
