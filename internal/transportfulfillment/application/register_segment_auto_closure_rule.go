package application

import (
	"context"
	"fmt"

	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// SegmentAutoClosureRuleOutcome 是登记自动关段规则的结果代数。`已被改过`单独成格：提交的人是照着页面上那一版改的，另一个人先改了，
// 该重新看一眼再定，而不是把对方那一版盖掉。
type SegmentAutoClosureRuleOutcome uint8

const (
	SegmentAutoClosureRuleOutcomeInvalid SegmentAutoClosureRuleOutcome = iota
	SegmentAutoClosureRuleRegistered
	SegmentAutoClosureRuleUnchanged
	SegmentAutoClosureRuleChangedMeanwhile
	SegmentAutoClosureRuleNotAccepted
	SegmentAutoClosureRuleUndecided
)

func (outcome SegmentAutoClosureRuleOutcome) String() string {
	switch outcome {
	case SegmentAutoClosureRuleRegistered:
		return "AUTO_CLOSURE_RULE_REGISTERED"
	case SegmentAutoClosureRuleUnchanged:
		return "AUTO_CLOSURE_RULE_UNCHANGED"
	case SegmentAutoClosureRuleChangedMeanwhile:
		return "AUTO_CLOSURE_RULE_CHANGED_MEANWHILE"
	case SegmentAutoClosureRuleNotAccepted:
		return "INPUT_NOT_ACCEPTED"
	case SegmentAutoClosureRuleUndecided:
		return "AUTO_CLOSURE_RULE_UNDECIDED"
	default:
		return ""
	}
}

// RegisterSegmentAutoClosureRuleCommand 开、改或停用自动关段。AfterVersion 是提交的人看着的那一版，0 即那时还没有任何一版。
// Operator 是作出决定的操作者（「发行方#sub」），由 Intake 取自信封。
type RegisterSegmentAutoClosureRuleCommand struct {
	TenantID     domain.TenantID
	Enabled      bool
	QuietHours   int
	AfterVersion int
	Operator     string
}

type RegisterSegmentAutoClosureRuleResult struct {
	outcome SegmentAutoClosureRuleOutcome
	rule    domain.SegmentAutoClosureRule
	hasRule bool
	cause   string
	field   string
}

func (result RegisterSegmentAutoClosureRuleResult) Outcome() SegmentAutoClosureRuleOutcome {
	return result.outcome
}

// Rule 是此刻在册的最近一版：`已登记`给新落的那一版，`没变`与`已被改过`给在册那一版。
func (result RegisterSegmentAutoClosureRuleResult) Rule() (domain.SegmentAutoClosureRule, bool) {
	return result.rule, result.hasRule
}

// NotAcceptedCause 与 NotAcceptedField 只随`未受理`在场。
func (result RegisterSegmentAutoClosureRuleResult) NotAcceptedCause() string { return result.cause }
func (result RegisterSegmentAutoClosureRuleResult) NotAcceptedField() string { return result.field }

type RegisterSegmentAutoClosureRuleDeps struct {
	Rules ports.SegmentAutoClosureRuleRegistry
	Clock ports.Clock
}

// RegisterSegmentAutoClosureRuleHandler 登记自动关段规则。登一版不回头改任何一段：已经关了的不重开，该关的由派发进程下一拍按新的
// 这一版去关。
type RegisterSegmentAutoClosureRuleHandler struct {
	deps RegisterSegmentAutoClosureRuleDeps
}

func NewRegisterSegmentAutoClosureRuleHandler(deps RegisterSegmentAutoClosureRuleDeps) *RegisterSegmentAutoClosureRuleHandler {
	return &RegisterSegmentAutoClosureRuleHandler{deps: deps}
}

// Register 受理 → 读最近一版：内容没变照答不落新版；提交的人看着的不是它，答已被改过 → 接着它落下一版。
func (handler *RegisterSegmentAutoClosureRuleHandler) Register(
	ctx context.Context,
	command RegisterSegmentAutoClosureRuleCommand,
) (RegisterSegmentAutoClosureRuleResult, error) {
	refused := func(cause, field string) (RegisterSegmentAutoClosureRuleResult, error) {
		return RegisterSegmentAutoClosureRuleResult{outcome: SegmentAutoClosureRuleNotAccepted, cause: cause, field: field}, nil
	}
	operator, err := domain.NewRegistrantReference(command.Operator)
	if err != nil {
		return refused("没有登记人", "")
	}
	if command.Enabled && (command.QuietHours < 1 || command.QuietHours > domain.SegmentAutoClosureQuietHoursMax) {
		return refused(fmt.Sprintf("时长要填 1 到 %d 之间的整小时数", domain.SegmentAutoClosureQuietHoursMax), "quietHours")
	}
	if !command.Enabled && command.QuietHours != 0 {
		return refused("停用时不填时长", "quietHours")
	}
	if command.AfterVersion < 0 {
		return refused("接在第几版之后不能是负数", "afterVersion")
	}

	undecided := RegisterSegmentAutoClosureRuleResult{outcome: SegmentAutoClosureRuleUndecided}
	current, found, err := handler.deps.Rules.CurrentRule(ctx, command.TenantID)
	if err != nil {
		return undecided, nil
	}
	if !found && !command.Enabled {
		return refused("还没开过自动关段，不用停用", "enabled")
	}
	if found && current.QuietHours() == command.QuietHours {
		return RegisterSegmentAutoClosureRuleResult{outcome: SegmentAutoClosureRuleUnchanged, rule: current, hasRule: true}, nil
	}
	if command.AfterVersion != current.Version() {
		return RegisterSegmentAutoClosureRuleResult{outcome: SegmentAutoClosureRuleChangedMeanwhile, rule: current, hasRule: found}, nil
	}
	rule, err := domain.NewSegmentAutoClosureRule(command.TenantID, current.Version()+1, command.QuietHours, operator, handler.deps.Clock.Now())
	if err != nil {
		return refused("这一版规则的内容不成立", "")
	}
	saved, err := handler.deps.Rules.Append(ctx, rule)
	if err != nil {
		return undecided, nil
	}
	if saved {
		return RegisterSegmentAutoClosureRuleResult{outcome: SegmentAutoClosureRuleRegistered, rule: rule, hasRule: true}, nil
	}
	// 读到落之间另一个人先落了这一版：读回对方那一版交回。
	winner, found, err := handler.deps.Rules.CurrentRule(ctx, command.TenantID)
	if err != nil || !found {
		return undecided, nil
	}
	return RegisterSegmentAutoClosureRuleResult{outcome: SegmentAutoClosureRuleChangedMeanwhile, rule: winner, hasRule: true}, nil
}
