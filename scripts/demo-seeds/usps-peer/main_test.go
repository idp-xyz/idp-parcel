package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

type answer struct {
	status int
	body   map[string]any
}

func call(t *testing.T, handler http.Handler, method, path, payload string, headers map[string]string) answer {
	t.Helper()
	request := httptest.NewRequest(method, path, strings.NewReader(payload))
	for name, value := range headers {
		request.Header.Set(name, value)
	}
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, request)
	var body map[string]any
	_ = json.Unmarshal(recorder.Body.Bytes(), &body)
	return answer{status: recorder.Code, body: body}
}

func labelPayload(reference string) string {
	return `{"toAddress":{"streetAddress":"2 Analytical Ave","city":"Woburn","state":"MA","ZIPCode":"01801"},` +
		`"fromAddress":{"streetAddress":"1 Hub Rd","city":"Washington","state":"DC","ZIPCode":"20001"},` +
		`"packageDescription":{"mailClass":"USPS_GROUND_ADVANTAGE","weight":3.3},"customerReference":[{"referenceNumber":"` + reference + `"}]}`
}

// 连接器的会话是「凭据换令牌 → 付款授权 → 业务口」：凭据不对、没带令牌、没带付款授权，各在自己那一步被挡下。
func TestThePeerAdmitsOnlyTheSessionItIssued(t *testing.T) {
	handler := newPeer("SYN-CLIENT", "SYN-SECRET", time.Now).handler()
	if got := call(t, handler, http.MethodPost, "/oauth2/v3/token", `{"grant_type":"client_credentials","client_id":"SYN-CLIENT","client_secret":"wrong"}`, nil); got.status != http.StatusUnauthorized {
		t.Fatalf("凭据不对应答 401，实得 %d", got.status)
	}
	token := call(t, handler, http.MethodPost, "/oauth2/v3/token", `{"grant_type":"client_credentials","client_id":"SYN-CLIENT","client_secret":"SYN-SECRET"}`, nil)
	if token.status != http.StatusOK || token.body["access_token"] != accessToken {
		t.Fatalf("换令牌：%+v", token)
	}
	if got := call(t, handler, http.MethodPost, "/labels/v3/label", labelPayload("SYN-REF-1"), nil); got.status != http.StatusUnauthorized {
		t.Fatalf("没带令牌应答 401，实得 %d", got.status)
	}
	bearer := map[string]string{"Authorization": "Bearer " + accessToken}
	if got := call(t, handler, http.MethodPost, "/labels/v3/label", labelPayload("SYN-REF-1"), bearer); got.status != http.StatusUnauthorized {
		t.Fatalf("没带付款授权应答 401，实得 %d", got.status)
	}
	roles := `{"roles":[{"roleName":"PAYER","CRID":"SYN-CRID","MID":"SYN-MID","accountType":"EPS","accountNumber":"SYN-ACCT"}]}`
	if got := call(t, handler, http.MethodPost, "/payments/v3/payment-authorization", roles, bearer); got.status != http.StatusOK || got.body["paymentAuthorizationToken"] != paymentToken {
		t.Fatalf("付款授权：%+v", got)
	}
	if got := call(t, handler, http.MethodPost, "/payments/v3/payment-authorization", `{"roles":[{"roleName":"PAYER","CRID":"SYN-CRID"}]}`, bearer); got.status != http.StatusBadRequest {
		t.Fatalf("角色缺格应答 400，实得 %d", got.status)
	}
}

