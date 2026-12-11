// Package dispatchhttp 是停放投递的运维口：查阅本租户停放着的事件投递，以及对一份请求「重新投递」。
//
// 契约（管理台「设置 → 事件投递」镜像此处，改这里须同改管理台那一页的接口文件）：
//
//	GET  /event-deliveries?status=WAITING|ABANDONED|DELIVERED   主数据与运营查阅读
//	  status 可给多个，不给取 WAITING 与 ABANDONED。
//	  200 {"outcome":"PARKED_DELIVERIES_LISTED","at","total","entries":[{"source","eventId","eventType","subject","status",
//	       "parkedAt","parkedCode","redriveAttempts","hardFailures","nextAttemptAt"?,"lastAttemptedAt"?,"lastCode",
//	       "lastError","deliveredAt"?,"redelivery"?:{"requestedBy","reason","requestedAt"},"automatic"?:{"cause","at"}}]}
//	  automatic.cause 是派发自己动过这一行的理由：ROUTE_WIRED（这类事件有路了，自动排回重投）、DECLARED_TERMINAL
//	  （登为终局事实了，自动了结成已送到）。
//	POST /event-deliveries/redeliveries                         运营决定 ENVELOPE_REDELIVERY
//	  {"source","eventId","reason"}
//	  202 {"outcome":"REDELIVERY_SCHEDULED"} / 200 {"outcome":"ALREADY_DELIVERED"} / 404 DELIVERY_NOT_FOUND
//
// 失败一律 {"error":{"code"}}：400 MALFORMED_REQUEST（含没写原因）、401 OPERATOR_CREDENTIAL_REJECTED、
// 403 OPERATOR_NOT_GRANTED / ACCESS_CHANNEL_NOT_CONFIGURED、404 DELIVERY_NOT_FOUND、405 METHOD_NOT_ALLOWED、
// 500 NO_ANSWER_FORMED、503 IDENTITY_DEPENDENCY_UNAVAILABLE。
//
// 租户只取自认证信封，载荷里不收租户；先认证、后解载荷。停放表是平台的，一行按它信封上的作用域归属（dispatch.ScopeParts）：
// 租户作用域的行持这一面授予的都看得见、都能请求重投；客户作用域（`租户/客户账户`）的行只给数据可见范围里有那个客户账户的
// 出示者，别人列不出、请求重投答找不到——与运单各读口同一条可见规则。
package dispatchhttp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/dispatch"
	"go.idp.xyz/idp-parcel/internal/platform/httpapi"
)

// 各口的路径。parcel-api 端点表按字面量登记同一批路径（管理台路径门禁只认端点表上的字符串，不认常量引用）。
const (
	ParkedPath       = "/event-deliveries"
	RedeliveriesPath = "/event-deliveries/redeliveries"
)

const (
	outcomeListed = "PARKED_DELIVERIES_LISTED"

	codeMethodNotAllowed              = "METHOD_NOT_ALLOWED"
	codeAccessChannelNotConfigured    = "ACCESS_CHANNEL_NOT_CONFIGURED"
	codeOperatorCredentialRejected    = "OPERATOR_CREDENTIAL_REJECTED"
	codeOperatorNotGranted            = "OPERATOR_NOT_GRANTED"
	codeIdentityDependencyUnavailable = "IDENTITY_DEPENDENCY_UNAVAILABLE"
	codeIntakeFailed                  = "INTAKE_FAILED"
	codeMalformedRequest              = "MALFORMED_REQUEST"
	codeDeliveryNotFound              = "DELIVERY_NOT_FOUND"
	codeNoAnswerFormed                = "NO_ANSWER_FORMED"
)

// listLimit 是一次查阅最多给多少行：停放着的是要人看的例外，几百行已经说明是别处坏了，不是要翻页的日常。
const listLimit = 200

