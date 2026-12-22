package shipmenthttp

import (
	"context"
	"fmt"
	"net/http"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

// 收寄后处置的收尾登记（POST /post-intake-disposition-completions）：退运真退到、服务真终止、货确认丢失时，运营照单据登记一笔，包裹到终局。
// 与处置决定同一种授予：能定一件货退回或终止的人，登它办完了。

// PostIntakeCompletionIntake 把一次已认证的接入请求翻译成收尾登记命令。
type PostIntakeCompletionIntake interface {
	IntakePostIntakeCompletion(ctx context.Context, request *http.Request) (application.CompletePostIntakeDispositionCommand, error)
}

// PostIntakeCompletionHandler 是本适配器转交的应用编排；真实装配外面包一笔事务。
type PostIntakeCompletionHandler interface {
	Handle(ctx context.Context, command application.CompletePostIntakeDispositionCommand) (application.CompletePostIntakeDispositionResult, error)
}

var (
	_ PostIntakeCompletionIntake = UnconfiguredIntake{}
	_ PostIntakeCompletionIntake = (*OperatorDecisionIntake)(nil)
)

// IntakePostIntakeCompletion 不读请求：渠道未配置就无从铸造登记人。
func (UnconfiguredIntake) IntakePostIntakeCompletion(context.Context, *http.Request) (application.CompletePostIntakeDispositionCommand, error) {
	return application.CompletePostIntakeDispositionCommand{}, ErrAccessChannelNotConfigured
}

type postIntakeCompletionPayload struct {
	Parcel             string `json:"parcel"`
	DispositionVersion int    `json:"dispositionVersion"`
	Outcome            string `json:"outcome"`
	Evidence           string `json:"evidence"`
	OccurredAt         string `json:"occurredAt"`
}

// IntakePostIntakeCompletion 译收尾登记。租户与登记人取信封；看不见的包裹与查无同答。
func (intake *OperatorDecisionIntake) IntakePostIntakeCompletion(ctx context.Context, request *http.Request) (application.CompletePostIntakeDispositionCommand, error) {
	none := application.CompletePostIntakeDispositionCommand{}
	operator, err := intake.authenticator.AuthenticateOperatorDecision(ctx, httpapi.BearerToken(request), OperatorDecisionPostIntakeServiceDisposition)
	if err != nil {
		return none, err
	}
	var payload postIntakeCompletionPayload
	if err := decodeDecisionPayload(request.Body, &payload); err != nil {
		return none, err
	}
	malformed := func(field string, err error) (application.CompletePostIntakeDispositionCommand, error) {
		return none, fmt.Errorf("%w: %s: %v", ErrMalformedRequest, field, err)
	}
	command := application.CompletePostIntakeDispositionCommand{Tenant: operator.Tenant, DispositionVersion: payload.DispositionVersion}
	if command.Parcel, err = domain.NewDeclaredParcelID(payload.Parcel); err != nil {
		return malformed("parcel", err)
	}
	if payload.DispositionVersion < 1 {
		return malformed("dispositionVersion", fmt.Errorf("must be positive"))
	}
	if command.Outcome, err = domain.NewResponsibilityOutcomeKind(payload.Outcome); err != nil {
		return malformed("outcome", err)
	}
	if command.Evidence, err = domain.NewExecutionEvidenceReference(payload.Evidence); err != nil {
		return malformed("evidence", err)
	}
	if command.OccurredAt, err = time.Parse(time.RFC3339Nano, payload.OccurredAt); err != nil {
		return malformed("occurredAt", err)
	}
	if err := intake.requireVisibleParcel(ctx, operator, command.Parcel); err != nil {
		return none, err
	}
	if command.RegisteredBy, err = domain.NewPostIntakeDispositionDeciderReference(operator.Operator); err != nil {
		return none, fmt.Errorf("parcel shipment http: registrar: %w", err)
	}
	return command, nil
}

type postIntakeCompletionResponse struct {
	Outcome string `json:"outcome"`
	// DispositionVersion 是现行处置的版本；没有处置过时缺席。
	DispositionVersion int                        `json:"dispositionVersion,omitempty"`
	Final              *postIntakeCompletionFinal `json:"final,omitempty"`
}

type postIntakeCompletionFinal struct {
	Version     string `json:"version"`
	Outcome     string `json:"outcome"`
	Kind        string `json:"kind"`
	EffectiveAt string `json:"effectiveAt"`
}

// NewCompletePostIntakeDispositionEndpoint 交回收尾登记的 HTTP 入口。
func NewCompletePostIntakeDispositionEndpoint(intake PostIntakeCompletionIntake, handler PostIntakeCompletionHandler) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodPost {
			response.Header().Set("Allow", http.MethodPost)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		command, err := intake.IntakePostIntakeCompletion(request.Context(), request)
		if err != nil {
			writeIntakeProblem(response, err)
			return
		}
		result, err := handler.Handle(request.Context(), command)
		if err != nil {
			writeCommandProblem(response, err)
			return
		}
		outcome := result.Outcome().String()
		if outcome == "" {
			writeProblem(response, http.StatusInternalServerError, codeUnnamedOutcome)
			return
		}
		body := postIntakeCompletionResponse{Outcome: outcome, DispositionVersion: result.CurrentDisposition()}
		if record, present := result.Final(); present {
			body.Final = &postIntakeCompletionFinal{
				Version: record.Final.Version().String(), Outcome: record.Key.Kind.String(), Kind: record.Final.Kind().String(),
				EffectiveAt: record.Final.EffectiveAt().UTC().Format(time.RFC3339Nano),
			}
		}
		status := http.StatusOK
		if result.Outcome() == application.PostIntakeCompletionRegistered || result.Outcome() == application.PostIntakeCompletionCorrected {
			status = http.StatusCreated
		}
		writeJSON(response, status, body)
	})
}
