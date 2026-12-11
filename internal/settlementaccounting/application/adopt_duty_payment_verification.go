package application

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// ErrUnexpectedAdoptionSave 说明采用登记册交回了封闭集合以外的写入结果。
var ErrUnexpectedAdoptionSave = errors.New("settlement accounting: unexpected duty payment verification adoption save outcome")

// SettlementInputOutcome 是结算输入采用（UC-SA-001 步 2「采用明确版本的税费、付款核对、资金事实和合同责任」）
// 的应用处理结果。它与 AdvanceOutcome 是两套代数，有意不并：采用一版输入是「结算输入已接收」，判断是
// 「实际代垫成立 / 不成立 / 待判断 / 冲突」——CONTEXT 生命周期把两者写成先后两格，且明写「接收不表示
// 代垫或回收已经成立」；并进同一枚举，读的人会把「输入已接收」当成判断的一种。
type SettlementInputOutcome uint8

const (
	SettlementInputOutcomeInvalid SettlementInputOutcome = iota
	DutyPaymentVerificationAdopted
	DutyPaymentVerificationExistingResult
	SettlementInputNotAccepted
	SettlementInputUndecidedOutcome
)

func (outcome SettlementInputOutcome) String() string {
	switch outcome {
	case DutyPaymentVerificationAdopted:
		return "DUTY_PAYMENT_VERIFICATION_ADOPTED"
	case DutyPaymentVerificationExistingResult:
		return "EXISTING_DUTY_PAYMENT_VERIFICATION"
	case SettlementInputNotAccepted:
		return "SOURCE_NOT_ACCEPTED"
	case SettlementInputUndecidedOutcome:
		return "SETTLEMENT_INPUT_UNDECIDED"
	default:
		return ""
	}
}

// SettlementInputUndecidedReason 指名采用停在哪一步等谁。只有一格：登记册不可用。
type SettlementInputUndecidedReason uint8

const (
	SettlementInputUndecidedReasonNone SettlementInputUndecidedReason = iota
	InputStoreUnavailable
)

func (reason SettlementInputUndecidedReason) String() string {
	switch reason {
	case InputStoreUnavailable:
		return "INPUT_STORE_UNAVAILABLE"
	default:
		return ""
	}
}

// AdoptDutyPaymentVerificationCommand 携带一版 customs-compliance 税费付款核对的引用：核对身份三维加
// 版本指纹。刻意没有三态、金额或裁决字段——调用方（inbox 消费者）只译引用不判业务，而本上下文按引用
// 回读核对、不复制结论。
type AdoptDutyPaymentVerificationCommand struct {
	TenantID domain.TenantID
	Scope    string
	Duty     string
	Funds    string
	Version  string
}

type SettlementInputResult struct {
	outcome      SettlementInputOutcome
	reason       SettlementInputUndecidedReason
	adoption     ports.DutyPaymentVerificationAdoptionRecord
	hasRecord    bool
	continuation string
	// cause 与 field 只随`未受理`：哪一格不成立、为什么，给提交的人改单用。管理台原样示出，不据此分支。
	cause string
	field string
}

func (result SettlementInputResult) Outcome() SettlementInputOutcome {
	return result.outcome
}

// NotAcceptedCause 只在`未受理`时非空：一句话说哪一格不成立。
func (result SettlementInputResult) NotAcceptedCause() string {
	return result.cause
}

// NotAcceptedField 只在`未受理`且错在单独一格时非空：命令里那一格的名字。
func (result SettlementInputResult) NotAcceptedField() string {
	return result.field
}

func settlementInputNotAccepted(cause, field string) SettlementInputResult {
	return SettlementInputResult{outcome: SettlementInputNotAccepted, cause: cause, field: field}
}

// settlementInputFieldRefusal 是引用四维里某一格没填：那一格与一句原因，由采用入口原样交回。
type settlementInputFieldRefusal struct {
	cause string
	field string
}

func (refusal settlementInputFieldRefusal) Error() string {
	return refusal.field + ": " + refusal.cause
}

// UndecidedReason 只在`未决`时非零。
func (result SettlementInputResult) UndecidedReason() SettlementInputUndecidedReason {
	return result.reason
}

func (result SettlementInputResult) Adoption() (ports.DutyPaymentVerificationAdoptionRecord, bool) {
	return result.adoption, result.hasRecord
}

func (result SettlementInputResult) ContinuationReference() string {
	return result.continuation
}