// 认证件交回的四格，各对一种恢复动作（ADR-0029）。从共享接入身份译过来的那一层在组合根（cmd/parcel-api）：
// platform 不得导入 accessidentity，所以这里只认自己的哨兵。
var (
	ErrAccessChannelNotConfigured    = errors.New("event deliveries http: access channel not configured")
	ErrOperatorCredentialRejected    = errors.New("event deliveries http: operator credential rejected")
	ErrOperatorNotGranted            = errors.New("event deliveries http: operator holds no grant for this face")
	ErrIdentityDependencyUnavailable = errors.New("event deliveries http: identity dependency unavailable")
)

// Presenter 是一次查阅的出示者：信封上的租户与客户可见范围。
type Presenter struct {
	Tenant    string
	Customers dispatch.CustomerVisibility
}

// ReadAuthenticator 认证一次主数据与运营查阅读出示，交回信封上的租户与客户可见范围。
type ReadAuthenticator interface {
	AuthenticateOperationsRead(ctx context.Context, bearerToken string) (Presenter, error)
}

// Requester 是一次「重新投递」的出示者：信封上的租户、客户可见范围与操作者主体。
type Requester struct {
	Tenant    string
	Customers dispatch.CustomerVisibility
	Operator  string
}

// RedeliveryAuthenticator 认证一次「重新投递」决定的出示。
type RedeliveryAuthenticator interface {
	AuthenticateRedelivery(ctx context.Context, bearerToken string) (Requester, error)
}

// Clock 给查阅答复的时刻（页面「停了多久」按它算）与「重新投递」落下的时刻：后者就是下一次重投的时刻，重投一拍拿派发进程的
// 时钟与它比。
type Clock interface {
	Now() time.Time
}

// NewListEndpoint 交回查阅口。
func NewListEndpoint(authenticator ReadAuthenticator, book dispatch.ParkedDeliveryBook, clock Clock) (http.Handler, error) {
	if authenticator == nil || book == nil || clock == nil {
		return nil, errors.New("event deliveries http: list endpoint needs an authenticator, a book and a clock")
	}
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if !allow(response, request, http.MethodGet) {
			return
		}
		presenter, err := authenticator.AuthenticateOperationsRead(request.Context(), httpapi.BearerToken(request))
		if err != nil {
			writeAuthenticationProblem(response, err)
			return
		}
		if strings.TrimSpace(presenter.Tenant) == "" {
			writeProblem(response, http.StatusInternalServerError, codeIntakeFailed)
			return
		}
		statuses, ok := statusesOf(request)
		if !ok {
			writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
			return
		}
		at := clock.Now().UTC()
		page, err := book.ListParked(request.Context(), dispatch.ParkedQuery{
			Scope: presenter.Tenant, Customers: presenter.Customers, Statuses: statuses, Limit: listLimit,
		})
		if err != nil {
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
			return
		}
		body := listResponse{Outcome: outcomeListed, At: at, Total: page.Total, Entries: make([]entryBody, 0, len(page.Entries))}
		for _, entry := range page.Entries {
			body.Entries = append(body.Entries, entryOf(entry))
		}
		writeJSON(response, http.StatusOK, body)
	}), nil
}

