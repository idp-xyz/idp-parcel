package tfhttp

import (
	"context"
	"net/http"

	"go.idp.xyz/idp-parcel/internal/transportfulfillment/application"
)

// 履约段采用运输委托口（ADR-0204；ADR-0202 决定一）。运营人员声明一个在册的实际履约段在一份已提交的委托下、由哪一家
// 履约，是管理台上作出的生产决定，挂操作者渠道的「运营决定」能力面、按履约段采用运输委托这一种认证；路径取读面册名前缀
// `transport-fulfillment-`，理由同委托提交口。

// SegmentCommissionAdoptionIntake 把已认证的运营写请求翻译成采用命令。
type SegmentCommissionAdoptionIntake interface {
	IntakeSegmentCommissionAdoption(ctx context.Context, request *http.Request) (application.AdoptSegmentCommissionCommand, error)
}

// SegmentCommissionAdopter 是本适配器转交的应用编排。
type SegmentCommissionAdopter interface {
	Adopt(ctx context.Context, command application.AdoptSegmentCommissionCommand) (application.CommissionAdoptionResult, error)
}

// SegmentCommissionAdoptionPayload 是采用口的线格式。载荷只有内容、没有身份：租户从信封来，载荷带租户即拒（封闭解码）。
// 服务方由登记方声明、与委托的服务提供方核对；开始依据与时刻不收——它们取自段的首个参与，载荷里写的只会是自报。
type SegmentCommissionAdoptionPayload struct {
	Segment    string `json:"segment"`
	Commission string `json:"commission"`
	Provider   string `json:"provider"`
	// AfterGeneration 只在这一段的上一代采用已被解除时必填：新一代接在哪一代之后（ADR-0232 决定一）。首次采用不带它。
	AfterGeneration int `json:"afterGeneration,omitempty"`
}

// Command 把载荷连同信封给的身份（租户，与作出决定的操作者，ADR-0303 操作证据，载荷里不收）翻成采用命令。各格成不成立、段与委托在不在册由编排答。
func (payload SegmentCommissionAdoptionPayload) Command(operator OperatorIdentity) (application.AdoptSegmentCommissionCommand, error) {
	if operator.Tenant.String() == "" {
		return application.AdoptSegmentCommissionCommand{}, ErrOperatorIdentityMissing
	}
	return application.AdoptSegmentCommissionCommand{
		TenantID:        operator.Tenant,
		AdoptedBy:       operator.Operator,
		Segment:         payload.Segment,
		Commission:      payload.Commission,
		Provider:        payload.Provider,
		AfterGeneration: payload.AfterGeneration,
	}, nil
}

// NewAdoptSegmentCommissionEndpoint 交回采用口的 HTTP 入口。
func NewAdoptSegmentCommissionEndpoint(intake SegmentCommissionAdoptionIntake, adopter SegmentCommissionAdopter) http.Handler {
	return commandEndpoint(func(request *http.Request) (application.CommissionAdoptionResult, error, bool) {
		command, err := intake.IntakeSegmentCommissionAdoption(request.Context(), request)
		if err != nil {
			return application.CommissionAdoptionResult{}, err, false
		}
		result, err := adopter.Adopt(request.Context(), command)
		return result, err, true
	}, writeSegmentCommissionAdoptionOutcome)
}