// AdoptDutyPaymentVerification 把一版付款核对采用进结算输入版本：引用四维构造 → 幂等按（租户 + 完整引用）
// 分重放 → 落一行「引用 + 采用时刻」。
//
// 它**不形成实际代垫判断**，也不读其余输入到没到。UC-SA-001 步 2 的结果是「形成结算输入版本；缺失保持
// 待判断」——本步只采用付款核对这一维，付款方、外部资金事实、合同责任几格不在本步采用，
// 判断因此保持待判断；那是本步的如实答案，不是错误，所以这里没有任何一条路会去调 Assess，
// 也没有任何一条路会因为「别的输入不在」而报错或停在未决。采用了核对也不等于代垫成立（CONTEXT「不由任一单项输入直接推导」），
// FormRecovery 更不在本路上。
func (handler *AssessAdvanceRecoveryHandler) AdoptDutyPaymentVerification(
	ctx context.Context,
	command AdoptDutyPaymentVerificationCommand,
) (SettlementInputResult, error) {
	// 租户零值与引用四维缺席同一格：它是导出方法，不能指望调用方都像 inbox 适配器那样先过 NewTenantID。
	// 不在这里拦，空租户会走到登记册撞 refs_not_blank 而被译成`未决`重投——重投不会长出租户来（与
	// RequestBuyEvaluationHandler.Handle 对租户空白先答`未受理`同形）。
	if strings.TrimSpace(command.TenantID.String()) == "" {
		return settlementInputNotAccepted("请求没带租户", ""), nil
	}
	verification, err := verificationReferenceFrom(command)
	if err != nil {
		var refusal settlementInputFieldRefusal
		if errors.As(err, &refusal) {
			return settlementInputNotAccepted(refusal.cause, refusal.field), nil
		}
		return settlementInputNotAccepted("付款核对引用不成立：申报范围、税费义务、资金事实与核对版本四格都要填", ""), nil
	}
	adoption, err := domain.AdoptDutyPaymentVerification(verification, handler.deps.Clock.Now())
	if err != nil {
		return settlementInputNotAccepted("采用不成立：引用四格要齐，采用时刻要有", ""), nil
	}

	key := ports.DutyPaymentVerificationAdoptionKey{TenantID: command.TenantID, Verification: verification}
	existing, found, err := handler.deps.SettlementInputs.FindByKey(ctx, key)
	if err != nil {
		return settlementInputUndecided(InputStoreUnavailable, command), nil
	}
	if found {
		return SettlementInputResult{outcome: DutyPaymentVerificationExistingResult, adoption: existing, hasRecord: true}, nil
	}

	record := ports.DutyPaymentVerificationAdoptionRecord{Key: key, Adoption: adoption}
	saved, err := handler.deps.SettlementInputs.Save(ctx, record)
	if err != nil {
		return settlementInputUndecided(InputStoreUnavailable, command), nil
	}
	switch saved {
	case ports.DutyPaymentVerificationAdoptionSaved:
		return SettlementInputResult{outcome: DutyPaymentVerificationAdopted, adoption: record, hasRecord: true}, nil
	case ports.DutyPaymentVerificationAlreadyAdopted:
		winner, found, err := handler.deps.SettlementInputs.FindByKey(ctx, key)
		if err != nil || !found {
			return settlementInputUndecided(InputStoreUnavailable, command), nil
		}
		return SettlementInputResult{outcome: DutyPaymentVerificationExistingResult, adoption: winner, hasRecord: true}, nil
	default:
		return SettlementInputResult{}, fmt.Errorf("%w: %d", ErrUnexpectedAdoptionSave, saved)
	}
}

func verificationReferenceFrom(command AdoptDutyPaymentVerificationCommand) (domain.DutyPaymentVerificationReference, error) {
	scope, err := domain.NewDeclarationScopeReference(command.Scope)
	if err != nil {
		return domain.DutyPaymentVerificationReference{}, settlementInputFieldRefusal{cause: "没填申报范围", field: "scope"}
	}
	duty, err := domain.NewTaxObligationReference(command.Duty)
	if err != nil {
		return domain.DutyPaymentVerificationReference{}, settlementInputFieldRefusal{cause: "没填税费义务", field: "duty"}
	}
	funds, err := domain.NewFundsFactReference(command.Funds)
	if err != nil {
		return domain.DutyPaymentVerificationReference{}, settlementInputFieldRefusal{cause: "没填资金事实", field: "funds"}
	}
	version, err := domain.NewDutyVerificationVersion(command.Version)
	if err != nil {
		return domain.DutyPaymentVerificationReference{}, settlementInputFieldRefusal{cause: "没填核对版本", field: "version"}
	}
	return domain.NewDutyPaymentVerificationReference(scope, duty, funds, version)
}

func settlementInputUndecided(reason SettlementInputUndecidedReason, command AdoptDutyPaymentVerificationCommand) SettlementInputResult {
	return SettlementInputResult{
		outcome: SettlementInputUndecidedOutcome,
		reason:  reason,
		continuation: advanceContinuation(reason.String(),
			command.TenantID.String(), command.Scope, command.Duty, command.Funds, command.Version),
	}
}