// NewRedeliveryEndpoint 交回「重新投递」口。
func NewRedeliveryEndpoint(authenticator RedeliveryAuthenticator, book dispatch.ParkedDeliveryBook, clock Clock) (http.Handler, error) {
	if authenticator == nil || book == nil || clock == nil {
		return nil, errors.New("event deliveries http: redelivery endpoint needs an authenticator, a book and a clock")
	}
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if !allow(response, request, http.MethodPost) {
			return
		}
		requester, err := authenticator.AuthenticateRedelivery(request.Context(), httpapi.BearerToken(request))
		if err != nil {
			writeAuthenticationProblem(response, err)
			return
		}
		if strings.TrimSpace(requester.Tenant) == "" || strings.TrimSpace(requester.Operator) == "" {
			writeProblem(response, http.StatusInternalServerError, codeIntakeFailed)
			return
		}
		var payload redeliveryPayload
		if err := decodeClosedDocument(request, &payload); err != nil ||
			strings.TrimSpace(payload.Source) == "" || strings.TrimSpace(payload.EventID) == "" || strings.TrimSpace(payload.Reason) == "" {
			writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
			return
		}
		outcome, err := book.RequestRedelivery(request.Context(), dispatch.RedeliveryRequest{
			Scope: requester.Tenant, Customers: requester.Customers, Source: payload.Source, EventID: payload.EventID,
			RequestedBy: requester.Operator, Reason: payload.Reason, At: clock.Now(),
		})
		switch {
		case errors.Is(err, dispatch.ErrRedeliveryReasonRequired):
			writeProblem(response, http.StatusBadRequest, codeMalformedRequest)
		case err != nil:
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		case outcome == dispatch.RedeliveryScheduled:
			writeJSON(response, http.StatusAccepted, outcomeResponse{Outcome: string(outcome)})
		case outcome == dispatch.RedeliveryAlreadyDelivered:
			writeJSON(response, http.StatusOK, outcomeResponse{Outcome: string(outcome)})
		case outcome == dispatch.RedeliveryNotFound:
			writeProblem(response, http.StatusNotFound, codeDeliveryNotFound)
		default:
			writeProblem(response, http.StatusInternalServerError, codeNoAnswerFormed)
		}
	}), nil
}

// HandlerOrUnconfigured 把已装好的处理器交回端点表；没装时答未配置（装配测试不建铸造器，仍要这一行在表上）。
func HandlerOrUnconfigured(wired http.Handler, method string) http.Handler {
	if wired != nil {
		return wired
	}
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		if !allow(response, request, method) {
			return
		}
		writeProblem(response, http.StatusForbidden, codeAccessChannelNotConfigured)
	})
}

type redeliveryPayload struct {
	Source  string `json:"source"`
	EventID string `json:"eventId"`
	Reason  string `json:"reason"`
}

type listResponse struct {
	Outcome string      `json:"outcome"`
	At      time.Time   `json:"at"`
	Total   int         `json:"total"`
	Entries []entryBody `json:"entries"`
}

type entryBody struct {
	Source          string          `json:"source"`
	EventID         string          `json:"eventId"`
	EventType       string          `json:"eventType"`
	Subject         string          `json:"subject"`
	Status          string          `json:"status"`
	ParkedAt        time.Time       `json:"parkedAt"`
	ParkedCode      string          `json:"parkedCode"`
	RedriveAttempts uint32          `json:"redriveAttempts"`
	HardFailures    uint32          `json:"hardFailures"`
	NextAttemptAt   *time.Time      `json:"nextAttemptAt,omitempty"`
	LastAttemptedAt *time.Time      `json:"lastAttemptedAt,omitempty"`
	LastCode        string          `json:"lastCode"`
	LastError       string          `json:"lastError"`
	DeliveredAt     *time.Time      `json:"deliveredAt,omitempty"`
	Redelivery      *redeliveryBody `json:"redelivery,omitempty"`
	Automatic       *automaticBody  `json:"automatic,omitempty"`
}

type automaticBody struct {
	Cause string    `json:"cause"`
	At    time.Time `json:"at"`
}

type redeliveryBody struct {
	RequestedBy string    `json:"requestedBy"`
	Reason      string    `json:"reason"`
	RequestedAt time.Time `json:"requestedAt"`
}

type outcomeResponse struct {
	Outcome string `json:"outcome"`
}

