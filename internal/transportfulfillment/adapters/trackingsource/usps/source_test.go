package usps_test

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/outbound"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/trackingsource/usps"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// 本文件对着一只照 USPS APIs v3 公开形状写的合成对端证这只适配器：事件怎么包成素材、哪一种答复落哪一格（证据层级 S）。
// 它不证 USPS 真实环境的字段细节——那要租户自己的账号，属实例半边。

const syntheticTracking = "9400100000000000000001"

// fakeUSPS 是合成对端：令牌口与轨迹口。
type fakeUSPS struct {
	trackingStatus int
	trackingBody   string
	tokenCalls     atomic.Int32
	trackingCalls  atomic.Int32
	askedPath      string
	askedQuery     string
}

const syntheticTrackingBody = `{"trackingNumber":"9400100000000000000001","trackingEvents":[
 {"eventType":"Delivered, In/At Mailbox","eventCode":"01","eventTimestamp":"2026-12-01T14:05:00","GMTTimestamp":"2026-12-01T20:05:00Z","eventZIP":"73301","eventCity":"AUSTIN","eventState":"TX"},
 {"eventType":"Arrived at Post Office","eventCode":"07","eventTimestamp":"2026-12-01T06:10:00","GMTTimestamp":"2026-12-01T12:10:00","eventZIP":"73301"},
 {"eventType":"Shipping Label Created, USPS Awaiting Item","eventCode":"GX","eventTimestamp":"2026-11-29T09:00:00Z","eventZIP":"90745"},
 {"eventType":"In Transit to Next Facility","eventTimestamp":"2026-11-30T09:00:00","GMTTimestamp":"2026-11-30T15:00:00Z"}
]}`

func (fake *fakeUSPS) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /oauth2/v3/token", func(w http.ResponseWriter, _ *http.Request) {
		fake.tokenCalls.Add(1)
		_, _ = w.Write([]byte(`{"access_token":"SYN-TOKEN","expires_in":3600}`))
	})
	mux.HandleFunc("GET /tracking/v3/tracking/{number}", func(w http.ResponseWriter, r *http.Request) {
		fake.trackingCalls.Add(1)
		fake.askedPath, fake.askedQuery = r.PathValue("number"), r.URL.RawQuery
		if r.Header.Get("Authorization") != "Bearer SYN-TOKEN" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		status := fake.trackingStatus
		if status == 0 {
			status = http.StatusOK
		}
		w.WriteHeader(status)
		switch {
		case fake.trackingBody != "":
			_, _ = w.Write([]byte(fake.trackingBody))
		case status == http.StatusOK:
			_, _ = w.Write([]byte(syntheticTrackingBody))
		}
	})
	return mux
}

var trackingReceivedAt = time.Date(2026, 12, 2, 9, 0, 0, 0, time.UTC)

func newSource(credential string) *usps.Source {
	return usps.New(nil, func(name string) string {
		if name == "IDP_PARCEL_TRACKING_SYN_TENANT_01__USPS" {
			return credential
		}
		return ""
	}, func() time.Time { return trackingReceivedAt })
}

func pullRequest(t *testing.T, endpoint string) ports.TrackingPullRequest {
	t.Helper()
	timeout, _ := outbound.NewCallTimeout(5 * time.Second)
	configuration, err := outbound.NewChannelConfiguration(endpoint, "IDP_PARCEL_TRACKING_SYN_TENANT_01__USPS", timeout)
	if err != nil {
		t.Fatal(err)
	}
	tenant, _ := domain.NewTenantID("SYN-TENANT-01")
	return ports.TrackingPullRequest{
		Tenant: tenant, Source: "SYN-USPS", Configuration: configuration,
		Subjects: []ports.TrackingSubject{{Tenant: tenant, CredentialReference: syntheticTracking, CarrierReference: "SYN-PARTY-USPS"}},
	}
}

