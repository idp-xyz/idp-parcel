package settlementhttp

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"

	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// 评价的运营续办口（POST /settlement-evaluation-resumes，ADR-0229 决定六）：运营在「结算参数 › 待处理」看过一件停着的计费，
// 确认缺的已经补上（或那一格本就没有参数登记解得开，例如代码修好之后），点名它续办。受控批量口 parcel-settlement-register
// evaluation-resume 收同一份载荷、走同一个用例；差别同结算参数登记口：租户取认证结果，载荷带租户键即拒。它与补登参数
// 是同一个人在同一页上做的事，归登记册配置写，不另起一种运营决定。

// EvaluationResumeRequest 是一次已认证的运营续办：Document 是续办载荷，已注入认证出的租户，交给 registrationjson 的同一份译装。
type EvaluationResumeRequest struct {
	Tenant   domain.TenantID
	Document []byte
}

// EvaluationResumeIntake 把一次运营续办请求认证并读成 EvaluationResumeRequest。
type EvaluationResumeIntake interface {
	IntakeEvaluationResume(ctx context.Context, request *http.Request) (EvaluationResumeRequest, error)
}

var _ EvaluationResumeIntake = (*OperatorRegistryIntake)(nil)

func (intake *OperatorRegistryIntake) IntakeEvaluationResume(ctx context.Context, request *http.Request) (EvaluationResumeRequest, error) {
	none := EvaluationResumeRequest{}
	tenant, customers, err := intake.authenticator.AuthenticateRegistryWrite(ctx, httpapi.BearerToken(request))
	if err != nil {
		return none, err
	}
	if request.Body == nil {
		return none, RejectedInput{Detail: "请求没有内容"}
	}
	raw, err := io.ReadAll(io.LimitReader(request.Body, maxParameterBytes+1))
	if err != nil || len(raw) > maxParameterBytes {
		return none, RejectedInput{Detail: "请求读不出来或超出大小"}
	}
	document, err := documentForTenant(raw, tenant)
	if err != nil {
		return none, err
	}
	// 点名包裹的是客户一侧的计费，要看得见那家客户；点名发生项的是供应商一侧。形状由续办用例判，这里只取这一格。
	var target struct {
		Parcel string `json:"parcel"`
	}
	if json.Unmarshal(document, &target) == nil && target.Parcel != "" {
		if err := requireVisible(ctx, intake.customers, tenant, customers, []ports.CustomerObject{named(ports.CustomerObjectParcel, target.Parcel)}); err != nil {
			return none, err
		}
	}
	return EvaluationResumeRequest{Tenant: tenant, Document: document}, nil
}

// ResumedEvaluation 是续办的一件：停在哪一支、停因、这一次的答案（用例原名）；发出了新请求时带它的标识，又停下时带新的停因。
type ResumedEvaluation struct {
	Kind           string
	Cause          string
	Result         string
	Request        string
	StillStalledOn string
}

// EvaluationResumeAnswer 是一次运营续办的答案。Accepted 为假是命令立不住（方向与点名对不上、没有续办引用）；为真时 Items
// 是点名那一件上等着的、这一次逐件办过的，可以一件都没有——没有停着的，或凭这个续办引用都续办过了。
type EvaluationResumeAnswer struct {
	Accepted bool
	Items    []ResumedEvaluation
}

// ErrEvaluationResumeUndecided 说明某一件停在依赖答不出上：整笔已回滚，同一个续办引用再交。
var ErrEvaluationResumeUndecided = errors.New("settlement accounting http: evaluation resume undecided")

// EvaluationResumer 把一次运营续办交给续办用例，整笔在一个事务里。译不出的载荷交回 RejectedInput。
type EvaluationResumer interface {
	ResumeEvaluation(ctx context.Context, request EvaluationResumeRequest) (EvaluationResumeAnswer, error)
}

type evaluationResumeResponse struct {
	Outcome string                      `json:"outcome"`
	Items   []resumedEvaluationResponse `json:"items"`
}

type resumedEvaluationResponse struct {
	Kind           string `json:"kind"`
	Cause          string `json:"cause"`
	Result         string `json:"result"`
	Request        string `json:"request,omitempty"`
	StillStalledOn string `json:"stillStalledOn,omitempty"`
}

// NewResumeEvaluationEndpoint 交回运营续办的 HTTP 入口。办过（含一件都没有）与命令立不住都是 200 的业务答案；载荷不成立
// 400 带一句哪一格；未决 503，整笔已回滚、同一个引用再交；其余没形成答案 500。
func NewResumeEvaluationEndpoint(intake EvaluationResumeIntake, resumer EvaluationResumer) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodPost {
			response.Header().Set("Allow", http.MethodPost)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		resume, err := intake.IntakeEvaluationResume(request.Context(), request)
		if err != nil {
			writeParameterProblem(response, err)
			return
		}
		answer, err := resumer.ResumeEvaluation(request.Context(), resume)
		if err != nil {
			var rejected RejectedInput
			switch {
			case errors.As(err, &rejected):
				writeProblemWithDetail(response, http.StatusBadRequest, codeMalformedRequest, rejected.Detail)
			case errors.Is(err, ErrEvaluationResumeUndecided):
				writeProblem(response, http.StatusServiceUnavailable, codeNoAnswerFormed)
			default:
				writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			}
			return
		}
		if !answer.Accepted {
			writeJSON(response, http.StatusOK, evaluationResumeResponse{Outcome: "OPERATOR_RESUME_NOT_ACCEPTED", Items: []resumedEvaluationResponse{}})
			return
		}
		items := make([]resumedEvaluationResponse, 0, len(answer.Items))
		for _, item := range answer.Items {
			items = append(items, resumedEvaluationResponse(item))
		}
		writeJSON(response, http.StatusOK, evaluationResumeResponse{Outcome: "OPERATOR_RESUME_DONE", Items: items})
	})
}
