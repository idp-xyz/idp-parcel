package customshttp

import (
	"context"
	"net/http"
	"strings"

	"go.idp.xyz/idp-parcel/internal/customscompliance/application"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

// 重新检查口（POST /customs-action-admission-rejudgements）：把册上一份动作准入判断当时那一问照此刻的登记册再问一遍。与放行门禁核对
// 用同一种授予——问的是同一批登记册，结论全由它们推出，人在这里不作判断，只决定「现在再查一次」。

// ActionAdmissionRejudger 是重新检查口转交的编排（application.RejudgeActionAdmissionHandler）。
type ActionAdmissionRejudger interface {
	Handle(ctx context.Context, command application.RejudgeActionAdmissionCommand) (application.RejudgeActionAdmissionResult, error)
}

// ActionAdmissionRejudgementIntake 译重新检查请求。
type ActionAdmissionRejudgementIntake interface {
	IntakeActionAdmissionRejudgement(ctx context.Context, request *http.Request) (application.RejudgeActionAdmissionCommand, error)
}

var _ ActionAdmissionRejudgementIntake = (*OperatorDecisionIntake)(nil)

func NewRejudgeActionAdmissionEndpoint(intake ActionAdmissionRejudgementIntake, handler ActionAdmissionRejudger) http.Handler {
	return decisionEndpoint(intake.IntakeActionAdmissionRejudgement, handler.Handle, writeActionAdmissionRejudgement)
}

// ActionAdmissionRejudgementPayload 只指名一份判断。对象、动作与时点都从册上读回：收调用方另报的，就能把一次没人问过的动作记进册。
type ActionAdmissionRejudgementPayload struct {
	Judgement string `json:"judgement"`
}

func (intake *OperatorDecisionIntake) IntakeActionAdmissionRejudgement(ctx context.Context, request *http.Request) (application.RejudgeActionAdmissionCommand, error) {
	operator, err := intake.authenticator.AuthenticateOperatorDecision(ctx, httpapi.BearerToken(request), OperatorDecisionReleaseGateVerification)
	if err != nil {
		return application.RejudgeActionAdmissionCommand{}, err
	}
	var payload ActionAdmissionRejudgementPayload
	if err := decodeClosedPayload(request.Body, &payload); err != nil {
		return application.RejudgeActionAdmissionCommand{}, err
	}
	return application.RejudgeActionAdmissionCommand{TenantID: operator.Tenant, JudgementID: strings.TrimSpace(payload.Judgement)}, nil
}

// actionAdmissionRejudgementResponse 的 judgement、answer 与 admits 只在答出了结论时在场；admits 为真即这一次过门了；答案同册上早先一份、而另有更晚的没过记录时，清单仍照
// 那一份列着。
// unreadableReason 只在`读不动`时在场，指名去救哪一口。
type actionAdmissionRejudgementResponse struct {
	Outcome          string `json:"outcome"`
	Judgement        string `json:"judgement,omitempty"`
	Answer           string `json:"answer,omitempty"`
	Admits           *bool  `json:"admits,omitempty"`
	UnreadableReason string `json:"unreadableReason,omitempty"`
}

// writeActionAdmissionRejudgement：新记了一份才 201；结论没变、判断不在册、读不动与未受理都是形成了的答案，200。
func writeActionAdmissionRejudgement(response http.ResponseWriter, result application.RejudgeActionAdmissionResult) {
	outcome := result.Outcome().String()
	if outcome == "" {
		writeProblem(response, http.StatusInternalServerError, codeUnnamedOutcome)
		return
	}
	body := actionAdmissionRejudgementResponse{Outcome: outcome, UnreadableReason: result.UnreadableReason().String()}
	if judgement, id, formed := result.Judgement(); formed {
		admits := judgement.Answer().Admits()
		body.Judgement, body.Answer, body.Admits = id, judgement.Answer().String(), &admits
	}
	status := http.StatusOK
	if result.Outcome() == application.ActionAdmissionRejudged {
		status = http.StatusCreated
	}
	writeJSON(response, status, body)
}
