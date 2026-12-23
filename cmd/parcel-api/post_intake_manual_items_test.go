package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

const (
	pidManualResultURL = "/post-intake-disposition-manual-item-results"
	pidManualItemsURL  = "/post-intake-disposition-manual-items"
)

func (fixture *postIntakeE2E) manualPost(token, body string) (int, string) {
	request := httptest.NewRequest(http.MethodPost, pidManualResultURL, strings.NewReader(body))
	if token != "" {
		request.Header.Set("Authorization", "Bearer "+token)
	}
	response := httptest.NewRecorder()
	fixture.endpoints[pidManualResultURL].ServeHTTP(response, request)
	return response.Code, response.Body.String()
}

func (fixture *postIntakeE2E) manualGet(token, query string) (int, string) {
	request := httptest.NewRequest(http.MethodGet, pidManualItemsURL+query, nil)
	if token != "" {
		request.Header.Set("Authorization", "Bearer "+token)
	}
	response := httptest.NewRecorder()
	fixture.endpoints[pidManualItemsURL].ServeHTTP(response, request)
	return response.Code, response.Body.String()
}

func manualResultBody(parcel string, version int, owner, action, outcome, note string) string {
	return `{"parcel":"` + parcel + `","decisionVersion":` + itoa(version) + `,"owner":"` + owner + `","action":"` + action +
		`","outcome":"` + outcome + `","note":"` + note + `"}`
}