// segmentCommissionAdoptionResponse 是采用口的封闭响应形状。前置条件不满足的各格各自成格，续办两两不同，传输层不合并。
// `commissionProvider` 只随 `PROVIDER_MISMATCH` 出现，是委托的服务提供方；`adoption` 随采用成立、已有采用与采用冲突出现，
// 冲突时是段上在册的那一份；`commission` 随采用成立出现时回显委托此刻的开始，随 `COMMISSION_CANCELLED_AFTER_START` 出现时
// 回显在册的取消；`segmentStart` 只随后者出现，是这一段的首个当前参与——两个时刻并排给出，登记方才看得出相抵的是哪一对。
type segmentCommissionAdoptionResponse struct {
	Outcome               string                         `json:"outcome"`
	UndecidedReason       string                         `json:"undecidedReason,omitempty"`
	ContinuationReference string                         `json:"continuationReference,omitempty"`
	CommissionProvider    string                         `json:"commissionProvider,omitempty"`
	Adoption              *segmentCommissionAdoptionBody `json:"adoption,omitempty"`
	Commission            *commissionTransitionBody      `json:"commission,omitempty"`
	SegmentStart          *segmentStartBody              `json:"segmentStart,omitempty"`
	// Withdrawal 只随 `ADOPTION_ALREADY_WITHDRAWN` 出现：这一段最近那一次解除，新一代要接在它那一代之后（ADR-0232 决定一）。
	Withdrawal *adoptionWithdrawalBody `json:"withdrawal,omitempty"`
	// SelfPerformance 只随 `SEGMENT_SELF_PERFORMED` 出现：段上那一代当前自营声明——要改为外包，先解除它。
	SelfPerformance *segmentSelfPerformanceBody `json:"selfPerformance,omitempty"`
	// Cause 与 Field 只随`未受理`在场：哪一格不成立、为什么。前端原样示出，不据此分支。
	Cause string `json:"cause,omitempty"`
	Field string `json:"field,omitempty"`
}

// segmentStartBody 是段的首个当前参与：入场依据与入场时刻（RFC 3339 UTC）。
type segmentStartBody struct {
	Basis     string `json:"basis"`
	StartedAt string `json:"startedAt"`
}

// segmentCommissionAdoptionBody 逐字段透出在册那一份采用：`startBasis`、`startedAt` 是这一段在委托下开始的依据与时刻（采用
// 时段的首个参与），`generation` 是它是这一段的第几代采用——解除要点名它（ADR-0232 决定一）。时间一律 RFC 3339 UTC。
type segmentCommissionAdoptionBody struct {
	Segment    string `json:"segment"`
	Generation int    `json:"generation"`
	Commission string `json:"commission"`
	Provider   string `json:"provider"`
	StartBasis string `json:"startBasis"`
	StartedAt  string `json:"startedAt"`
	RecordedAt string `json:"recordedAt"`
	// 所采用委托的单据号或无号原因（ADR-0355 决定十一），新增字段。
	commissionNumberKeys
}

func writeSegmentCommissionAdoptionOutcome(response http.ResponseWriter, result application.CommissionAdoptionResult) {
	outcome := result.Outcome().String()
	if outcome == "" {
		writeProblem(response, http.StatusInternalServerError, codeUnnamedOutcome)
		return
	}
	body := segmentCommissionAdoptionResponse{
		Outcome:               outcome,
		UndecidedReason:       result.UndecidedReason().String(),
		ContinuationReference: result.ContinuationReference(),
		Cause:                 result.NotAcceptedCause(),
		Field:                 result.NotAcceptedField(),
	}
	if provider, named := result.CommissionProvider(); named {
		body.CommissionProvider = provider.String()
	}
	if record, present := result.Adoption(); present {
		body.Adoption = segmentCommissionAdoptionBodyOf(record)
	}
	if record, present := result.Commission(); present {
		body.Commission = commissionTransitionBodyOf(record)
	}
	if basis, startedAt, present := result.SegmentStart(); present {
		body.SegmentStart = &segmentStartBody{Basis: basis.String(), StartedAt: rfc3339(startedAt)}
	}
	if record, present := result.Withdrawal(); present {
		body.Withdrawal = adoptionWithdrawalBodyOf(record)
	}
	if record, present := result.SelfPerformance(); present {
		body.SelfPerformance = segmentSelfPerformanceBodyOf(record)
	}
	// ADR-0022：只有这次真把段挂到委托上用 201；已有采用、冲突、前置条件不满足的各格、未受理、未决都是形成了的答案（200）。
	status := http.StatusOK
	if result.Outcome() == application.CommissionAdopted {
		status = http.StatusCreated
	}
	writeJSON(response, status, body)
}
