package application

import (
	"context"
	"fmt"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
)

// 审批职责规则在管理台上的登记与读回。规则本身与批准门的判法不在这里（domain.ApprovalDutyRule、ApprovePublicationDraftHandler）；
// 这里只管把一次登记交给规则册，并在交之前拦住一条登了就再也批不了的规则。
//
// 判据与受控命令 register-approval-duty-rule 是同一条：一租户一条，同内容是重放，异内容是冲突而不覆盖——改规则今天没有入口。
// 所以登记面不替登记方补任何一格：要不要不同的人必须明说，等级不给就是不要求。

// ApprovalDutyRuleRegistrationOutcome 是一次登记的业务答案。
type ApprovalDutyRuleRegistrationOutcome uint8

const (
	ApprovalDutyRuleRegistrationOutcomeInvalid ApprovalDutyRuleRegistrationOutcome = iota
	// ApprovalDutyRuleRegistrationRecorded：册上原先没有，这一条登上了。
	ApprovalDutyRuleRegistrationRecorded
	// ApprovalDutyRuleRegistrationAlreadyOnRegister：册上已有同样的一条，什么也没改。
	ApprovalDutyRuleRegistrationAlreadyOnRegister
	// ApprovalDutyRuleRegistrationConflict：册上已有另一条，没有覆盖。
	ApprovalDutyRuleRegistrationConflict
	// ApprovalDutyRuleRegistrationLevelNotHoldable：要求的等级没有任何操作者持得到，登了就谁也批不了，所以不登。
	ApprovalDutyRuleRegistrationLevelNotHoldable
)

func (outcome ApprovalDutyRuleRegistrationOutcome) String() string {
	switch outcome {
	case ApprovalDutyRuleRegistrationRecorded:
		return "REGISTERED"
	case ApprovalDutyRuleRegistrationAlreadyOnRegister:
		return "ALREADY_REGISTERED"
	case ApprovalDutyRuleRegistrationConflict:
		return "CONTENT_CONFLICT"
	case ApprovalDutyRuleRegistrationLevelNotHoldable:
		return "APPROVER_LEVEL_NOT_HOLDABLE"
	default:
		return ""
	}
}

// RegisterApprovalDutyRuleCommand 的租户与登记人只能来自认证结果。RequiredApproverLevel 取零值即不要求等级。
type RegisterApprovalDutyRuleCommand struct {
	Tenant                   domain.TenantID
	RequiresDistinctSubjects bool
	RequiredApproverLevel    domain.AuthorityLevel
	Registrant               domain.OperatorSubjectReference
}

// ApprovalDutyRuleRegistrationResult 带着登记之后册上的那一条：登上了是这一条，重放与冲突是原先那一条——冲突时登记方
// 要看得到册上现在是什么，才知道自己撞上的是哪一条。等级持不到时册上没有动，OnRegister 报的是此前有没有。
type ApprovalDutyRuleRegistrationResult struct {
	Outcome    ApprovalDutyRuleRegistrationOutcome
	Record     ports.ApprovalDutyRuleRecord
	OnRegister bool
}

type RegisterApprovalDutyRuleHandler struct {
	book   ports.ApprovalDutyRuleBook
	levels ports.HoldableApproverLevels
}

func NewRegisterApprovalDutyRuleHandler(
	book ports.ApprovalDutyRuleBook,
	levels ports.HoldableApproverLevels,
) (*RegisterApprovalDutyRuleHandler, error) {
	if book == nil || levels == nil {
		return nil, fmt.Errorf("register approval duty rule: the rule book and the holdable levels are required")
	}
	return &RegisterApprovalDutyRuleHandler{book: book, levels: levels}, nil
}