func entryOf(entry dispatch.ParkedEntry) entryBody {
	body := entryBody{
		Source: entry.Source, EventID: entry.EventID, EventType: entry.EventType, Subject: entry.Subject,
		Status: string(entry.Status), ParkedAt: entry.ParkedAt.UTC(), ParkedCode: entry.ParkedCode,
		RedriveAttempts: entry.RedriveAttempts, HardFailures: entry.HardFailures,
		NextAttemptAt: optional(entry.NextAttemptAt), LastAttemptedAt: optional(entry.LastAttemptedAt),
		LastCode: entry.LastCode, LastError: entry.LastError, DeliveredAt: optional(entry.DeliveredAt),
	}
	if !entry.RedeliveryRequestedAt.IsZero() {
		body.Redelivery = &redeliveryBody{
			RequestedBy: entry.RedeliveryRequestedBy, Reason: entry.RedeliveryReason, RequestedAt: entry.RedeliveryRequestedAt.UTC(),
		}
	}
	if entry.AutomaticCause != "" {
		body.Automatic = &automaticBody{Cause: string(entry.AutomaticCause), At: entry.AutomaticCauseAt.UTC()}
	}
	return body
}

func optional(at time.Time) *time.Time {
	if at.IsZero() {
		return nil
	}
	utc := at.UTC()
	return &utc
}

// statusesOf 读查询串里的 status。认不出的取值是坏请求，不静默当成「全部」。
func statusesOf(request *http.Request) ([]dispatch.ParkedStatus, bool) {
	var statuses []dispatch.ParkedStatus
	for _, raw := range request.URL.Query()["status"] {
		switch status := dispatch.ParkedStatus(raw); status {
		case dispatch.ParkedWaiting, dispatch.ParkedAbandoned, dispatch.ParkedDelivered:
			statuses = append(statuses, status)
		default:
			return nil, false
		}
	}
	return statuses, true
}

func allow(response http.ResponseWriter, request *http.Request, method string) bool {
	if request.Method == method {
		return true
	}
	response.Header().Set("Allow", method)
	writeProblem(response, http.StatusMethodNotAllowed, codeMethodNotAllowed)
	return false
}

func writeAuthenticationProblem(response http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, ErrAccessChannelNotConfigured):
		writeProblem(response, http.StatusForbidden, codeAccessChannelNotConfigured)
	case errors.Is(err, ErrOperatorCredentialRejected):
		writeProblem(response, http.StatusUnauthorized, codeOperatorCredentialRejected)
	case errors.Is(err, ErrOperatorNotGranted):
		writeProblem(response, http.StatusForbidden, codeOperatorNotGranted)
	case errors.Is(err, ErrIdentityDependencyUnavailable):
		writeProblem(response, http.StatusServiceUnavailable, codeIdentityDependencyUnavailable)
	default:
		writeProblem(response, http.StatusInternalServerError, codeIntakeFailed)
	}
}

// maxPayloadBytes 只挡失控的请求体；一份请求是两个标识加一句原因。
const maxPayloadBytes = 16 << 10

var errMalformed = errors.New("event deliveries http: malformed request")

// decodeClosedDocument 解封闭载荷：未知字段、多余内容、读超限都是坏报文。
func decodeClosedDocument(request *http.Request, target any) error {
	if request.Body == nil {
		return fmt.Errorf("%w: empty body", errMalformed)
	}
	decoder := json.NewDecoder(io.LimitReader(request.Body, maxPayloadBytes+1))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(target); err != nil {
		return fmt.Errorf("%w: %v", errMalformed, err)
	}
	if err := decoder.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		return fmt.Errorf("%w: trailing content after the payload", errMalformed)
	}
	return nil
}

type problemResponse struct {
	Error problemDetail `json:"error"`
}

type problemDetail struct {
	Code string `json:"code"`
}

func writeProblem(response http.ResponseWriter, status int, code string) {
	writeJSON(response, status, problemResponse{Error: problemDetail{Code: code}})
}

func writeJSON(response http.ResponseWriter, status int, value any) {
	response.Header().Set("Content-Type", "application/json")
	response.WriteHeader(status)
	_ = json.NewEncoder(response).Encode(value)
}