// Covers: 受理那一格——按跟踪号问一次（带 expand=DETAIL）；每条事件包成一条素材：状态词取事件码、没有码取事件类型，原样
// 不解释；发生时间只取 GMT 时间戳（没写时区按 UTC 读），没有它即「源没给」，事件时间不顶替；接到的时刻由本仓铸；源事件
// 标识由跟踪号、时间戳、状态词、邮编拼成，同一份答复再问一遍标识不变；不分页。
func TestUSPSEventsBecomeMaterialsWithSourceGivenTimesAndStableEventIdentities(t *testing.T) {
	fake := &fakeUSPS{}
	server := httptest.NewServer(fake.handler())
	defer server.Close()
	source := newSource("SYN-CLIENT:SYN-SECRET")

	answer, err := source.Pull(context.Background(), pullRequest(t, server.URL))
	if err != nil {
		t.Fatal(err)
	}
	if answer.Support != ports.TrackingPullOffered || answer.Outcome.Disposition() != outbound.Accepted || answer.NextCursor != "" {
		t.Fatalf("answer = %s / %s / cursor %q", answer.Support, answer.Outcome.Disposition(), answer.NextCursor)
	}
	if fake.askedPath != syntheticTracking || fake.askedQuery != "expand=DETAIL" {
		t.Fatalf("问的是 %s?%s", fake.askedPath, fake.askedQuery)
	}
	if len(answer.Materials) != 4 {
		t.Fatalf("素材 %d 条，want 4", len(answer.Materials))
	}
	delivered, arrived, created, transit := answer.Materials[0], answer.Materials[1], answer.Materials[2], answer.Materials[3]
	if delivered.StatusReference != "01" || !delivered.OccurredAt.Given || !delivered.OccurredAt.At.Equal(time.Date(2026, 12, 1, 20, 5, 0, 0, time.UTC)) ||
		delivered.SourceEventID != syntheticTracking+"|2026-12-01T20:05:00Z|01|73301" {
		t.Fatalf("妥投那一条 = %+v", delivered)
	}
	if !arrived.OccurredAt.Given || !arrived.OccurredAt.At.Equal(time.Date(2026, 12, 1, 12, 10, 0, 0, time.UTC)) {
		t.Fatalf("GMT 时间戳没写时区的那一条该按 UTC 读：%+v", arrived.OccurredAt)
	}
	if created.OccurredAt.Given {
		t.Fatalf("没有 GMT 时间戳的那一条不该给出发生时间——事件时间是当地时间，带着 Z 也不算：%+v", created.OccurredAt)
	}
	if transit.StatusReference != "In Transit to Next Facility" {
		t.Fatalf("没有事件码的那一条状态词 = %q，want 事件类型原样", transit.StatusReference)
	}
	for index, material := range answer.Materials {
		if material.Source != "SYN-USPS" || material.Subject.CredentialReference != syntheticTracking || material.Subject.Tenant.String() != "SYN-TENANT-01" ||
			!material.ReceivedAt.Equal(trackingReceivedAt) || material.PayloadDigest == "" || len(material.Payload) == 0 ||
			material.EnteredBy != "" || material.CorrectionOf != "" {
			t.Fatalf("素材 %d = %+v", index, material)
		}
	}

	again, err := source.Pull(context.Background(), pullRequest(t, server.URL))
	if err != nil || len(again.Materials) != 4 {
		t.Fatalf("再问一遍：%v / %d 条", err, len(again.Materials))
	}
	for index := range again.Materials {
		if again.Materials[index].SourceEventID != answer.Materials[index].SourceEventID || again.Materials[index].PayloadDigest != answer.Materials[index].PayloadDigest {
			t.Fatalf("同一条事件再问一遍，标识或摘要变了：%d", index)
		}
	}
	if fake.tokenCalls.Load() != 1 {
		t.Fatalf("两次问取了 %d 次令牌，want 1", fake.tokenCalls.Load())
	}
}

