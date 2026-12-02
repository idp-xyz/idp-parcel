package visibilityhttp

import (
	"context"
	"fmt"
	"net/http"

	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/application"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
)

// 本文件是结束信号发作期的运营决定口（UC-VE-005 的信号半边）：异常运营人员凭一份解除依据，说一期信号背后的那段影响已经
// 过去。发作期结束不关闭关联的案件，也不改分诊结论。

// OperatorDecisionSignalEpisodeEnd 与案件的三种决定分开授予：能关案件的不因此能说信号背后的那件事已经解除。
const OperatorDecisionSignalEpisodeEnd OperatorDecision = "SIGNAL_EPISODE_END"

// SignalEpisodeEnder 是本口转交的编排（application.EndSignalEpisodeHandler）。
type SignalEpisodeEnder interface {
	Handle(ctx context.Context, command application.EndSignalEpisodeCommand) (application.EndSignalEpisodeResult, error)
}

type SignalEpisodeEndIntake interface {
	IntakeSignalEpisodeEnd(ctx context.Context, request *http.Request) (application.EndSignalEpisodeCommand, error)
}

var _ SignalEpisodeEndIntake = (*OperatorDecisionIntake)(nil)

// SignalEpisodeEndPayload 是本口的线格式。指名包裹、信号类型与哪一期，写法同发起披露判断那一口：同一件包裹同一类信号可以
// 同时有几期。没有时刻一格：结束时刻是服务端落这次决定的时刻，不收补报。
type SignalEpisodeEndPayload struct {
	Parcel       string `json:"parcel"`
	SignalKind   string `json:"signalKind"`
	EpisodeID    string `json:"episodeId"`
	ReleaseBasis string `json:"releaseBasis"`
}

// IntakeSignalEpisodeEnd 按结束信号发作期这一种决定认证。租户与结束人只取认证结果。
func (intake *OperatorDecisionIntake) IntakeSignalEpisodeEnd(ctx context.Context, request *http.Request) (application.EndSignalEpisodeCommand, error) {
	none := application.EndSignalEpisodeCommand{}
	operator, err := intake.authenticator.AuthenticateOperatorDecision(ctx, httpapi.BearerToken(request), OperatorDecisionSignalEpisodeEnd)
	if err != nil {
		return none, err
	}
	var payload SignalEpisodeEndPayload
	if err := decodeClosedDecision(request.Body, &payload); err != nil {
		return none, err
	}
	parcel, err := domain.NewTrackedParcelReference(payload.Parcel)
	if err != nil {
		return none, fmt.Errorf("%w: parcel: %v", ErrMalformedRequest, err)
	}
	kind, err := domain.NewExceptionSignalKindReference(payload.SignalKind)
	if err != nil {
		return none, fmt.Errorf("%w: signalKind: %v", ErrMalformedRequest, err)
	}
	episode, err := domain.NewEpisodeID(payload.EpisodeID)
	if err != nil {
		return none, fmt.Errorf("%w: episodeId: %v", ErrMalformedRequest, err)
	}
	return application.EndSignalEpisodeCommand{
		TenantID:     operator.Tenant,
		Parcel:       parcel,
		Kind:         kind,
		Episode:      episode,
		ReleaseBasis: payload.ReleaseBasis,
		Operator:     operator.Operator,
	}, nil
}

// signalEpisodeEndResponse 是本口的封闭响应形状。解除依据与结束时刻只在答复带着发作期时交回：这次形成的结束，或先前
// 已经落下的那一份；不在册与未受理不带。
type signalEpisodeEndResponse struct {
	Outcome      string `json:"outcome"`
	ReleaseBasis string `json:"releaseBasis,omitempty"`
	EndedAt      string `json:"endedAt,omitempty"`
}

// NewEndSignalEpisodeEndpoint 交回结束信号发作期的 HTTP 入口。结束真落了才 201；其余业务答案 200。未决只在发作期册读写
// 不动时出现，是没形成答案——答 5xx，不让操作者以为这次决定已经有了着落。
func NewEndSignalEpisodeEndpoint(intake SignalEpisodeEndIntake, ender SignalEpisodeEnder) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodPost {
			response.Header().Set("Allow", http.MethodPost)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		command, err := intake.IntakeSignalEpisodeEnd(request.Context(), request)
		if err != nil {
			writeCaseDecisionIntakeProblem(response, err)
			return
		}
		result, err := ender.Handle(request.Context(), command)
		if err != nil || result.Outcome() == application.SignalEpisodeEndUndecided {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		outcome := result.Outcome().String()
		if outcome == "" {
			writeProblem(response, http.StatusInternalServerError, codeUnnamedOutcome)
			return
		}
		body := signalEpisodeEndResponse{Outcome: outcome}
		if basis, endedAt, present := result.Ending(); present {
			body.ReleaseBasis = basis
			body.EndedAt = endedAt.UTC().Format("2006-01-02T15:04:05Z07:00")
		}
		status := http.StatusOK
		if result.Outcome() == application.SignalEpisodeEnded {
			status = http.StatusCreated
		}
		writeJSON(response, status, body)
	})
}
