package tfhttp

import (
	"context"
	"net/http"
	"strings"

	"go.idp.xyz/idp-parcel/internal/transportfulfillment/application"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// 声明本段由本公司自营与解除它的两口。运营人员声明一个在册的实际履约段由租户自己的人与车完成、或撤回这一声明，是管理台上作出的
// 生产决定，挂操作者渠道「运营决定」能力面，声明与解除各成一种、分开授予——能声明的不因此能撤回。载荷只有内容没有身份：租户与
// 操作者都从信封来。

const (
	OperatorDecisionSegmentSelfPerformanceDeclaration OperatorDecision = "FULFILLMENT_SEGMENT_SELF_PERFORMANCE_DECLARATION"
	OperatorDecisionSegmentSelfPerformanceWithdrawal  OperatorDecision = "FULFILLMENT_SEGMENT_SELF_PERFORMANCE_WITHDRAWAL"
)

// SegmentSelfPerformanceDeclarationIntake 把已认证的运营决定请求翻译成声明命令。
type SegmentSelfPerformanceDeclarationIntake interface {
	IntakeSegmentSelfPerformanceDeclaration(ctx context.Context, request *http.Request) (application.DeclareSegmentSelfPerformanceCommand, error)
}

// SegmentSelfPerformanceDeclarer 是声明口转交的应用编排。
type SegmentSelfPerformanceDeclarer interface {
	Declare(ctx context.Context, command application.DeclareSegmentSelfPerformanceCommand) (application.SelfPerformanceDeclarationResult, error)
}

// SegmentSelfPerformanceWithdrawalIntake 把已认证的运营决定请求翻译成解除命令。
type SegmentSelfPerformanceWithdrawalIntake interface {
	IntakeSegmentSelfPerformanceWithdrawal(ctx context.Context, request *http.Request) (application.WithdrawSegmentSelfPerformanceCommand, error)
}

// SegmentSelfPerformanceWithdrawer 是解除口转交的应用编排。
type SegmentSelfPerformanceWithdrawer interface {
	Withdraw(ctx context.Context, command application.WithdrawSegmentSelfPerformanceCommand) (application.SelfPerformanceWithdrawalResult, error)
}

var (
	_ SegmentSelfPerformanceDeclarationIntake = (*OperatorDecisionIntake)(nil)
	_ SegmentSelfPerformanceWithdrawalIntake  = (*OperatorDecisionIntake)(nil)
)

// IntakeSegmentSelfPerformanceDeclaration 译声明本段由本公司自营（`/transport-fulfillment-segment-self-performance-declarations`）。
func (intake *OperatorDecisionIntake) IntakeSegmentSelfPerformanceDeclaration(ctx context.Context, request *http.Request) (application.DeclareSegmentSelfPerformanceCommand, error) {
	operator, err := intake.identityFor(ctx, request, OperatorDecisionSegmentSelfPerformanceDeclaration)
	if err != nil {
		return application.DeclareSegmentSelfPerformanceCommand{}, err
	}
	var payload SegmentSelfPerformanceDeclarationPayload
	if err := decodeClosedPayload(request.Body, &payload); err != nil {
		return application.DeclareSegmentSelfPerformanceCommand{}, err
	}
	return payload.Command(operator)
}

// IntakeSegmentSelfPerformanceWithdrawal 译解除自营声明（`/transport-fulfillment-segment-self-performance-withdrawals`）。
func (intake *OperatorDecisionIntake) IntakeSegmentSelfPerformanceWithdrawal(ctx context.Context, request *http.Request) (application.WithdrawSegmentSelfPerformanceCommand, error) {
	operator, err := intake.identityFor(ctx, request, OperatorDecisionSegmentSelfPerformanceWithdrawal)
	if err != nil {
		return application.WithdrawSegmentSelfPerformanceCommand{}, err
	}
	var payload SegmentSelfPerformanceWithdrawalPayload
	if err := decodeClosedPayload(request.Body, &payload); err != nil {
		return application.WithdrawSegmentSelfPerformanceCommand{}, err
	}
	return payload.Command(operator)
}

// SegmentSelfPerformanceDeclarationPayload 是声明口的线格式：哪一段、凭什么说它由本公司自营。afterGeneration 只在这一段的上一代
// 声明已被解除时必填。
type SegmentSelfPerformanceDeclarationPayload struct {
	Segment         string `json:"segment"`
	Basis           string `json:"basis"`
	AfterGeneration int    `json:"afterGeneration,omitempty"`
}

// Command 把载荷连同信封给的租户与操作者翻成声明命令。各格成不成形由编排答未受理（200）。
func (payload SegmentSelfPerformanceDeclarationPayload) Command(operator OperatorIdentity) (application.DeclareSegmentSelfPerformanceCommand, error) {
	if operator.Tenant.String() == "" || strings.TrimSpace(operator.Operator) == "" {
		return application.DeclareSegmentSelfPerformanceCommand{}, ErrOperatorIdentityMissing
	}
	return application.DeclareSegmentSelfPerformanceCommand{
		TenantID: operator.Tenant, Operator: operator.Operator,
		Segment: payload.Segment, Basis: payload.Basis, AfterGeneration: payload.AfterGeneration,
	}, nil
}

// SegmentSelfPerformanceWithdrawalPayload 是解除口的线格式：哪一段、解的是哪一代（声明口与段册回显的 generation）。
type SegmentSelfPerformanceWithdrawalPayload struct {
	Segment    string `json:"segment"`
	Generation int    `json:"generation"`
}

// Command 把载荷连同信封给的租户与操作者翻成解除命令。
func (payload SegmentSelfPerformanceWithdrawalPayload) Command(operator OperatorIdentity) (application.WithdrawSegmentSelfPerformanceCommand, error) {
	if operator.Tenant.String() == "" || strings.TrimSpace(operator.Operator) == "" {
		return application.WithdrawSegmentSelfPerformanceCommand{}, ErrOperatorIdentityMissing
	}
	return application.WithdrawSegmentSelfPerformanceCommand{
		TenantID: operator.Tenant, Operator: operator.Operator, Segment: payload.Segment, Generation: payload.Generation,
	}, nil
}

// NewDeclareSegmentSelfPerformanceEndpoint 交回声明口的 HTTP 入口。
func NewDeclareSegmentSelfPerformanceEndpoint(intake SegmentSelfPerformanceDeclarationIntake, declarer SegmentSelfPerformanceDeclarer) http.Handler {
	return commandEndpoint(func(request *http.Request) (application.SelfPerformanceDeclarationResult, error, bool) {
		command, err := intake.IntakeSegmentSelfPerformanceDeclaration(request.Context(), request)
		if err != nil {
			return application.SelfPerformanceDeclarationResult{}, err, false
		}
		result, err := declarer.Declare(request.Context(), command)
		return result, err, true
	}, writeSelfPerformanceDeclarationOutcome)
}

// NewWithdrawSegmentSelfPerformanceEndpoint 交回解除口的 HTTP 入口。
func NewWithdrawSegmentSelfPerformanceEndpoint(intake SegmentSelfPerformanceWithdrawalIntake, withdrawer SegmentSelfPerformanceWithdrawer) http.Handler {
	return commandEndpoint(func(request *http.Request) (application.SelfPerformanceWithdrawalResult, error, bool) {
		command, err := intake.IntakeSegmentSelfPerformanceWithdrawal(request.Context(), request)
		if err != nil {
			return application.SelfPerformanceWithdrawalResult{}, err, false
		}
		result, err := withdrawer.Withdraw(request.Context(), command)
		return result, err, true
	}, writeSelfPerformanceWithdrawalOutcome)
}

// segmentSelfPerformanceResponse 是两口共用的封闭响应形状。`selfPerformance` 随声明成立、已有、冲突、已被解除，与解除成立、重放、
// 代次不是当前出现，是段上那一代声明（解除了的带 `withdrawal`）；`adoption` 只随 `SEGMENT_COMMISSION_ADOPTED` 出现，是段上那一代
// 当前采用——要改为自营，先解除它。
type segmentSelfPerformanceResponse struct {
	Outcome               string                         `json:"outcome"`
	UndecidedReason       string                         `json:"undecidedReason,omitempty"`
	ContinuationReference string                         `json:"continuationReference,omitempty"`
	SelfPerformance       *segmentSelfPerformanceBody    `json:"selfPerformance,omitempty"`
	Adoption              *segmentCommissionAdoptionBody `json:"adoption,omitempty"`
	Cause                 string                         `json:"cause,omitempty"`
	Field                 string                         `json:"field,omitempty"`
}

// segmentSelfPerformanceBody 逐字段透出一代声明。时间一律 RFC 3339 UTC。
type segmentSelfPerformanceBody struct {
	Segment    string                                `json:"segment"`
	Generation int                                   `json:"generation"`
	Basis      string                                `json:"basis"`
	DeclaredBy string                                `json:"declaredBy"`
	RecordedAt string                                `json:"recordedAt"`
	Withdrawal *segmentSelfPerformanceWithdrawalBody `json:"withdrawal,omitempty"`
}

type segmentSelfPerformanceWithdrawalBody struct {
	WithdrawnBy string `json:"withdrawnBy"`
	RecordedAt  string `json:"recordedAt"`
}

func segmentSelfPerformanceBodyOf(record ports.SegmentSelfPerformanceRecord) *segmentSelfPerformanceBody {
	body := &segmentSelfPerformanceBody{
		Segment:    record.Declaration.Segment().String(),
		Generation: record.Generation,
		Basis:      record.Declaration.Basis(),
		DeclaredBy: record.Declaration.DeclaredBy().String(),
		RecordedAt: rfc3339(record.RecordedAt),
	}
	if withdrawal := record.Withdrawal; withdrawal != nil {
		body.Withdrawal = &segmentSelfPerformanceWithdrawalBody{
			WithdrawnBy: withdrawal.Withdrawal.WithdrawnBy().String(),
			RecordedAt:  rfc3339(withdrawal.RecordedAt),
		}
	}
	return body
}

func writeSelfPerformanceDeclarationOutcome(response http.ResponseWriter, result application.SelfPerformanceDeclarationResult) {
	outcome := result.Outcome().String()
	if outcome == "" {
		writeProblem(response, http.StatusInternalServerError, codeUnnamedOutcome)
		return
	}
	body := segmentSelfPerformanceResponse{
		Outcome:               outcome,
		UndecidedReason:       result.UndecidedReason().String(),
		ContinuationReference: result.ContinuationReference(),
		Cause:                 result.NotAcceptedCause(),
		Field:                 result.NotAcceptedField(),
	}
	if record, present := result.Declaration(); present {
		body.SelfPerformance = segmentSelfPerformanceBodyOf(record)
	}
	if record, present := result.Adoption(); present {
		body.Adoption = segmentCommissionAdoptionBodyOf(record)
	}
	// ADR-0022：只有这次真落了一代声明才用 201；其余各格都是形成了的答案（200）。
	status := http.StatusOK
	if result.Outcome() == application.SelfPerformanceDeclared {
		status = http.StatusCreated
	}
	writeJSON(response, status, body)
}

func writeSelfPerformanceWithdrawalOutcome(response http.ResponseWriter, result application.SelfPerformanceWithdrawalResult) {
	outcome := result.Outcome().String()
	if outcome == "" {
		writeProblem(response, http.StatusInternalServerError, codeUnnamedOutcome)
		return
	}
	body := segmentSelfPerformanceResponse{
		Outcome:               outcome,
		UndecidedReason:       result.UndecidedReason().String(),
		ContinuationReference: result.ContinuationReference(),
		Cause:                 result.NotAcceptedCause(),
		Field:                 result.NotAcceptedField(),
	}
	if record, present := result.Declaration(); present {
		body.SelfPerformance = segmentSelfPerformanceBodyOf(record)
	}
	// ADR-0022：只有这次真解除了一代才用 201。
	status := http.StatusOK
	if result.Outcome() == application.SelfPerformanceWithdrawn {
		status = http.StatusCreated
	}
	writeJSON(response, status, body)
}
