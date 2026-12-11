package shipmenthttp

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

// 「受理没有跑起来」的读口与「重新受理」命令口（dox/contexts/parcel-shipment.md「受理没有跑起来」）。
//
// 读口与复核队列同一个 Intake：它是委托查阅面的又一个子集视图，作用域与页大小裁决同一套。命令口挂操作者渠道的「运营决定」，
// 与复核完成共用 MANUAL_REVIEW_COMPLETION 这一种授予：两件事都是待受理复核页上的人把一份停住的委托交回接受判断链，自己不形成
// 决定；另立一种授予，持复核权的人就得再去登记一次才推得动同一页上的另一份。

const (
	outcomeStalledAcceptancesListed = "STALLED_ACCEPTANCES_LISTED"
)

// StalledAcceptanceQueueReader 是读口消费的编排：停住的截止时刻由编排算，端点只转交作用域与分页。
type StalledAcceptanceQueueReader interface {
	ListStalledAcceptances(
		ctx context.Context,
		scope domain.ShipmentReadScope,
		limit int,
		query cataloguepage.Query,
	) (cataloguepage.Result[ports.StalledAcceptanceRecord], error)
}

var _ StalledAcceptanceQueueReader = (*application.ListStalledAcceptancesHandler)(nil)

type stalledAcceptanceEntryBody struct {
	requestSummaryBody
	WaitingSince                string `json:"waitingSince"`
	LastAttemptReason           string `json:"lastAttemptReason,omitempty"`
	LastAttemptSettlementReason string `json:"lastAttemptSettlementReason,omitempty"`
	LastAttemptedAt             string `json:"lastAttemptedAt,omitempty"`
	RerunRequestedAt            string `json:"rerunRequestedAt,omitempty"`
	RerunRequestedBy            string `json:"rerunRequestedBy,omitempty"`
	RerunReason                 string `json:"rerunReason,omitempty"`
}

type stalledAcceptanceListResponse struct {
	Outcome string                       `json:"outcome"`
	Entries []stalledAcceptanceEntryBody `json:"entries"`
	Page    cataloguepage.Page           `json:"page"`
}

func stalledAcceptanceEntryBodyOf(record ports.StalledAcceptanceRecord) stalledAcceptanceEntryBody {
	entry := stalledAcceptanceEntryBody{
		requestSummaryBody: summaryBodyOf(record.ShipmentRequestSummaryRecord),
		WaitingSince:       record.WaitingSince.UTC().Format(time.RFC3339Nano),
	}
	if record.HasAttempt {
		entry.LastAttemptReason = record.LastAttemptReason
		entry.LastAttemptSettlementReason = record.LastAttemptSettlementReason
		entry.LastAttemptedAt = record.LastAttemptedAt.UTC().Format(time.RFC3339Nano)
	}
	if record.RerunRequested {
		entry.RerunRequestedAt = record.RerunRequestedAt.UTC().Format(time.RFC3339Nano)
		entry.RerunRequestedBy = record.RerunRequestedBy
		entry.RerunReason = record.RerunReason
	}
	return entry
}

// NewQueryStalledAcceptanceQueueEndpoint 交回 GET /stalled-acceptance-queue：按 ports.StalledAcceptanceQueuePages 解码，答复带 page
// （含总数，工作台那一格用它）。空列表照常答 STALLED_ACCEPTANCES_LISTED。
func NewQueryStalledAcceptanceQueueEndpoint(intake ShipmentRequestViewsIntake, reader StalledAcceptanceQueueReader) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodGet {
			response.Header().Set("Allow", http.MethodGet)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		query, err := intake.IntakeListQuery(request.Context(), request)
		if err != nil {
			writeIntakeProblem(response, err)
			return
		}
		pageQuery, err := ports.StalledAcceptanceQueuePages.DecodeRaw(request.URL.RawQuery)
		if err != nil {
			writePageQueryProblem(response, err)
			return
		}
		if pageQuery.PageSize > 0 {
			query.Limit = pageQuery.PageSize
		}
		page, err := reader.ListStalledAcceptances(request.Context(), query.Scope, query.Limit, pageQuery)
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		entries := make([]stalledAcceptanceEntryBody, 0, len(page.Rows))
		for _, record := range page.Rows {
			entries = append(entries, stalledAcceptanceEntryBodyOf(record))
		}
		writeJSON(response, http.StatusOK, stalledAcceptanceListResponse{
			Outcome: outcomeStalledAcceptancesListed,
			Entries: entries,
			Page:    page.Page(query.Limit),
		})
	})
}