// Covers: 处置判定——还没有任何扫描时对端答 4xx 是拒绝（正常的一格，带原因、没有素材）；5xx 与读不出来的 2xx 说不清；
// 令牌被挡回是请求没发出去；连接建立不了是实据；配置为零值即未配置、一次调用都不发。
func TestUSPSTrackingDispositionsFollowWhatThePeerAnswered(t *testing.T) {
	cases := []struct {
		name        string
		fake        *fakeUSPS
		disposition outbound.Disposition
	}{
		{"no scans yet", &fakeUSPS{trackingStatus: 404, trackingBody: `{"error":{"code":"404","message":"tracking number not found"}}`}, outbound.Rejected},
		{"rate limited", &fakeUSPS{trackingStatus: 429}, outbound.Rejected},
		{"server error", &fakeUSPS{trackingStatus: 503}, outbound.AnswerUndetermined},
		{"unreadable 2xx", &fakeUSPS{trackingBody: `not json`}, outbound.AnswerUndetermined},
		{"forbidden", &fakeUSPS{trackingStatus: 403}, outbound.ProvenNotAccepted},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			server := httptest.NewServer(testCase.fake.handler())
			defer server.Close()
			answer, err := newSource("SYN-CLIENT:SYN-SECRET").Pull(context.Background(), pullRequest(t, server.URL))
			if err != nil {
				t.Fatal(err)
			}
			if answer.Support != ports.TrackingPullOffered || answer.Outcome.Disposition() != testCase.disposition || len(answer.Materials) != 0 {
				t.Fatalf("disposition = %s materials = %d, want %s / 0", answer.Outcome.Disposition(), len(answer.Materials), testCase.disposition)
			}
		})
	}

	closed := httptest.NewServer(http.NotFoundHandler())
	address := closed.URL
	closed.Close()
	answer, err := newSource("SYN-CLIENT:SYN-SECRET").Pull(context.Background(), pullRequest(t, address))
	if err != nil || answer.Outcome.Disposition() != outbound.ProvenNotAccepted {
		t.Fatalf("连不上：%s %v", answer.Outcome.Disposition(), err)
	}

	fake := &fakeUSPS{}
	live := httptest.NewServer(fake.handler())
	defer live.Close()
	unconfigured := pullRequest(t, live.URL)
	unconfigured.Configuration = outbound.ChannelConfiguration{}
	answer, err = newSource("SYN-CLIENT:SYN-SECRET").Pull(context.Background(), unconfigured)
	if err != nil || answer.Outcome.Disposition() != outbound.NotConfigured || fake.tokenCalls.Load() != 0 {
		t.Fatalf("未配置：%s %v（令牌口被调 %d 次）", answer.Outcome.Disposition(), err, fake.tokenCalls.Load())
	}
}

// Covers: 发起之前的自查——凭据变量在运行环境里没有值（或不是 clientId:clientSecret）列为缺口；带着这样的配置硬问，答的是
// 请求没发出去，轨迹口一次都没被调。
func TestUSPSTrackingListsAMissingCredentialBeforeAnyCall(t *testing.T) {
	fake := &fakeUSPS{}
	server := httptest.NewServer(fake.handler())
	defer server.Close()
	request := pullRequest(t, server.URL)

	if missing := newSource("SYN-CLIENT:SYN-SECRET").MissingConfiguration(request); len(missing) != 0 {
		t.Fatalf("配齐的源列出了缺口：%v", missing)
	}
	for _, credential := range []string{"", "SYN-CLIENT", ":SYN-SECRET"} {
		source := newSource(credential)
		if missing := source.MissingConfiguration(request); len(missing) != 1 || missing[0] != "credential variable IDP_PARCEL_TRACKING_SYN_TENANT_01__USPS" {
			t.Fatalf("凭据 %q：missing = %v", credential, missing)
		}
		answer, err := source.Pull(context.Background(), request)
		if err != nil || answer.Outcome.Disposition() != outbound.ProvenNotAccepted {
			t.Fatalf("凭据 %q 硬问：%s %v", credential, answer.Outcome.Disposition(), err)
		}
	}
	if fake.trackingCalls.Load() != 0 || fake.tokenCalls.Load() != 0 {
		t.Fatalf("没有凭据却调了对端：令牌 %d 次、轨迹 %d 次", fake.tokenCalls.Load(), fake.trackingCalls.Load())
	}
}