// 一张面单从买到上清单到作废：每买一次给一个新的跟踪号，同一个参考号再买也是；面单文件是一页结构自洽的 PDF；清单只收
// 本对端发过、没作废的号；轨迹随买面单与上清单各多一条事件；作废过的号不能再作废，也上不了清单。
func TestALabelIsIssuedManifestedTrackedAndVoided(t *testing.T) {
	at := time.Date(2026, 12, 2, 9, 0, 0, 0, time.UTC)
	peer := newPeer("SYN-CLIENT", "SYN-SECRET", func() time.Time { return at })
	handler := peer.handler()
	session := map[string]string{"Authorization": "Bearer " + accessToken, "X-Payment-Authorization-Token": paymentToken}

	bought := call(t, handler, http.MethodPost, "/labels/v3/label", labelPayload("SYN-REF-1"), session)
	number, _ := bought.body["labelMetadata"].(map[string]any)["trackingNumber"].(string)
	if bought.status != http.StatusOK || len(number) != 22 || !strings.HasPrefix(number, "94001") {
		t.Fatalf("买面单：%+v", bought)
	}
	image, err := base64.StdEncoding.DecodeString(bought.body["labelImage"].(string))
	if err != nil || !bytes.HasPrefix(image, []byte("%PDF-1.4")) || !bytes.Contains(image, []byte("SYNTHETIC")) || !bytes.HasSuffix(image, []byte("%%EOF\n")) {
		t.Fatalf("面单文件不是那页合成 PDF：%q", image)
	}
	assertPDFIsConsistent(t, image)
	again := call(t, handler, http.MethodPost, "/labels/v3/label", labelPayload("SYN-REF-1"), session)
	againNumber, _ := again.body["labelMetadata"].(map[string]any)["trackingNumber"].(string)
	other := call(t, handler, http.MethodPost, "/labels/v3/label", labelPayload("SYN-REF-2"), session)
	otherNumber, _ := other.body["labelMetadata"].(map[string]any)["trackingNumber"].(string)
	if len(againNumber) != 22 || againNumber == number || otherNumber == number || otherNumber == againNumber {
		t.Fatalf("每买一次都该是一张新面单、一个新号：%s %s %s", number, againNumber, otherNumber)
	}
	if got := call(t, handler, http.MethodPost, "/labels/v3/label", `{"toAddress":{"city":"Woburn"}}`, session); got.status != http.StatusBadRequest {
		t.Fatalf("地址缺格应答 400，实得 %d", got.status)
	}

	events := func(number string) []any {
		got := call(t, handler, http.MethodGet, "/tracking/v3/tracking/"+number+"?expand=DETAIL", "", session)
		if got.status != http.StatusOK {
			t.Fatalf("查轨迹 %s：%+v", number, got)
		}
		return got.body["trackingEvents"].([]any)
	}
	if created := events(number); len(created) != 1 || created[0].(map[string]any)["eventCode"] != "GX" || created[0].(map[string]any)["GMTTimestamp"] != "2026-12-02T09:00:00Z" {
		t.Fatalf("刚买的面单只有「面单已建」一条：%+v", created)
	}
	if got := call(t, handler, http.MethodGet, "/tracking/v3/tracking/9400100000000000000000", "", session); got.status != http.StatusNotFound {
		t.Fatalf("没发过的号应答 404，实得 %d", got.status)
	}

	at = at.Add(time.Hour)
	form := func(numbers ...string) answer {
		encoded, _ := json.Marshal(map[string]any{"mailingDate": "2026-12-02", "shipment": map[string]any{"trackingNumbers": numbers}})
		return call(t, handler, http.MethodPost, "/scan-forms/v3/scan-form", string(encoded), session)
	}
	manifested := form(number, otherNumber)
	manifestNumber, _ := manifested.body["SCANFormMetadata"].(map[string]any)["manifestNumber"].(string)
	if manifested.status != http.StatusOK || len(manifestNumber) != 22 || manifested.body["SCANFormImage"] == "" {
		t.Fatalf("出清单：%+v", manifested)
	}
	if got := form(number, "9400100000000000000000"); got.status != http.StatusBadRequest {
		t.Fatalf("清单里有没发过的号应答 400，实得 %d", got.status)
	}
	if listed := events(number); len(listed) != 2 || listed[0].(map[string]any)["eventCode"] != "MA" || listed[0].(map[string]any)["GMTTimestamp"] != "2026-12-02T10:00:00Z" {
		t.Fatalf("上过清单之后多一条「已收到清单」，新的在前：%+v", listed)
	}

	if got := call(t, handler, http.MethodDelete, "/labels/v3/label/"+number, "", session); got.status != http.StatusOK {
		t.Fatalf("作废：%+v", got)
	}
	if got := call(t, handler, http.MethodDelete, "/labels/v3/label/"+number, "", session); got.status != http.StatusBadRequest {
		t.Fatalf("作废过的号再作废应答 400，实得 %d", got.status)
	}
	if got := call(t, handler, http.MethodDelete, "/labels/v3/label/9400100000000000000000", "", session); got.status != http.StatusNotFound {
		t.Fatalf("作废没发过的号应答 404，实得 %d", got.status)
	}
	if got := form(number); got.status != http.StatusBadRequest {
		t.Fatalf("作废过的号上不了清单，实得 %d", got.status)
	}
}

// assertPDFIsConsistent 核 PDF 的结构自己对得上：startxref 指着交叉引用表，表里每个对象的偏移上真是那个对象，内容流的
// /Length 等于流的字节数；每一行字按 Helvetica 最宽的字宽估也排在页宽之内。
func assertPDFIsConsistent(t *testing.T, pdf []byte) {
	t.Helper()
	text := string(pdf)
	var xref int
	if _, err := fmt.Sscanf(text[strings.LastIndex(text, "startxref\n")+len("startxref\n"):], "%d", &xref); err != nil || !strings.HasPrefix(text[xref:], "xref\n") {
		t.Fatalf("startxref 没指着交叉引用表：%d %v", xref, err)
	}
	entries := strings.Split(text[xref:], "\n")[3:]
	for index := 0; index < 5; index++ {
		var offset int
		if _, err := fmt.Sscanf(entries[index], "%d", &offset); err != nil || !strings.HasPrefix(text[offset:], fmt.Sprintf("%d 0 obj\n", index+1)) {
			t.Fatalf("对象 %d 的偏移不对：%q %v", index+1, entries[index], err)
		}
	}
	var length int
	stream := text[strings.Index(text, "stream\n")+len("stream\n") : strings.Index(text, "\nendstream")]
	if _, err := fmt.Sscanf(text[strings.Index(text, "/Length ")+len("/Length "):], "%d", &length); err != nil || length != len(stream) {
		t.Fatalf("/Length = %d，流有 %d 字节（%v）", length, len(stream), err)
	}
	for _, line := range strings.Split(stream, "\n") {
		if shown, isText := strings.CutSuffix(line, ") Tj T*"); isText {
			// 11 磅 Helvetica 最宽的字约 0.72 em；页宽 288 磅、起笔 24。
			if width := float64(len(shown)-1) * 11 * 0.72; 24+width > 288 {
				t.Fatalf("这一行排不进页宽：%q（约 %.0f 磅）", shown, width)
			}
		}
	}
}
