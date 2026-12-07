package application

import (
	"context"
	"errors"
	"fmt"

	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
)

// ErrUnexpectedPriceCardApprovalDutyRuleOutcome 说明规则册交回了结果代数以外的写入结果。
var ErrUnexpectedPriceCardApprovalDutyRuleOutcome = errors.New("parcel pricing: unexpected price card approval duty rule registration outcome")

// RegisterPriceCardApprovalDutyRuleOutcome 是价卡发布审批职责规则登记的应用处理结果，分格同参考复核职责规则那一条：入册与
// 重放都已落定；冲突是租户已登了另一条，原行不被顶替；授予持不到是要求了一格没人持得到的授予，没有登；不受理是请求本身
// 立不住；未决是依赖故障。
type RegisterPriceCardApprovalDutyRuleOutcome uint8

const (
	RegisterPriceCardApprovalDutyRuleOutcomeInvalid RegisterPriceCardApprovalDutyRuleOutcome = iota
	PriceCardApprovalDutyRuleRecorded
	PriceCardApprovalDutyRuleAlreadyOnRegister
	PriceCardApprovalDutyRuleConflict
	PriceCardApprovalDutyRuleNotAccepted
	PriceCardApprovalDutyRuleUndecided
	PriceCardApprovalDutyRuleGrantNotHoldable
)

func (outcome RegisterPriceCardApprovalDutyRuleOutcome) String() string {
	switch outcome {
	case PriceCardApprovalDutyRuleRecorded:
		return "RECORDED"
	case PriceCardApprovalDutyRuleAlreadyOnRegister:
		return "ALREADY_REGISTERED"
	case PriceCardApprovalDutyRuleConflict:
		return "CONTENT_CONFLICT"
	case PriceCardApprovalDutyRuleNotAccepted:
		return "NOT_ACCEPTED"
	case PriceCardApprovalDutyRuleUndecided:
		return "UNDECIDED"
	case PriceCardApprovalDutyRuleGrantNotHoldable:
		return "GRANT_NOT_HOLDABLE"
	default:
		return ""
	}
}

// RegisterPriceCardApprovalDutyRuleCommand 携带一条规则，租户与两格都在领域对象内。
type RegisterPriceCardApprovalDutyRuleCommand struct {
	Rule domain.PriceCardApprovalDutyRule
}

// RegisterPriceCardApprovalDutyRuleHandler 编排价卡发布审批职责规则的登记（ADR-0101 决定六）：一租户一条，同内容是重放，
// 异内容是冲突而不覆盖。登记面不替登记方补任何一格——要不要不同的人必须明说，授予不给就是不要求。
type RegisterPriceCardApprovalDutyRuleHandler struct {
	rules  ports.PriceCardApprovalDutyRuleRegistry
	grants ports.HoldableOperatorGrants
}

func NewRegisterPriceCardApprovalDutyRuleHandler(
	rules ports.PriceCardApprovalDutyRuleRegistry,
	grants ports.HoldableOperatorGrants,
) (*RegisterPriceCardApprovalDutyRuleHandler, error) {
	if rules == nil || grants == nil {
		return nil, errors.New("parcel pricing: price card approval duty rule registration needs a rule registry and the holdable grants")
	}
	return &RegisterPriceCardApprovalDutyRuleHandler{rules: rules, grants: grants}, nil
}

// Handle 要在事务里调：规则册的写口无事务即拒。依赖故障不吞，登记是治理动作，操作者要拿到原因才能续办。
func (handler *RegisterPriceCardApprovalDutyRuleHandler) Handle(
	ctx context.Context,
	command RegisterPriceCardApprovalDutyRuleCommand,
) (RegisterPriceCardApprovalDutyRuleOutcome, error) {
	if command.Rule.Tenant().String() == "" {
		return PriceCardApprovalDutyRuleNotAccepted, nil
	}
	if grant, required := command.Rule.RequiredGrant(); required && !holdableGrant(handler.grants, grant) {
		return PriceCardApprovalDutyRuleGrantNotHoldable, nil
	}
	saved, err := handler.rules.SavePriceCardApprovalDutyRule(ctx, command.Rule)
	if err != nil {
		return PriceCardApprovalDutyRuleUndecided, fmt.Errorf("register price card approval duty rule: %w", err)
	}
	switch saved {
	case ports.PriceCardApprovalDutyRuleSaved:
		return PriceCardApprovalDutyRuleRecorded, nil
	case ports.PriceCardApprovalDutyRuleAlreadyRegistered:
		return PriceCardApprovalDutyRuleAlreadyOnRegister, nil
	case ports.PriceCardApprovalDutyRuleContentConflict:
		return PriceCardApprovalDutyRuleConflict, nil
	default:
		return RegisterPriceCardApprovalDutyRuleOutcomeInvalid, fmt.Errorf("%w: %d", ErrUnexpectedPriceCardApprovalDutyRuleOutcome, saved)
	}
}

func holdableGrant(grants ports.HoldableOperatorGrants, grant domain.OperatorGrant) bool {
	for _, candidate := range grants.HoldableOperatorGrants() {
		if candidate == grant {
			return true
		}
	}
	return false
}
