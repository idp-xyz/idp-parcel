package usps_test

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/channel/usps"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/outbound"
)

// 本文件对着一只照 USPS APIs v3 公开形状写的合成对端证处置判定（证据层级 S）。它证的是「哪一种答复落哪一格」，不证 USPS
// 真实沙箱的字段细节——那要租户的 CRID 与账号，属实例半边。

// fakeUSPS 是合成对端：三个口各可配一种答法。
type fakeUSPS struct {
	tokenStatus   int
	paymentStatus int
	labelStatus   int
	labelBody     string
	labelCalls    atomic.Int32
	tokenCalls    atomic.Int32
	lastLabel     map[string]any
}

func (fake *fakeUSPS) handler(t *testing.T) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /oauth2/v3/token", func(w http.ResponseWriter, r *http.Request) {
		fake.tokenCalls.Add(1)
		var body map[string]string
		_ = json.NewDecoder(r.Body).Decode(&body)
		if body["grant_type"] != "client_credentials" || body["client_id"] != "SYN-CLIENT" || body["client_secret"] != "SYN-SECRET" {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"error":{"code":"401","message":"bad client"}}`))
			return
		}
		if fake.tokenStatus != 0 && fake.tokenStatus != 200 {
			w.WriteHeader(fake.tokenStatus)
			_, _ = w.Write([]byte(`{"error":{"code":"x","message":"token refused"}}`))
			return
		}
		_, _ = w.Write([]byte(`{"access_token":"SYN-TOKEN","expires_in":3600}`))
	})
	mux.HandleFunc("POST /payments/v3/payment-authorization", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer SYN-TOKEN" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		if fake.paymentStatus != 0 && fake.paymentStatus != 200 {
			w.WriteHeader(fake.paymentStatus)
			_, _ = w.Write([]byte(`{"error":{"code":"x","message":"no such account"}}`))
			return
		}
		_, _ = w.Write([]byte(`{"paymentAuthorizationToken":"SYN-PAY"}`))
	})
	mux.HandleFunc("POST /labels/v3/label", func(w http.ResponseWriter, r *http.Request) {
		fake.labelCalls.Add(1)
		if r.Header.Get("Authorization") != "Bearer SYN-TOKEN" || r.Header.Get("X-Payment-Authorization-Token") != "SYN-PAY" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		_ = json.NewDecoder(r.Body).Decode(&fake.lastLabel)
		status := fake.labelStatus
		if status == 0 {
			status = 200
		}
		w.WriteHeader(status)
		if fake.labelBody != "" {
			_, _ = w.Write([]byte(fake.labelBody))
			return
		}
		if status == 200 {
			image := base64.StdEncoding.EncodeToString([]byte("%PDF-1.4 synthetic usps label"))
			_, _ = w.Write([]byte(`{"labelMetadata":{"trackingNumber":"9400100000000000000001"},"labelImage":"` + image + `"}`))
		}
	})
	mux.HandleFunc("DELETE /labels/v3/label/{tracking}", func(w http.ResponseWriter, r *http.Request) {
		if r.PathValue("tracking") == "9400100000000000000001" {
			w.WriteHeader(http.StatusOK)
			return
		}
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte(`{"error":{"code":"404","message":"not found"}}`))
	})
	return mux
}

func requestAgainst(t *testing.T, endpoint string, settings map[string]string) ports.LabelChannelRequest {
	t.Helper()
	timeout, _ := outbound.NewCallTimeout(5 * time.Second)
	configuration, err := outbound.NewChannelConfiguration(endpoint, "IDP_PARCEL_LABEL_USPS_SYN", timeout)
	if err != nil {
		t.Fatal(err)
	}
	tenant, _ := domain.NewTenantID("SYN-TENANT-01")
	transaction, _ := domain.NewLabelTransactionID("SYN-LT-1")
	parcel, _ := domain.NewDeclaredParcelID("SYN-PARCEL-1")
	if settings == nil {
		settings = map[string]string{
			usps.SettingMailClass: "USPS_GROUND_ADVANTAGE", usps.SettingRateIndicator: "SP", usps.SettingProcessingCategory: "MACHINABLE",
			usps.SettingCRID: "SYN-CRID", usps.SettingMID: "SYN-MID", usps.SettingAccountType: "EPS", usps.SettingAccountNumber: "SYN-ACCT",
		}
	}
	return ports.LabelChannelRequest{
		Tenant: tenant, TransactionID: transaction, CoveredParcels: []domain.DeclaredParcelID{parcel}, Configuration: configuration, Settings: settings,
		Content: ports.LabelRequestContent{
			Shipper:   ports.LabelPartyContent{Name: "SYN Hub", Company: "SYN Logistics", Street1: "1 Hub Rd", City: "Carson", Region: "CA", PostalCode: "90745", Country: "US"},
			Recipient: ports.LabelPartyContent{Name: "SYN Recipient", Street1: "2 Analytical Ave", City: "Austin", Region: "TX", PostalCode: "73301-0001", Country: "US", Phone: "5125550100"},
			Parcels:   []ports.LabelParcelContent{{Parcel: parcel, WeightValue: "0.5", WeightUnit: "KG", Length: "20", Width: "15", Height: "10", DimensionUnit: "CM", CustomerReference: "CUST-1"}},
		},
	}
}

func getenv(name string) string {
	if name == "IDP_PARCEL_LABEL_USPS_SYN" {
		return "SYN-CLIENT:SYN-SECRET"
	}
	return ""
}

func newGateway() *usps.Gateway {
	return usps.New(nil, getenv, func() time.Time { return time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC) })
}

// Covers: 受理那一格——令牌、付款授权、面单三步照 v3 的形走完；跟踪号成逐件结果的面单号；面单字节随提交交回、摘要算好；
// 重量与尺寸换成磅与英寸、ZIP+4 拆开、姓名拆成 first / last。
func TestUSPSAcceptedLabelReturnsTrackingNumberAndDocument(t *testing.T) {
	fake := &fakeUSPS{}
	server := httptest.NewServer(fake.handler(t))
	defer server.Close()

	answer, err := newGateway().SubmitLabelRequest(context.Background(), requestAgainst(t, server.URL, nil))
	if err != nil {
		t.Fatal(err)
	}
	if answer.Outcome.Disposition() != outbound.Accepted {
		t.Fatalf("disposition = %s, want ACCEPTED (%s)", answer.Outcome.Disposition(), answer.Outcome.Evidence())
	}
	if len(answer.ParcelOutcomes) != 1 || !answer.ParcelOutcomes[0].Accepted || answer.ParcelOutcomes[0].Identifier != "9400100000000000000001" {
		t.Fatalf("parcel outcomes = %+v", answer.ParcelOutcomes)
	}
	if len(answer.Documents) != 1 || answer.Documents[0].Format != "PDF" || answer.Documents[0].Role != "LABEL" || string(answer.Documents[0].Content) != "%PDF-1.4 synthetic usps label" {
		t.Fatalf("documents = %+v", answer.Documents)
	}
	expected, _ := domain.DigestLabelDocumentBody([]byte("%PDF-1.4 synthetic usps label"))
	if answer.Documents[0].Digest != expected.String() || answer.DocumentAvailability != ports.LabelDocumentsReturnedWithSubmission {
		t.Fatalf("digest = %s availability = %s", answer.Documents[0].Digest, answer.DocumentAvailability)
	}

	to := fake.lastLabel["toAddress"].(map[string]any)
	if to["firstName"] != "SYN" || to["lastName"] != "Recipient" || to["ZIPCode"] != "73301" || to["ZIPPlus4"] != "0001" || to["state"] != "TX" {
		t.Fatalf("toAddress = %v", to)
	}
	description := fake.lastLabel["packageDescription"].(map[string]any)
	if description["weightUOM"] != "lb" || description["weight"].(float64) != 1.102 || description["dimensionsUOM"] != "in" || description["length"].(float64) != 7.874 {
		t.Fatalf("packageDescription = %v", description)
	}
	if description["mailClass"] != "USPS_GROUND_ADVANTAGE" || description["mailingDate"] != "2026-12-01" {
		t.Fatalf("packageDescription = %v", description)
	}
}

// Covers: 处置判定的三格——对端 4xx 是读过请求后的拒绝（带原因）；5xx 说不清；凭据被挡在令牌那一步时面单请求没发出去，
// `确证未受理`且面单口零次调用。
func TestUSPSDispositionsFollowWhetherTheLabelRequestWasSent(t *testing.T) {
	cases := []struct {
		name        string
		fake        *fakeUSPS
		disposition outbound.Disposition
		labelCalls  int32
	}{
		{"label rejected", &fakeUSPS{labelStatus: 400, labelBody: `{"error":{"code":"400","message":"invalid ZIP"}}`}, outbound.Rejected, 1},
		{"label undetermined", &fakeUSPS{labelStatus: 503}, outbound.AnswerUndetermined, 1},
		{"label 2xx without tracking", &fakeUSPS{labelStatus: 200, labelBody: `{"labelMetadata":{}}`}, outbound.AnswerUndetermined, 1},
		{"token refused", &fakeUSPS{tokenStatus: 500}, outbound.ProvenNotAccepted, 0},
		{"payment refused", &fakeUSPS{paymentStatus: 400}, outbound.ProvenNotAccepted, 0},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			server := httptest.NewServer(testCase.fake.handler(t))
			defer server.Close()
			answer, err := newGateway().SubmitLabelRequest(context.Background(), requestAgainst(t, server.URL, nil))
			if err != nil {
				t.Fatal(err)
			}
			if answer.Outcome.Disposition() != testCase.disposition {
				t.Fatalf("disposition = %s, want %s (%s)", answer.Outcome.Disposition(), testCase.disposition, answer.Outcome.Evidence())
			}
			if testCase.fake.labelCalls.Load() != testCase.labelCalls {
				t.Fatalf("label calls = %d, want %d", testCase.fake.labelCalls.Load(), testCase.labelCalls)
			}
			if testCase.disposition == outbound.Rejected && answer.ParcelOutcomes[0].ReasonReference != "HTTP 400: 400 invalid ZIP" {
				t.Fatalf("reason = %q", answer.ParcelOutcomes[0].ReasonReference)
			}
		})
	}
}

// Covers: 没发出去的两种——连接建立不了是实据；配置缺键在发起之前就答，连令牌都不去取。
func TestUSPSNothingSentIsProvenNotAccepted(t *testing.T) {
	server := httptest.NewServer(http.NotFoundHandler())
	address := server.URL
	server.Close()
	answer, err := newGateway().SubmitLabelRequest(context.Background(), requestAgainst(t, address, nil))
	if err != nil {
		t.Fatal(err)
	}
	if answer.Outcome.Disposition() != outbound.ProvenNotAccepted {
		t.Fatalf("closed port: disposition = %s, want PROVEN_NOT_ACCEPTED", answer.Outcome.Disposition())
	}

	fake := &fakeUSPS{}
	live := httptest.NewServer(fake.handler(t))
	defer live.Close()
	missing := requestAgainst(t, live.URL, map[string]string{usps.SettingMailClass: "USPS_GROUND_ADVANTAGE"})
	answer, err = newGateway().SubmitLabelRequest(context.Background(), missing)
	if err != nil {
		t.Fatal(err)
	}
	if answer.Outcome.Disposition() != outbound.ProvenNotAccepted || fake.labelCalls.Load() != 0 {
		t.Fatalf("missing settings: disposition = %s calls = %d", answer.Outcome.Disposition(), fake.labelCalls.Load())
	}

	unconfigured := requestAgainst(t, live.URL, nil)
	unconfigured.Configuration = outbound.ChannelConfiguration{}
	answer, err = newGateway().SubmitLabelRequest(context.Background(), unconfigured)
	if err != nil || answer.Outcome.Disposition() != outbound.NotConfigured {
		t.Fatalf("unconfigured: %s %v", answer.Outcome.Disposition(), err)
	}
}

// Covers: OAuth 令牌按（凭据变量，端点地址）缓存——同一地址上第二笔不再取令牌，换一个地址不带着头一份令牌过去；对端在买面单
// 那一步答 401 时丢掉缓存的那一份，下一笔重新取，不至于到期之前每一笔都失败。
func TestUSPSCachesTheTokenPerEndpointAndForgetsItOnUnauthorized(t *testing.T) {
	fake := &fakeUSPS{}
	server := httptest.NewServer(fake.handler(t))
	defer server.Close()
	gateway := newGateway()
	submit := func(endpoint string, want outbound.Disposition) {
		t.Helper()
		answer, err := gateway.SubmitLabelRequest(context.Background(), requestAgainst(t, endpoint, nil))
		if err != nil || answer.Outcome.Disposition() != want {
			t.Fatalf("disposition = %s err = %v, want %s", answer.Outcome.Disposition(), err, want)
		}
	}

	submit(server.URL, outbound.Accepted)
	submit(server.URL, outbound.Accepted)
	if fake.tokenCalls.Load() != 1 {
		t.Fatalf("同一地址两笔取了 %d 次令牌，want 1", fake.tokenCalls.Load())
	}

	other := &fakeUSPS{}
	elsewhere := httptest.NewServer(other.handler(t))
	defer elsewhere.Close()
	submit(elsewhere.URL, outbound.Accepted)
	if other.tokenCalls.Load() != 1 {
		t.Fatalf("换了地址没有重新取令牌（取了 %d 次）", other.tokenCalls.Load())
	}

	fake.labelStatus = http.StatusUnauthorized
	submit(server.URL, outbound.ProvenNotAccepted)
	fake.labelStatus = http.StatusOK
	submit(server.URL, outbound.Accepted)
	if fake.tokenCalls.Load() != 2 {
		t.Fatalf("对端答 401 之后取了 %d 次令牌，want 2（丢掉旧的、重新取一次）", fake.tokenCalls.Load())
	}
}

// Covers: 发起之前的自查——配齐时不列任何缺口；凭据变量在运行环境里没有值、必填的固定取值没登，逐项列出来，且不发起调用。
func TestUSPSListsWhatIsMissingBeforeAnyCall(t *testing.T) {
	fake := &fakeUSPS{}
	server := httptest.NewServer(fake.handler(t))
	defer server.Close()

	if missing := newGateway().MissingConfiguration(requestAgainst(t, server.URL, nil)); len(missing) != 0 {
		t.Fatalf("配齐的端点列出了缺口：%v", missing)
	}
	unset := usps.New(nil, func(string) string { return "" }, nil)
	missing := unset.MissingConfiguration(requestAgainst(t, server.URL, map[string]string{usps.SettingMailClass: "USPS_GROUND_ADVANTAGE", usps.SettingCRID: "SYN-CRID"}))
	want := []string{
		"credential variable IDP_PARCEL_LABEL_USPS_SYN", "setting MID", "setting accountType", "setting accountNumber", "setting rateIndicator", "setting processingCategory",
	}
	if len(missing) != len(want) {
		t.Fatalf("missing = %v, want %v", missing, want)
	}
	for index := range want {
		if missing[index] != want[index] {
			t.Fatalf("missing = %v, want %v", missing, want)
		}
	}
	if fake.labelCalls.Load() != 0 {
		t.Fatal("自查发起了调用")
	}
}

// Covers: 查询口如实答「该源无查询口」；作废按跟踪号走 DELETE，对端说没有这张是拒绝。
func TestUSPSQueryIsNotOfferedAndVoidFollowsTheTrackingNumber(t *testing.T) {
	fake := &fakeUSPS{}
	server := httptest.NewServer(fake.handler(t))
	defer server.Close()
	gateway := newGateway()
	request := requestAgainst(t, server.URL, nil)

	query, err := gateway.QuerySubmission(context.Background(), request)
	if err != nil || query.Support != ports.LabelChannelQueryNotOfferedByChannel {
		t.Fatalf("query = %+v %v", query, err)
	}
	voided, err := gateway.VoidLabel(context.Background(), request, "9400100000000000000001")
	if err != nil || voided.Disposition() != outbound.Accepted {
		t.Fatalf("void = %s %v", voided.Disposition(), err)
	}
	unknown, err := gateway.VoidLabel(context.Background(), request, "0000")
	if err != nil || unknown.Disposition() != outbound.Rejected {
		t.Fatalf("void unknown = %s %v", unknown.Disposition(), err)
	}
}

// Covers: 面单上的交寄日期按渠道端点登的时区取当地的今天——UTC 十二月一日凌晨三点在洛杉矶还是十一月三十日；没登按 UTC；
// 登了而认不出的时区在发起之前就列为缺口，硬发也装不出请求、面单口零次调用。
func TestUSPSMailingDateFollowsTheRegisteredTimeZone(t *testing.T) {
	fake := &fakeUSPS{}
	server := httptest.NewServer(fake.handler(t))
	defer server.Close()
	gateway := usps.New(nil, getenv, func() time.Time { return time.Date(2026, 12, 1, 3, 0, 0, 0, time.UTC) })
	settingsWith := func(zone string) map[string]string {
		settings := requestAgainst(t, server.URL, nil).Settings
		if zone != "" {
			settings[usps.SettingMailingTimeZone] = zone
		}
		return settings
	}

	for zone, want := range map[string]string{"America/Los_Angeles": "2026-11-30", "": "2026-12-01"} {
		request := requestAgainst(t, server.URL, settingsWith(zone))
		if missing := gateway.MissingConfiguration(request); len(missing) != 0 {
			t.Fatalf("时区 %q 的缺口 = %v", zone, missing)
		}
		if _, err := gateway.SubmitLabelRequest(context.Background(), request); err != nil {
			t.Fatal(err)
		}
		if got := fake.lastLabel["packageDescription"].(map[string]any)["mailingDate"]; got != want {
			t.Fatalf("时区 %q 的交寄日期 = %v, want %s", zone, got, want)
		}
	}

	calls := fake.labelCalls.Load()
	unknown := requestAgainst(t, server.URL, settingsWith("SYN/Nowhere"))
	missing := gateway.MissingConfiguration(unknown)
	if len(missing) != 1 || missing[0] != "setting mailingTimeZone (not a known time zone)" {
		t.Fatalf("认不出的时区的缺口 = %v", missing)
	}
	answer, err := gateway.SubmitLabelRequest(context.Background(), unknown)
	if err != nil {
		t.Fatal(err)
	}
	if answer.Outcome.Disposition() != outbound.Rejected || fake.labelCalls.Load() != calls {
		t.Fatalf("认不出的时区：disposition = %s，面单口多调了 %d 次", answer.Outcome.Disposition(), fake.labelCalls.Load()-calls)
	}
}
