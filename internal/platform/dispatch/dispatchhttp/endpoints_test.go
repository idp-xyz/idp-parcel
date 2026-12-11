package dispatchhttp_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/dispatch"
	"go.idp.xyz/idp-parcel/internal/platform/dispatch/dispatchhttp"
)

type authenticatorDouble struct {
	presenter dispatchhttp.Presenter
	requester dispatchhttp.Requester
	err       error
}

func (double authenticatorDouble) AuthenticateOperationsRead(context.Context, string) (dispatchhttp.Presenter, error) {
	return double.presenter, double.err
}

func (double authenticatorDouble) AuthenticateRedelivery(context.Context, string) (dispatchhttp.Requester, error) {
	return double.requester, double.err
}

type bookDouble struct {
	query   dispatch.ParkedQuery
	page    dispatch.ParkedPage
	request dispatch.RedeliveryRequest
	outcome dispatch.RedeliveryOutcome
	err     error
}

func (book *bookDouble) ListParked(_ context.Context, query dispatch.ParkedQuery) (dispatch.ParkedPage, error) {
	book.query = query
	return book.page, book.err
}

func (book *bookDouble) RequestRedelivery(_ context.Context, request dispatch.RedeliveryRequest) (dispatch.RedeliveryOutcome, error) {
	book.request = request
	return book.outcome, book.err
}

type fixedClock struct{ at time.Time }

func (clock fixedClock) Now() time.Time { return clock.at }