// AcceptanceRerunIntake 译「重新受理」的请求。
type AcceptanceRerunIntake interface {
	IntakeAcceptanceRerun(ctx context.Context, request *http.Request) (application.RequestAcceptanceRerunCommand, error)
}

// AcceptanceRerunHandler 是命令口消费的编排（装配点包一笔事务）。
type AcceptanceRerunHandler interface {
	Handle(ctx context.Context, command application.RequestAcceptanceRerunCommand) (application.RequestAcceptanceRerunResult, error)
}

var _ AcceptanceRerunIntake = (*OperatorDecisionIntake)(nil)

type acceptanceRerunPayload struct {
	ShipmentRequestID   string `json:"shipmentRequestId"`
	SubmissionVersionID string `json:"submissionVersionId"`
	Reason              string `json:"reason"`
}

// IntakeAcceptanceRerun 译重新受理（`/shipment-requests/acceptance-reruns`）。版本必填，理由同：版本是要重跑的对象，按旧页面提交时
// 拿此刻的当前版顶替，就把请求签到了操作员没看过的那一版上（与 IntakeManualReviewCompletion 同一条理由）。版本与理由只看载荷，排在
// 委托寻址之前；请求人取认证出的操作者。
func (intake *OperatorDecisionIntake) IntakeAcceptanceRerun(ctx context.Context, request *http.Request) (application.RequestAcceptanceRerunCommand, error) {
	operator, err := intake.authenticator.AuthenticateOperatorDecision(ctx, httpapi.BearerToken(request), OperatorDecisionManualReviewCompletion)
	if err != nil {
		return application.RequestAcceptanceRerunCommand{}, err
	}
	var payload acceptanceRerunPayload
	if err := decodeDecisionPayload(request.Body, &payload); err != nil {
		return application.RequestAcceptanceRerunCommand{}, err
	}
	version, err := domain.NewSubmissionVersionID(payload.SubmissionVersionID)
	if err != nil {
		return application.RequestAcceptanceRerunCommand{}, fmt.Errorf("%w: submissionVersionId: %v", ErrMalformedRequest, err)
	}
	reason := strings.TrimSpace(payload.Reason)
	if reason == "" {
		return application.RequestAcceptanceRerunCommand{}, fmt.Errorf("%w: reason is required", ErrMalformedRequest)
	}
	requestID, target, err := intake.locate(ctx, operator, payload.ShipmentRequestID)
	if err != nil {
		return application.RequestAcceptanceRerunCommand{}, err
	}
	return application.RequestAcceptanceRerunCommand{
		Identity:          target.Identity,
		ShipmentRequestID: requestID,
		SubmissionVersion: version,
		RequestedBy:       operatorEvidence(operator),
		Reason:            reason,
	}, nil
}

type acceptanceRerunResponse struct {
	Outcome      string `json:"outcome"`
	RequestState string `json:"requestState,omitempty"`
	WaitingOn    string `json:"waitingOn,omitempty"`
}

// NewRequestAcceptanceRerunEndpoint 交回 POST /shipment-requests/acceptance-reruns。记下请求答 202：结果由派发进程下一拍重跑接受
// 判断链之后落在委托上，这一口答不出；其余三格是 200 带结局，什么都没写。
func NewRequestAcceptanceRerunEndpoint(intake AcceptanceRerunIntake, handler AcceptanceRerunHandler) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodPost {
			response.Header().Set("Allow", http.MethodPost)
			writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
			return
		}
		command, err := intake.IntakeAcceptanceRerun(request.Context(), request)
		if err != nil {
			writeIntakeProblem(response, err)
			return
		}
		result, err := handler.Handle(request.Context(), command)
		switch {
		case errors.Is(err, application.ErrAcceptanceRerunTargetNotFound):
			writeProblem(response, http.StatusNotFound, codeRequestNotVisible)
			return
		case errors.Is(err, application.ErrAcceptanceRerunReasonRequired):
			writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
			return
		case err != nil:
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		outcome := result.Outcome.String()
		if outcome == "" {
			writeProblem(response, http.StatusInternalServerError, codeUnnamedOutcome)
			return
		}
		body := acceptanceRerunResponse{Outcome: outcome, RequestState: result.State.String(), WaitingOn: result.WaitingOn.String()}
		status := http.StatusOK
		if result.Outcome == application.AcceptanceRerunRequested {
			status = http.StatusAccepted
		}
		writeJSON(response, status, body)
	})
}