// Covers: AT-PS-088 的人工项半边；ADR-0341 决定二、三——一个「拦截」决定同笔落两项待人工处理项（NO 扣住、TF 扣住）：清单可查，只持决定授予的人登记不了（403），
// 持登记授予的人逐项登记（201），结果取自认证的操作者；重放答 200，同项异内容答 409 且不覆盖；系统执行的动作、不在册的项、他租户的项各得 400 与统一的 404；按包裹读回带结果。
func TestRegisteringManualItemResultsIsAuthorizedIdempotentAndReadBackPerParcel(t *testing.T) {
	fixture := newPostIntakeE2E(t)
	fixture.arrangeCrossed(t, "SYN-PARCEL-M1", "cancel-key-m1")
	if status, raw := fixture.post(pidDecider, pidBody("SYN-PARCEL-M1", 0, "INTERCEPT", "cancel-key-m1", "")); status != http.StatusCreated {
		t.Fatalf("决定 = %d %s", status, raw)
	}

	status, raw := fixture.manualGet(pidDecider, "")
	var listed struct {
		PendingCount int `json:"pendingCount"`
		Items        []struct {
			Owner, Action string
		} `json:"items"`
	}
	if err := json.Unmarshal([]byte(raw), &listed); err != nil || status != http.StatusOK || listed.PendingCount != 2 || len(listed.Items) != 2 {
		t.Fatalf("清单 = %d %s, want 200 与 2 项", status, raw)
	}

	// 同一个租户里只看得见别的客户的查阅者：清单与按包裹读回都是空的，与这件包裹名下没有项同答。
	for _, query := range []string{"", "?parcel=SYN-PARCEL-M1"} {
		if status, unseen := fixture.manualGet(pidUnseeing, query); status != http.StatusOK || !strings.Contains(unseen, `"pendingCount":0`) || strings.Contains(unseen, "HOLD_AT_CONTROL") {
			t.Fatalf("看不见这个客户的查阅者读 %q = %d %s, want 200 与空清单", query, status, unseen)
		}
	}
	if status, seen := fixture.manualGet(pidDecider, "?parcel=SYN-PARCEL-M1"); status != http.StatusOK || !strings.Contains(seen, `"pendingCount":2`) {
		t.Fatalf("看得见全部客户的查阅者按包裹读回 = %d %s, want 200 与两项待办", status, seen)
	}

	if !strings.Contains(raw, `"supersededByLaterDecision":false`) || strings.Contains(raw, `"supersededByLaterDecision":true`) {
		t.Fatalf("链尾就是这一版时的标志 = %s, want 全为 false", raw)
	}
	// 追加一份「继续」取代拦截：项照旧在册，清单标出它所属的决定已被取代。
	if status, raw := fixture.post(pidDecider, pidBody("SYN-PARCEL-M1", 1, "CONTINUE", "", "")); status != http.StatusCreated {
		t.Fatalf("追加继续 = %d %s", status, raw)
	}
	if status, raw = fixture.manualGet(pidDecider, ""); status != http.StatusOK || strings.Count(raw, `"supersededByLaterDecision":true`) != 2 {
		t.Fatalf("被取代后的清单 = %d %s, want 两项都标已被后来的决定取代", status, raw)
	}

	body := withNode(manualResultBody("SYN-PARCEL-M1", 1, "NODE_OPERATIONS", "HOLD_AT_CONTROL", "HANDLED", "已在控制处扣住"), "SYN-NODE-1")
	if status, _ := fixture.manualPost(pidDecider, body); status != http.StatusForbidden {
		t.Fatalf("只持决定授予的人登记 = %d, want 403", status)
	}
	if status, raw := fixture.manualPost(pidHandler, body); status != http.StatusCreated || !strings.Contains(raw, `"REGISTERED"`) {
		t.Fatalf("首次登记 = %d %s, want 201 REGISTERED", status, raw)
	}
	var handledBy string
	if err := fixture.pool.QueryRow(t.Context(), `SELECT handled_by FROM parcel_shipment.post_intake_disposition_manual_result`).Scan(&handledBy); err != nil ||
		handledBy != customsDecisionIssuer+"#"+pidHandler {
		t.Fatalf("操作者留痕 = %q (%v), want 认证出的「发行方#sub」", handledBy, err)
	}
	if status, raw := fixture.manualPost(pidHandler, body); status != http.StatusOK || !strings.Contains(raw, `"ALREADY_REGISTERED"`) {
		t.Fatalf("重放 = %d %s, want 200 ALREADY_REGISTERED", status, raw)
	}
	other := manualResultBody("SYN-PARCEL-M1", 1, "NODE_OPERATIONS", "HOLD_AT_CONTROL", "UNABLE", "改口")
	if status, raw := fixture.manualPost(pidHandler, other); status != http.StatusConflict || !strings.Contains(raw, `"RESULT_CONFLICT"`) || !strings.Contains(raw, "已在控制处扣住") {
		t.Fatalf("异内容 = %d %s, want 409 且读回先前结果", status, raw)
	}
	if status, _ := fixture.manualPost(pidHandler, manualResultBody("SYN-PARCEL-M1", 1, "TRANSPORT_FULFILLMENT", "START_RETURN_JOURNEY", "HANDLED", "x")); status != http.StatusBadRequest {
		t.Fatalf("系统执行的动作 = %d, want 400", status)
	}
	if status, _ := fixture.manualPost(pidHandler, manualResultBody("SYN-PARCEL-M1", 2, "NODE_OPERATIONS", "HOLD_AT_CONTROL", "HANDLED", "x")); status != http.StatusNotFound {
		t.Fatalf("不在册的项 = %d, want 404", status)
	}
	if status, _ := fixture.manualPost(pidForeignHandler, body); status != http.StatusNotFound {
		t.Fatalf("他租户登记 = %d, want 404 统一不可见", status)
	}
	// 持有登记授予、同一个租户，但包裹所属委托的客户不在他的客户可见范围里：登记答不可见；他也没有查阅读授予以外的路读到这些项。
	if status, raw := fixture.manualPost(pidUnseeing, body); status != http.StatusNotFound || !strings.Contains(raw, "SHIPMENT_REQUEST_NOT_VISIBLE") {
		t.Fatalf("看不见这个客户的人登记 = %d %s, want 404 SHIPMENT_REQUEST_NOT_VISIBLE", status, raw)
	}
	if status, _ := fixture.manualPost(pidHandler, manualResultBody("SYN-PARCEL-M1", 1, "TRANSPORT_FULFILLMENT", "HOLD_ONWARD_MOVEMENT", "UNABLE", "承运商已提货")); status != http.StatusCreated {
		t.Fatalf("第二项登记 = %d, want 201", status)
	}

	if status, raw = fixture.manualGet(pidDecider, ""); status != http.StatusOK || !strings.Contains(raw, `"pendingCount":0`) {
		t.Fatalf("登记后清单 = %d %s, want 待处理 0", status, raw)
	}
	if status, raw = fixture.manualGet(pidDecider, "?parcel=SYN-PARCEL-M1"); status != http.StatusOK ||
		!strings.Contains(raw, "承运商已提货") || !strings.Contains(raw, "已在控制处扣住") || !strings.Contains(raw, `"UNABLE"`) {
		t.Fatalf("按包裹读回 = %d %s", status, raw)
	}
	if status, raw = fixture.manualGet(pidForeigner, "?parcel=SYN-PARCEL-M1"); status != http.StatusOK || strings.Contains(raw, "承运商已提货") {
		t.Fatalf("他租户读回 = %d %s, want 空", status, raw)
	}
}