// 查阅口：租户只取自信封；状态可多选，认不出的状态是坏请求；一行带上事件类型、主体、停了多久与最后的原因。
func TestTheListEndpointTranscribesTheTenantsParkedDeliveries(t *testing.T) {
	at := time.Date(2026, 12, 10, 8, 0, 0, 0, time.UTC)
	book := &bookDouble{page: dispatch.ParkedPage{Total: 3, Entries: []dispatch.ParkedEntry{{
		Source: "idp-parcel/parcel-shipment", EventID: "SYN-EVENT-1", EventType: "parcel_shipment.shipment_request.submitted",
		Subject: "SYN-REQUEST-1", Status: dispatch.ParkedWaiting, ParkedAt: at, ParkedCode: "dispatch.consumer_undecided",
		RedriveAttempts: 2, NextAttemptAt: at.Add(time.Hour), LastAttemptedAt: at, LastCode: "dispatch.consumer_undecided",
		LastError: "SYN 结算政策还没采用", RedeliveryRequestedBy: "OPERATOR/SYN-ISSUER#syn-ops-1", RedeliveryReason: "SYN 依赖已登",
		RedeliveryRequestedAt: at, AutomaticCause: dispatch.CauseRouteWired, AutomaticCauseAt: at,
	}}}}
	handler, err := dispatchhttp.NewListEndpoint(authenticatorDouble{presenter: dispatchhttp.Presenter{
		Tenant: "SYN-TENANT-01", Customers: dispatch.CustomerVisibility{Accounts: []string{"SYN-ACCOUNT-01"}},
	}}, book, fixedClock{at: at.Add(2 * time.Hour)})
	if err != nil {
		t.Fatal(err)
	}
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/event-deliveries?status=WAITING&status=DELIVERED", nil))
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, body %s", response.Code, response.Body)
	}
	// 客户可见范围原样交给停放表：看不看得见客户作用域的行由它按作用域写法判。
	if book.query.Scope != "SYN-TENANT-01" || len(book.query.Statuses) != 2 || book.query.Limit <= 0 ||
		len(book.query.Customers.Accounts) != 1 || book.query.Customers.Accounts[0] != "SYN-ACCOUNT-01" {
		t.Fatalf("查阅条件 = %+v", book.query)
	}
	var body struct {
		Outcome string           `json:"outcome"`
		At      time.Time        `json:"at"`
		Total   int              `json:"total"`
		Entries []map[string]any `json:"entries"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Outcome != "PARKED_DELIVERIES_LISTED" || body.Total != 3 || len(body.Entries) != 1 || !body.At.Equal(at.Add(2*time.Hour)) {
		t.Fatalf("答复 = %+v", body)
	}
	entry := body.Entries[0]
	if entry["eventType"] != "parcel_shipment.shipment_request.submitted" || entry["subject"] != "SYN-REQUEST-1" ||
		entry["lastError"] != "SYN 结算政策还没采用" || entry["nextAttemptAt"] == nil || entry["deliveredAt"] != nil {
		t.Fatalf("一行 = %+v", entry)
	}
	if redelivery, _ := entry["redelivery"].(map[string]any); redelivery["reason"] != "SYN 依赖已登" {
		t.Fatalf("重新投递留痕 = %+v", entry["redelivery"])
	}
	if automatic, _ := entry["automatic"].(map[string]any); automatic["cause"] != "ROUTE_WIRED" || automatic["at"] == nil {
		t.Fatalf("自动理由 = %+v", entry["automatic"])
	}

	bad := httptest.NewRecorder()
	handler.ServeHTTP(bad, httptest.NewRequest(http.MethodGet, "/event-deliveries?status=LOST", nil))
	if bad.Code != http.StatusBadRequest {
		t.Fatalf("认不出的状态 = %d，want 400", bad.Code)
	}
	denied, _ := dispatchhttp.NewListEndpoint(authenticatorDouble{err: dispatchhttp.ErrOperatorNotGranted}, book, fixedClock{at: at})
	refused := httptest.NewRecorder()
	denied.ServeHTTP(refused, httptest.NewRequest(http.MethodGet, "/event-deliveries", nil))
	if refused.Code != http.StatusForbidden || !strings.Contains(refused.Body.String(), "OPERATOR_NOT_GRANTED") {
		t.Fatalf("无授予 = %d %s", refused.Code, refused.Body)
	}
}

// 「重新投递」口：请求人取自信封，时刻取时钟；各结果各有状态码；没写原因、多带字段是坏请求，不碰停放表。
func TestTheRedeliveryEndpointAnswersEachOutcome(t *testing.T) {
	at := time.Date(2026, 12, 10, 8, 0, 0, 0, time.UTC)
	requester := dispatchhttp.Requester{Tenant: "SYN-TENANT-01", Customers: dispatch.CustomerVisibility{All: true}, Operator: "OPERATOR/SYN-ISSUER#syn-ops-1"}
	post := func(book *bookDouble, body string) *httptest.ResponseRecorder {
		handler, err := dispatchhttp.NewRedeliveryEndpoint(authenticatorDouble{requester: requester}, book, fixedClock{at: at})
		if err != nil {
			t.Fatal(err)
		}
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/event-deliveries/redeliveries", strings.NewReader(body)))
		return response
	}
	valid := `{"source":"idp-parcel/parcel-shipment","eventId":"SYN-EVENT-1","reason":"SYN 下游已修好"}`

	book := &bookDouble{outcome: dispatch.RedeliveryScheduled}
	if response := post(book, valid); response.Code != http.StatusAccepted || !strings.Contains(response.Body.String(), "REDELIVERY_SCHEDULED") {
		t.Fatalf("排上 = %d %s", response.Code, response.Body)
	}
	if book.request.Scope != "SYN-TENANT-01" || !book.request.Customers.All || book.request.RequestedBy != requester.Operator || !book.request.At.Equal(at) || book.request.Reason != "SYN 下游已修好" {
		t.Fatalf("请求 = %+v", book.request)
	}
	if response := post(&bookDouble{outcome: dispatch.RedeliveryAlreadyDelivered}, valid); response.Code != http.StatusOK || !strings.Contains(response.Body.String(), "ALREADY_DELIVERED") {
		t.Fatalf("已送到 = %d %s", response.Code, response.Body)
	}
	if response := post(&bookDouble{outcome: dispatch.RedeliveryNotFound}, valid); response.Code != http.StatusNotFound {
		t.Fatalf("查无此投递 = %d", response.Code)
	}
	if response := post(&bookDouble{err: errors.New("SYN 库写不动")}, valid); response.Code != http.StatusInternalServerError {
		t.Fatalf("库写不动 = %d", response.Code)
	}
	for _, body := range []string{
		`{"source":"idp-parcel/parcel-shipment","eventId":"SYN-EVENT-1","reason":"  "}`,
		`{"source":"idp-parcel/parcel-shipment","eventId":"SYN-EVENT-1","reason":"SYN","tenant":"SYN-TENANT-02"}`,
		`{"eventId":"SYN-EVENT-1","reason":"SYN"}`,
	} {
		untouched := &bookDouble{outcome: dispatch.RedeliveryScheduled}
		if response := post(untouched, body); response.Code != http.StatusBadRequest || untouched.request.EventID != "" {
			t.Fatalf("坏请求 %s = %d（碰了停放表：%v）", body, response.Code, untouched.request.EventID != "")
		}
	}
	unconfigured := httptest.NewRecorder()
	dispatchhttp.HandlerOrUnconfigured(nil, http.MethodPost).ServeHTTP(unconfigured, httptest.NewRequest(http.MethodGet, "/event-deliveries/redeliveries", nil))
	if unconfigured.Code != http.StatusMethodNotAllowed {
		t.Fatalf("未装且方法不对 = %d，want 405", unconfigured.Code)
	}
}
