package customshttp

import (
	"context"
	"net/http"
	"strings"

	"go.idp.xyz/idp-parcel/internal/customscompliance/application"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

// 了结口（POST /customs-action-admission-closures）：人写明原因，把一份没让动作过门的判断移出卡关清单。与重新检查用同一种授予——
// 两件事是同一个人在同一张清单上做的，都不放行任何东西。

// ActionAdmissionCloser 是了结口转交的编排（application.CloseActionAdmissionHandler）。
type ActionAdmissionCloser interface {
	Handle(ctx context.Context, command application.CloseActionAdmissionCommand) (application.CloseActionAdmissionResult, error)
}

// ActionAdmissionClosureIntake 译了结请求。
type ActionAdmissionClosureIntake interface {
	IntakeActionAdmissionClosure(ctx context.Context, request *http.Request) (application.CloseActionAdmissionCommand, error)
}

var _ ActionAdmissionClosureIntake = (*OperatorDecisionIntake)(nil)

func NewCloseActionAdmissionEndpoint(intake ActionAdmissionClosureIntake, handler ActionAdmissionCloser) http.Handler {
	return decisionEndpoint(intake.IntakeActionAdmissionClosure, handler.Handle, writeActionAdmissionClosure)
}

// ActionAdmissionClosurePayload 指名一份判断并写明原因。了结的人是认证出来的那个人，载荷里没有这一格。
type ActionAdmissionClosurePayload struct {
	Judgement string `json:"judgement"`
	Reason    string `json:"reason"`
}

func (intake *OperatorDecisionIntake) IntakeActionAdmissionClosure(ctx context.Context, request *http.Request) (application.CloseActionAdmissionCommand, error) {
	operator, err := intake.authenticator.AuthenticateOperatorDecision(ctx, httpapi.BearerToken(request), OperatorDecisionReleaseGateVerification)
	if err != nil {
		return application.CloseActionAdmissionCommand{}, err
	}
	var payload ActionAdmissionClosurePayload
	if err := decodeClosedPayload(request.Body, &payload); err != nil {
		return application.CloseActionAdmissionCommand{}, err
	}
	return application.CloseActionAdmissionCommand{
		TenantID: operator.Tenant, JudgementID: strings.TrimSpace(payload.Judgement), Reason: payload.Reason, ClosedBy: operator.Operator,
	}, nil
}

// admissionClosureBody 是一条了结：谁、什么时候、为什么。
type admissionClosureBody struct {
	Reason   string `json:"reason"`
	ClosedBy string `json:"closedBy"`
	ClosedAt string `json:"closedAt"`
}

// actionAdmissionClosureResponse 的 closure 在`已了结`与`早已了结`两格在场；后一格给的是先到那一条。
type actionAdmissionClosureResponse struct {
	Outcome string                `json:"outcome"`
	Closure *admissionClosureBody `json:"closure,omitempty"`
}

// writeActionAdmissionClosure：新记了一条才 201；其余都是形成了的答案，200。
func writeActionAdmissionClosure(response http.ResponseWriter, result application.CloseActionAdmissionResult) {
	outcome := result.Outcome().String()
	if outcome == "" {
		writeProblem(response, http.StatusInternalServerError, codeUnnamedOutcome)
		return
	}
	body := actionAdmissionClosureResponse{Outcome: outcome}
	if closure, recorded := result.Closure(); recorded {
		body.Closure = &admissionClosureBody{Reason: closure.Reason(), ClosedBy: closure.ClosedBy(), ClosedAt: instant(closure.ClosedAt())}
	}
	status := http.StatusOK
	if result.Outcome() == application.ActionAdmissionClosed {
		status = http.StatusCreated
	}
	writeJSON(response, status, body)
}
