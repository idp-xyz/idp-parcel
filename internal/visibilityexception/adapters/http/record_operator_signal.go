package visibilityhttp

import (
	"context"
	"fmt"
	"net/http"

	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/application"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
)

// 本文件是手工登记异常信号的运营决定口（POST /exception-signal-manual-entries）：派送失败、海关扣货、客户投诉破损这类事，
// 操作员照一份原件登进来，与自动形成的信号走同一个分诊。

// OperatorDecisionExceptionSignalRecord 与案件、发作期的各种决定分开授予：能登异常的不因此能接单、关案或说影响已经过去。
const OperatorDecisionExceptionSignalRecord OperatorDecision = "EXCEPTION_SIGNAL_RECORD"

// OperatorSignalRecorder 是本口转交的编排（application.RecordOperatorSignalHandler，装配处套一层事务）。
type OperatorSignalRecorder interface {
	Handle(ctx context.Context, command application.RecordOperatorSignalCommand) (application.RecordOperatorSignalResult, error)
}

type OperatorSignalRecordIntake interface {
	IntakeOperatorSignalRecord(ctx context.Context, request *http.Request) (application.RecordOperatorSignalCommand, error)
}

var _ OperatorSignalRecordIntake = (*OperatorDecisionIntake)(nil)

// OperatorSignalRecordPayload 是本口的线格式。类型与可信度按租户的分诊规则选；原件是所凭单据的编号，说明是登记人写的经过。
// 没有时刻一格：判断时间是服务端落这次登记的时刻。
type OperatorSignalRecordPayload struct {
	Parcel     string `json:"parcel"`
	SignalKind string `json:"signalKind"`
	Confidence string `json:"confidence"`
	Original   string `json:"original"`
	Account    string `json:"account"`
}

// IntakeOperatorSignalRecord 按登记异常这一种决定认证。租户与登记人只取认证结果。
func (intake *OperatorDecisionIntake) IntakeOperatorSignalRecord(ctx context.Context, request *http.Request) (application.RecordOperatorSignalCommand, error) {
	none := application.RecordOperatorSignalCommand{}
	operator, err := intake.authenticator.AuthenticateOperatorDecision(ctx, httpapi.BearerToken(request), OperatorDecisionExceptionSignalRecord)
	if err != nil {
		return none, err
	}
	var payload OperatorSignalRecordPayload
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
	confidence, err := domain.NewConfidenceReference(payload.Confidence)
	if err != nil {
		return none, fmt.Errorf("%w: confidence: %v", ErrMalformedRequest, err)
	}
	original, err := domain.NewSourceFactReference(payload.Original)
	if err != nil {
		return none, fmt.Errorf("%w: original: %v", ErrMalformedRequest, err)
	}
	return application.RecordOperatorSignalCommand{
		TenantID:   operator.Tenant,
		Parcel:     parcel,
		Kind:       kind,
		Confidence: confidence,
		Original:   original,
		Account:    payload.Account,
		Operator:   operator.Operator,
	}, nil
}

// operatorSignalRecordResponse 是本口的封闭响应形状。发作期、分诊走向与案件各自只在形成了时在场。
type operatorSignalRecordResponse struct {
	Outcome      string `json:"outcome"`
	EpisodeID    string `json:"episodeId,omitempty"`
	Hits         int    `json:"hits,omitempty"`
	Triage       string `json:"triage,omitempty"`
	CaseID       string `json:"caseId,omitempty"`
	CaseNumber   string `json:"caseNumber,omitempty"`
	HandoffAgain bool   `json:"handoffPending,omitempty"`
}

// NewRecordOperatorSignalEndpoint 交回手工登记异常的 HTTP 入口。新开或重开一期才 201；命中、认不出包裹、未受理、撞号是
// 200 的业务答案；未决是没形成答案，答 5xx。
func NewRecordOperatorSignalEndpoint(intake OperatorSignalRecordIntake, recorder OperatorSignalRecorder) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodPost {
			response.Header().Set("Allow", http.MethodPost)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		command, err := intake.IntakeOperatorSignalRecord(request.Context(), request)
		if err != nil {
			writeCaseDecisionIntakeProblem(response, err)
			return
		}
		result, err := recorder.Handle(request.Context(), command)
		if err != nil || result.Outcome() == application.OperatorSignalUndecided {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		outcome := result.Outcome().String()
		if outcome == "" {
			writeProblem(response, http.StatusInternalServerError, codeUnnamedOutcome)
			return
		}
		body := operatorSignalRecordResponse{Outcome: outcome}
		raised := result.Raised()
		if episode, present := raised.Episode(); present {
			body.EpisodeID = episode.ID().String()
			body.Hits = episode.Hits()
		}
		if conclusion, present := raised.TriageConclusion(); present {
			body.Triage = conclusion.Outcome().String()
		}
		if exceptionCase, present := raised.Case(); present {
			body.CaseID = exceptionCase.ID().String()
			if number, numbered := exceptionCase.DocumentNumber().Number(); numbered {
				body.CaseNumber = number
			}
		}
		body.HandoffAgain = raised.HandoffReference() != ""
		status := http.StatusOK
		if result.Outcome() == application.OperatorSignalRecorded {
			status = http.StatusCreated
		}
		writeJSON(response, status, body)
	})
}
