package visibilityhttp

import (
	"context"
	"fmt"
	"net/http"

	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/application"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
)

// 本文件是给一条信号定去处的两个运营决定口：立案，或并进一件仍在处置的案件。立案凭案件接单授予——立案就是说这件事要有人办，与
// 接单是同一种人；并进已有案件凭案件归并授予——两者都是认定「这是同一件事」。

// SignalPlacer 是两口转交的编排（application.PlaceSignalHandler）。
type SignalPlacer interface {
	Establish(ctx context.Context, command application.EstablishCaseCommand) (application.PlaceSignalResult, error)
	Attach(ctx context.Context, command application.AttachSignalCommand) (application.PlaceSignalResult, error)
}

type SignalPlacementIntake interface {
	IntakeCaseEstablishment(ctx context.Context, request *http.Request) (application.EstablishCaseCommand, error)
	IntakeSignalAttachment(ctx context.Context, request *http.Request) (application.AttachSignalCommand, error)
}

var _ SignalPlacementIntake = (*OperatorDecisionIntake)(nil)

func NewEstablishExceptionCaseEndpoint(intake SignalPlacementIntake, placer SignalPlacer) http.Handler {
	return signalPlacementEndpoint(intake.IntakeCaseEstablishment, placer.Establish)
}

func NewAttachSignalToCaseEndpoint(intake SignalPlacementIntake, placer SignalPlacer) http.Handler {
	return signalPlacementEndpoint(intake.IntakeSignalAttachment, placer.Attach)
}

// CaseEstablishmentPayload 是立案口的线格式。指名包裹、信号类型与哪一期，写法同结束信号那一口；responsibleTeam 是交给哪个组，
// grounds 是凭什么立，takeUp 为真即立案的人自己接着办。没有时刻一格：立案时刻是服务端落这次决定的时刻。
type CaseEstablishmentPayload struct {
	Parcel          string `json:"parcel"`
	SignalKind      string `json:"signalKind"`
	EpisodeID       string `json:"episodeId"`
	ResponsibleTeam string `json:"responsibleTeam"`
	Grounds         string `json:"grounds"`
	TakeUp          bool   `json:"takeUp"`
}

// SignalAttachmentPayload 是并进已有案件那一口的线格式；grounds 是凭什么算同一件事。
type SignalAttachmentPayload struct {
	Parcel     string `json:"parcel"`
	SignalKind string `json:"signalKind"`
	EpisodeID  string `json:"episodeId"`
	CaseID     string `json:"caseId"`
	Grounds    string `json:"grounds"`
}

func (intake *OperatorDecisionIntake) IntakeCaseEstablishment(ctx context.Context, request *http.Request) (application.EstablishCaseCommand, error) {
	none := application.EstablishCaseCommand{}
	operator, err := intake.authenticator.AuthenticateOperatorDecision(ctx, httpapi.BearerToken(request), OperatorDecisionExceptionCaseTakeUp)
	if err != nil {
		return none, err
	}
	var payload CaseEstablishmentPayload
	if err := decodeClosedDecision(request.Body, &payload); err != nil {
		return none, err
	}
	parcel, kind, episode, err := namedSignalOf(payload.Parcel, payload.SignalKind, payload.EpisodeID)
	if err != nil {
		return none, err
	}
	team, err := domain.NewResponsibleTeamReference(payload.ResponsibleTeam)
	if err != nil {
		return none, fmt.Errorf("%w: responsibleTeam: %v", ErrMalformedRequest, err)
	}
	return application.EstablishCaseCommand{
		TenantID: operator.Tenant, Parcel: parcel, Kind: kind, Episode: episode,
		Team: team, Grounds: payload.Grounds, TakeUp: payload.TakeUp, Operator: operator.Operator,
	}, nil
}