// Handle 要在事务里调：规则册的写口无事务即拒。
func (handler *RegisterApprovalDutyRuleHandler) Handle(
	ctx context.Context,
	command RegisterApprovalDutyRuleCommand,
) (ApprovalDutyRuleRegistrationResult, error) {
	none := ApprovalDutyRuleRegistrationResult{}
	if command.Registrant.String() == "" {
		return none, fmt.Errorf("register approval duty rule: the registrant is required")
	}
	rule, err := domain.NewApprovalDutyRule(command.Tenant, command.RequiresDistinctSubjects, command.RequiredApproverLevel)
	if err != nil {
		return none, fmt.Errorf("register approval duty rule: %w", err)
	}
	if level, required := rule.RequiredApproverLevel(); required && !handler.holdable(level) {
		record, found, err := handler.book.ReadApprovalDutyRuleRecord(ctx, command.Tenant)
		if err != nil {
			return none, fmt.Errorf("register approval duty rule: %w", err)
		}
		return ApprovalDutyRuleRegistrationResult{
			Outcome: ApprovalDutyRuleRegistrationLevelNotHoldable, Record: record, OnRegister: found,
		}, nil
	}

	saved, err := handler.book.RegisterApprovalDutyRule(ctx, rule, command.Registrant)
	if err != nil {
		return none, fmt.Errorf("register approval duty rule: %w", err)
	}
	var outcome ApprovalDutyRuleRegistrationOutcome
	switch saved {
	case ports.ApprovalDutyRuleSaved:
		outcome = ApprovalDutyRuleRegistrationRecorded
	case ports.ApprovalDutyRuleAlreadyRegistered:
		outcome = ApprovalDutyRuleRegistrationAlreadyOnRegister
	case ports.ApprovalDutyRuleContentConflict:
		outcome = ApprovalDutyRuleRegistrationConflict
	default:
		return none, fmt.Errorf("register approval duty rule: unexpected register outcome %q", saved)
	}
	record, found, err := handler.book.ReadApprovalDutyRuleRecord(ctx, command.Tenant)
	if err != nil {
		return none, fmt.Errorf("register approval duty rule: %w", err)
	}
	if !found && outcome == ApprovalDutyRuleRegistrationConflict {
		// 第一版可能尚未生效或已经撤回，旧登记口仍须如实答版本冲突。
		return ApprovalDutyRuleRegistrationResult{Outcome: outcome}, nil
	}
	if !found {
		return none, fmt.Errorf("register approval duty rule: the register answered %q but holds no rule", saved)
	}
	return ApprovalDutyRuleRegistrationResult{Outcome: outcome, Record: record, OnRegister: true}, nil
}

func (handler *RegisterApprovalDutyRuleHandler) holdable(level domain.AuthorityLevel) bool {
	for _, candidate := range handler.levels.HoldableApproverLevels() {
		if candidate == level {
			return true
		}
	}
	return false
}

// ApprovalDutyRuleReadback 是读回的答案：册上有没有、是哪一条，以及登记面可以要求哪些等级。
type ApprovalDutyRuleReadback struct {
	Record         ports.ApprovalDutyRuleRecord
	OnRegister     bool
	HoldableLevels []domain.AuthorityLevel
}

type QueryApprovalDutyRuleHandler struct {
	book   ports.ApprovalDutyRuleBook
	levels ports.HoldableApproverLevels
}

func NewQueryApprovalDutyRuleHandler(
	book ports.ApprovalDutyRuleBook,
	levels ports.HoldableApproverLevels,
) (*QueryApprovalDutyRuleHandler, error) {
	if book == nil || levels == nil {
		return nil, fmt.Errorf("query approval duty rule: the rule book and the holdable levels are required")
	}
	return &QueryApprovalDutyRuleHandler{book: book, levels: levels}, nil
}

// Handle 读本租户的规则。册上没有不是错误：OnRegister 为假，就是未登记。
func (handler *QueryApprovalDutyRuleHandler) Handle(
	ctx context.Context,
	tenant domain.TenantID,
) (ApprovalDutyRuleReadback, error) {
	record, found, err := handler.book.ReadApprovalDutyRuleRecord(ctx, tenant)
	if err != nil {
		return ApprovalDutyRuleReadback{}, fmt.Errorf("query approval duty rule: %w", err)
	}
	return ApprovalDutyRuleReadback{
		Record:         record,
		OnRegister:     found,
		HoldableLevels: append([]domain.AuthorityLevel(nil), handler.levels.HoldableApproverLevels()...),
	}, nil
}
