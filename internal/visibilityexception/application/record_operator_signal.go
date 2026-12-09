package application

import (
	"context"
	"fmt"
	"strings"

	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
)

// 本文件是操作员手工登记一条异常信号（dox/decisions.md「产品形态」：依赖外部的环节先做手工录入）。派送失败、海关扣货、
// 客户投诉破损这类事，今天没有哪个来源会自动形成信号：承运商与海关的回执要等连接器，客户投诉本来就从电话与邮件来。
// 操作员照一份原件把它登进来，之后与自动形成的信号走同一个编排——同一件包裹、同一类、同一份原件落在同一期，分诊照租户登记的
// （类型、可信度）规则走，规则没登记就进人工复核。登记只形成信号，不形成限制、不认定责任、不替人建案。

// RecordOperatorSignalOutcome 是手工登记的结果。
type RecordOperatorSignalOutcome uint8

const (
	RecordOperatorSignalOutcomeInvalid RecordOperatorSignalOutcome = iota
	// OperatorSignalRecorded：开了一期（或重开一期）并按规则分诊，结论与可能建的案件随结果交回。
	OperatorSignalRecorded
	// OperatorSignalHitRecorded：同一件、同一类、同一份原件的那一期还开着，这次只记一次命中，不重新分诊、不重复建案。
	OperatorSignalHitRecorded
	// OperatorSignalParcelNotTracked：本上下文没有这件包裹的追踪记录，认不出它；多半是号填错了。什么也不记。
	OperatorSignalParcelNotTracked
	OperatorSignalNotAccepted
	OperatorSignalUndecided
	// OperatorSignalCaseNumberingCollided：分诊要建案，案件单据号撞号到了跳号上限，这一轮整轮不落、记进撞号册等重驱。
	OperatorSignalCaseNumberingCollided
)

func (outcome RecordOperatorSignalOutcome) String() string {
	switch outcome {
	case OperatorSignalRecorded:
		return "SIGNAL_RECORDED"
	case OperatorSignalHitRecorded:
		return "HIT_RECORDED"
	case OperatorSignalParcelNotTracked:
		return "PARCEL_NOT_TRACKED"
	case OperatorSignalNotAccepted:
		return "NOT_ACCEPTED"
	case OperatorSignalUndecided:
		return "UNDECIDED"
	case OperatorSignalCaseNumberingCollided:
		return "CASE_NUMBERING_RULE_COLLISION"
	default:
		return ""
	}
}

// RecordOperatorSignalCommand 是一次手工登记。类型与可信度由登记人按租户的分诊规则选；原件是所凭单据的编号，说明是登记人
// 写的经过；登记人取认证结果。没有判断时间一格：判断时间是服务端落这次登记的时刻。
type RecordOperatorSignalCommand struct {
	TenantID   domain.TenantID
	Parcel     domain.TrackedParcelReference
	Kind       domain.ExceptionSignalKindReference
	Confidence domain.ConfidenceReference
	Original   domain.SourceFactReference
	Account    string
	Operator   string
}

type RecordOperatorSignalDeps struct {
	Parcels ports.TrackedParcelLookup
	// Signals 是信号编排（SignalRaiser，与投影派生里那一支同一只缝）；装配处按命令上的租户绑好分诊规则再交给它。
	Signals SignalRaiser
	Clock   ports.Clock
}

type RecordOperatorSignalHandler struct {
	deps RecordOperatorSignalDeps
}

func NewRecordOperatorSignalHandler(deps RecordOperatorSignalDeps) (*RecordOperatorSignalHandler, error) {
	if deps.Parcels == nil || deps.Signals == nil || deps.Clock == nil {
		return nil, fmt.Errorf("visibility exception: recording an operator signal needs the parcel lookup, the signal raiser and a clock")
	}
	return &RecordOperatorSignalHandler{deps: deps}, nil
}

// RecordOperatorSignalResult 带着信号编排那一份结果：开期或重开时有分诊结论，走向为自动建案时有案件。
type RecordOperatorSignalResult struct {
	outcome RecordOperatorSignalOutcome
	raised  RaiseSignalResult
}

func (result RecordOperatorSignalResult) Outcome() RecordOperatorSignalOutcome { return result.outcome }

// Raised 只在登记进了信号编排（记下、命中、未决、撞号）时有意义；没进编排的几格交回零值。
func (result RecordOperatorSignalResult) Raised() RaiseSignalResult { return result.raised }

func (handler *RecordOperatorSignalHandler) Handle(ctx context.Context, command RecordOperatorSignalCommand) (RecordOperatorSignalResult, error) {
	account := strings.TrimSpace(command.Account)
	recorder, err := domain.NewSourceFactVersion(command.Operator)
	if command.TenantID.String() == "" || account == "" || err != nil {
		return RecordOperatorSignalResult{outcome: OperatorSignalNotAccepted}, nil
	}
	cause, err := domain.OperatorRecordCausalCondition(command.Original)
	if err != nil {
		return RecordOperatorSignalResult{outcome: OperatorSignalNotAccepted}, nil
	}
	rule, err := domain.NewSignalRuleVersionReference(domain.OperatorRecordSignalRule)
	if err != nil {
		return RecordOperatorSignalResult{}, err
	}
	tracked, err := handler.deps.Parcels.ParcelTracked(ctx, command.TenantID, command.Parcel)
	if err != nil {
		return RecordOperatorSignalResult{outcome: OperatorSignalUndecided}, nil
	}
	if !tracked {
		return RecordOperatorSignalResult{outcome: OperatorSignalParcelNotTracked}, nil
	}
	raised, err := handler.deps.Signals.Handle(ctx, RaiseSignalCommand{
		TenantID:   command.TenantID,
		Kind:       command.Kind,
		Parcel:     command.Parcel,
		Cause:      cause,
		Rule:       rule,
		Confidence: command.Confidence,
		Basis:      []domain.SignalFactBasis{domain.OperatorRecordBasis(command.Original, recorder, account)},
		HitAt:      handler.deps.Clock.Now(),
	})
	if err != nil {
		return RecordOperatorSignalResult{}, fmt.Errorf("record operator signal: %w", err)
	}
	switch raised.Outcome() {
	case SignalEpisodeOpened, SignalEpisodeReopened:
		return RecordOperatorSignalResult{outcome: OperatorSignalRecorded, raised: raised}, nil
	case SignalHitRecorded:
		return RecordOperatorSignalResult{outcome: OperatorSignalHitRecorded, raised: raised}, nil
	case RaiseSignalUndecided:
		return RecordOperatorSignalResult{outcome: OperatorSignalUndecided, raised: raised}, nil
	case RaiseSignalNotAccepted:
		return RecordOperatorSignalResult{outcome: OperatorSignalNotAccepted, raised: raised}, nil
	case CaseNumberingCollided:
		return RecordOperatorSignalResult{outcome: OperatorSignalCaseNumberingCollided, raised: raised}, nil
	default:
		return RecordOperatorSignalResult{}, fmt.Errorf("record operator signal: %w: %s", ErrUnexpectedTriageOutcome, raised.Outcome())
	}
}
