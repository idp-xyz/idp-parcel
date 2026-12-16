package customshttp

import (
	"context"
	"net/http"
	"time"

	"go.idp.xyz/idp-parcel/internal/customscompliance/application"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

// DeclarationHandlingPayload 是「这一批由谁报关」的线格式。handling 取 OWN（本公司自己报）或 ENTRUSTED（委托报关行）；agreement
// 只在委托时给，是供应商协议的编号、不带版本；reason 只在改写时必给。写的人是认证出来的那个人，载荷里没有这一格。
type DeclarationHandlingPayload struct {
	UnitID    string `json:"unitId"`
	Handling  string `json:"handling"`
	Agreement string `json:"agreement"`
	Reason    string `json:"reason"`
}

// DeclarationHandlingIntake 译「由谁报关」（`/customs-declaration-handlings`）。
type DeclarationHandlingIntake interface {
	IntakeDeclarationHandling(ctx context.Context, request *http.Request) (application.StateDeclarationHandlingCommand, error)
}

var _ DeclarationHandlingIntake = (*OperatorDecisionIntake)(nil)

// IntakeDeclarationHandling 按申报提交这一种决定认证：谁把这一批报出去、交给谁报，是同一个人在同一件事上说的话，不为它另立一种
// 授予。
func (intake *OperatorDecisionIntake) IntakeDeclarationHandling(ctx context.Context, request *http.Request) (application.StateDeclarationHandlingCommand, error) {
	operator, err := intake.authenticator.AuthenticateOperatorDecision(ctx, httpapi.BearerToken(request), OperatorDecisionDeclarationSubmission)
	if err != nil {
		return application.StateDeclarationHandlingCommand{}, err
	}
	var payload DeclarationHandlingPayload
	if err := decodeClosedPayload(request.Body, &payload); err != nil {
		return application.StateDeclarationHandlingCommand{}, err
	}
	return application.StateDeclarationHandlingCommand{
		TenantID:  operator.Tenant,
		UnitID:    payload.UnitID,
		Kind:      payload.Handling,
		Agreement: payload.Agreement,
		Reason:    payload.Reason,
		StatedBy:  operator.Operator,
	}, nil
}

// DeclarationHandlingStater 是本口转交的编排（application.StateDeclarationHandlingHandler）。
type DeclarationHandlingStater interface {
	Handle(ctx context.Context, command application.StateDeclarationHandlingCommand) (application.StateDeclarationHandlingResult, error)
}

// NewStateDeclarationHandlingEndpoint 交回「由谁报关」这一口（`POST /customs-declaration-handlings`）。
func NewStateDeclarationHandlingEndpoint(intake DeclarationHandlingIntake, handler DeclarationHandlingStater) http.Handler {
	return decisionEndpoint(intake.IntakeDeclarationHandling, handler.Handle, writeDeclarationHandling)
}

// declarationHandlingResponse 是本口的封闭响应形状。charge 是当场重判的报关费，未受理与未决时不出现。
type declarationHandlingResponse struct {
	Outcome string                 `json:"outcome"`
	Charge  *customsChargeStanding `json:"charge,omitempty"`
	Cause   string                 `json:"cause,omitempty"`
	Field   string                 `json:"field,omitempty"`
}

// customsChargeStanding 是一个报关批次报关费的现况：有没有、没有是因为哪一格、判的时候用的哪一版协议。
type customsChargeStanding struct {
	Standing  string `json:"standing"`
	Agreement string `json:"agreement,omitempty"`
	JudgedAt  string `json:"judgedAt"`
}

func writeDeclarationHandling(response http.ResponseWriter, result application.StateDeclarationHandlingResult) {
	outcome := result.Outcome().String()
	if outcome == "" {
		writeProblem(response, http.StatusInternalServerError, codeUnnamedOutcome)
		return
	}
	body := declarationHandlingResponse{Outcome: outcome, Cause: result.Cause(), Field: result.Field()}
	if judgement, present := result.Judgement(); present {
		body.Charge = &customsChargeStanding{
			Standing: judgement.Standing.String(), Agreement: judgement.Agreement,
			JudgedAt: judgement.JudgedAt.UTC().Format(time.RFC3339Nano),
		}
	}
	status := http.StatusOK
	if result.Outcome() == application.DeclarationHandlingStated {
		status = http.StatusCreated
	}
	writeJSON(response, status, body)
}
