package application

import (
	"context"
	"errors"
	"strings"

	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/customscompliance/ports"
)

// DeclarationHandlingOutcome 是写下谁报关这一次的答复。
type DeclarationHandlingOutcome uint8

const (
	DeclarationHandlingOutcomeInvalid DeclarationHandlingOutcome = iota
	// DeclarationHandlingStated：写下了（第一条，或改写）。
	DeclarationHandlingStated
	// DeclarationHandlingUnchanged：与在册的那条说的是同一件事，不另落一条；报关费照样重判一遍——协议补登了收费约定之后，
	// 操作者就是再按一次来要新答案。
	DeclarationHandlingUnchanged
	DeclarationHandlingNotAccepted
	DeclarationHandlingUndecided
)

func (outcome DeclarationHandlingOutcome) String() string {
	switch outcome {
	case DeclarationHandlingStated:
		return "HANDLING_STATED"
	case DeclarationHandlingUnchanged:
		return "HANDLING_UNCHANGED"
	case DeclarationHandlingNotAccepted:
		return "HANDLING_NOT_ACCEPTED"
	case DeclarationHandlingUndecided:
		return "HANDLING_UNDECIDED"
	default:
		return ""
	}
}

// StateDeclarationHandlingCommand 是一次「这一批由谁报关」。Agreement 只在委托时给，是协议对象标识、不带版本。
type StateDeclarationHandlingCommand struct {
	TenantID  domain.TenantID
	UnitID    string
	Kind      string
	Agreement string
	Reason    string
	StatedBy  string
}

// StateDeclarationHandlingResult 的 Judgement 在写下与没变两格在场；Cause 与 Field 只随未受理。
type StateDeclarationHandlingResult struct {
	outcome   DeclarationHandlingOutcome
	judgement ports.CustomsChargeJudgement
	cause     string
	field     string
	undecided error
}

func (result StateDeclarationHandlingResult) Outcome() DeclarationHandlingOutcome {
	return result.outcome
}
func (result StateDeclarationHandlingResult) Cause() string         { return result.cause }
func (result StateDeclarationHandlingResult) Field() string         { return result.field }
func (result StateDeclarationHandlingResult) UndecidedCause() error { return result.undecided }

func (result StateDeclarationHandlingResult) Judgement() (ports.CustomsChargeJudgement, bool) {
	return result.judgement, result.outcome == DeclarationHandlingStated || result.outcome == DeclarationHandlingUnchanged
}

// CustomsChargeJudge 是判报关费那一口，真实装配接 JudgeCustomsChargeHandler。
type CustomsChargeJudge interface {
	Judge(ctx context.Context, tenant domain.TenantID, unit domain.DeclarationUnitID) (ports.CustomsChargeJudgement, bool, error)
}

// StateDeclarationHandlingHandler 写下一个申报单元由谁报关，并当场重判它的报关费。放行前、放行后写都行，可以改写，改写要给原因。
type StateDeclarationHandlingHandler struct {
	units     ports.DeclarationUnitStore
	handlings ports.DeclarationHandlingRegister
	charge    CustomsChargeJudge
	clock     ports.Clock
}

func NewStateDeclarationHandlingHandler(
	units ports.DeclarationUnitStore, handlings ports.DeclarationHandlingRegister, charge CustomsChargeJudge, clock ports.Clock,
) (*StateDeclarationHandlingHandler, error) {
	if units == nil || handlings == nil || charge == nil || clock == nil {
		return nil, errors.New("customs compliance: stating who handles a declaration needs all its ports")
	}
	return &StateDeclarationHandlingHandler{units: units, handlings: handlings, charge: charge, clock: clock}, nil
}

func (handler *StateDeclarationHandlingHandler) Handle(
	ctx context.Context, command StateDeclarationHandlingCommand,
) (StateDeclarationHandlingResult, error) {
	refuse := func(cause, field string) (StateDeclarationHandlingResult, error) {
		return StateDeclarationHandlingResult{outcome: DeclarationHandlingNotAccepted, cause: cause, field: field}, nil
	}
	undecided := func(err error) (StateDeclarationHandlingResult, error) {
		return StateDeclarationHandlingResult{outcome: DeclarationHandlingUndecided, undecided: err}, nil
	}
	unitID, err := domain.NewDeclarationUnitID(command.UnitID)
	if err != nil {
		return refuse("没说是哪一个报关批次。", "unitId")
	}
	kind, named := domain.DeclarationHandlingKindNamed(command.Kind)
	if !named {
		return refuse("没说是本公司自己报，还是委托报关行报。", "handling")
	}
	var agreement domain.BrokerAgreementReference
	switch given := strings.TrimSpace(command.Agreement); {
	case kind == domain.EntrustedDeclarationHandling:
		if agreement, err = domain.NewBrokerAgreementReference(given); err != nil {
			return refuse("委托报关行报，要选凭哪一份协议。", "agreement")
		}
	case given != "":
		return refuse("本公司自己报，不填协议。", "agreement")
	}

	if err := handler.handlings.LockDeclarationUnit(ctx, command.TenantID, unitID); err != nil {
		return undecided(err)
	}
	if _, found, err := handler.units.FindByID(ctx, command.TenantID, unitID); err != nil {
		return undecided(err)
	} else if !found {
		return refuse("没有这个报关批次。", "unitId")
	}
	current, stated, err := handler.handlings.CurrentDeclarationHandling(ctx, command.TenantID, unitID)
	if err != nil {
		return undecided(err)
	}
	outcome := DeclarationHandlingUnchanged
	if !stated || !current.SaysTheSameAs(kind, agreement) {
		outcome = DeclarationHandlingStated
		spec := domain.DeclarationHandlingSpec{
			TenantID: command.TenantID, Unit: unitID, Kind: kind, Agreement: agreement,
			Reason: command.Reason, StatedBy: command.StatedBy, StatedAt: handler.clock.Now(),
		}
		if stated && strings.TrimSpace(command.Reason) == "" {
			return refuse("这一批已经写过由谁报关，改写要说明原因。", "reason")
		}
		next, err := domain.StateDeclarationHandling(spec)
		if stated {
			next, err = current.Restate(spec)
		}
		if err != nil {
			return refuse("这条说明立不起来：检查原因里有没有不可见字符。", "reason")
		}
		if err := handler.handlings.AppendDeclarationHandling(ctx, next); err != nil {
			return undecided(err)
		}
	}
	judgement, found, err := handler.charge.Judge(ctx, command.TenantID, unitID)
	if errors.Is(err, ErrCustomsChargeUndecided) {
		return undecided(err)
	}
	if err != nil {
		return StateDeclarationHandlingResult{}, err
	}
	if !found {
		return StateDeclarationHandlingResult{}, errors.New("customs compliance: the declaration unit vanished while stating its handling")
	}
	return StateDeclarationHandlingResult{outcome: outcome, judgement: judgement}, nil
}