func (intake *OperatorDecisionIntake) IntakeSignalAttachment(ctx context.Context, request *http.Request) (application.AttachSignalCommand, error) {
	none := application.AttachSignalCommand{}
	operator, err := intake.authenticator.AuthenticateOperatorDecision(ctx, httpapi.BearerToken(request), OperatorDecisionExceptionCaseMerge)
	if err != nil {
		return none, err
	}
	var payload SignalAttachmentPayload
	if err := decodeClosedDecision(request.Body, &payload); err != nil {
		return none, err
	}
	parcel, kind, episode, err := namedSignalOf(payload.Parcel, payload.SignalKind, payload.EpisodeID)
	if err != nil {
		return none, err
	}
	target, err := caseIDOf(payload.CaseID, "caseId")
	if err != nil {
		return none, err
	}
	return application.AttachSignalCommand{
		TenantID: operator.Tenant, Parcel: parcel, Kind: kind, Episode: episode,
		Case: target, Grounds: payload.Grounds, Operator: operator.Operator,
	}, nil
}

// namedSignalOf 解出指名的那一期信号：同一件包裹同一类信号可以同时有几期，三样都要。
func namedSignalOf(rawParcel, rawKind, rawEpisode string) (domain.TrackedParcelReference, domain.ExceptionSignalKindReference, domain.EpisodeID, error) {
	parcel, err := domain.NewTrackedParcelReference(rawParcel)
	if err != nil {
		return domain.TrackedParcelReference{}, domain.ExceptionSignalKindReference{}, domain.EpisodeID{}, fmt.Errorf("%w: parcel: %v", ErrMalformedRequest, err)
	}
	kind, err := domain.NewExceptionSignalKindReference(rawKind)
	if err != nil {
		return domain.TrackedParcelReference{}, domain.ExceptionSignalKindReference{}, domain.EpisodeID{}, fmt.Errorf("%w: signalKind: %v", ErrMalformedRequest, err)
	}
	episode, err := domain.NewEpisodeID(rawEpisode)
	if err != nil {
		return domain.TrackedParcelReference{}, domain.ExceptionSignalKindReference{}, domain.EpisodeID{}, fmt.Errorf("%w: episodeId: %v", ErrMalformedRequest, err)
	}
	return parcel, kind, episode, nil
}

// signalPlacementResponse 是两口的封闭响应形状。案件只在答复带着它时交回：这次立的、并进去的、先前已归到的，或已经关了的那件。
// grounds 只随先前已归到的那件交回，是那一次写下的缘故。
type signalPlacementResponse struct {
	Outcome        string `json:"outcome"`
	CaseID         string `json:"caseId,omitempty"`
	DocumentNumber string `json:"documentNumber,omitempty"`
	Phase          string `json:"phase,omitempty"`
	Grounds        string `json:"grounds,omitempty"`
}

// signalPlacementEndpoint：立案或并案真落了才 201，其余业务答案 200。未决是没形成答案——答 5xx，不让操作者以为已经有了着落。
func signalPlacementEndpoint[C any](
	intake func(context.Context, *http.Request) (C, error),
	handle func(context.Context, C) (application.PlaceSignalResult, error),
) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodPost {
			response.Header().Set("Allow", http.MethodPost)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		command, err := intake(request.Context(), request)
		if err != nil {
			writeCaseDecisionIntakeProblem(response, err)
			return
		}
		result, err := handle(request.Context(), command)
		if err != nil || result.Outcome() == application.PlaceSignalUndecided {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		outcome := result.Outcome().String()
		if outcome == "" {
			writeProblem(response, http.StatusInternalServerError, codeUnnamedOutcome)
			return
		}
		body := signalPlacementResponse{Outcome: outcome, Grounds: result.Grounds()}
		if exceptionCase, present := result.Case(); present {
			body.CaseID = exceptionCase.ID().String()
			body.DocumentNumber, _ = exceptionCase.DocumentNumber().Number()
			body.Phase = exceptionCase.Phase().String()
		}
		status := http.StatusOK
		if result.Outcome() == application.SignalCaseEstablished || result.Outcome() == application.SignalCaseAttached {
			status = http.StatusCreated
		}
		writeJSON(response, status, body)
	})
}
