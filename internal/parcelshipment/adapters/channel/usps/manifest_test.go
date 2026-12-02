package usps_test

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/channel/usps"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/outbound"
)

// 本文件对着一只照 USPS APIs v3 公开形状写的合成 SCAN form 对端证清单口的线格式与处置判定（证据层级 S），不证 USPS 真实
// 环境的字段细节。

type fakeScanForms struct {
	status int
	body   string
	calls  atomic.Int32
	seen   map[string]any
}

func (fake *fakeScanForms) server(t *testing.T) string {
	t.Helper()
	mux := http.NewServeMux()
	mux.HandleFunc("POST /oauth2/v3/token", func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"access_token":"SYN-TOKEN","expires_in":3600}`))
	})
	mux.HandleFunc("POST /scan-forms/v3/scan-form", func(w http.ResponseWriter, r *http.Request) {
		fake.calls.Add(1)
		if r.Header.Get("Authorization") != "Bearer SYN-TOKEN" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		_ = json.NewDecoder(r.Body).Decode(&fake.seen)
		if fake.status != 0 {
			w.WriteHeader(fake.status)
		}
		_, _ = w.Write([]byte(fake.body))
	})
	server := httptest.NewServer(mux)
	t.Cleanup(server.Close)
	return server.URL
}

func manifestGateway(credential string) *usps.Gateway {
	return usps.New(nil, func(name string) string {
		if name == "IDP_PARCEL_LABEL_SYN_TENANT_01__USPS" {
			return credential
		}
		return ""
	}, func() time.Time { return time.Date(2026, 12, 2, 8, 0, 0, 0, time.UTC) })
}

func manifestRequest(t *testing.T, endpoint string) ports.LabelManifestRequest {
	t.Helper()
	timeout, _ := outbound.NewCallTimeout(5 * time.Second)
	configuration, err := outbound.NewChannelConfiguration(endpoint, "IDP_PARCEL_LABEL_SYN_TENANT_01__USPS", timeout)
	if err != nil {
		t.Fatal(err)
	}
	tenant, _ := domain.NewTenantID("SYN-TENANT-01")
	manifest, _ := domain.NewLabelManifestID("SYN-MF-1")
	return ports.LabelManifestRequest{
		Tenant: tenant, Manifest: manifest, Configuration: configuration,
		HandoverDate: "2026-12-03", EntryPostalCode: "90745",
		Origin:      domain.LabelManifestOrigin{Street: "1 SYN Hub Rd", City: "Carson", Region: "CA", PostalCode: "90745"},
		Identifiers: []string{"9400100000000000000011", "9400100000000000000012"},
	}
}

// Covers: 受理那一格——请求照 SCAN form 的形状发：表单 5630、邮寄日期、入口设施邮编、发件地址与全部跟踪号；对端答清单号
// 与文件，交回清单号与一份按批的 PDF 件（摘要在字节还在手上时算出）；不要付款授权。
func TestAUSPSScanFormIsRequestedWithTheManifestContentAndComesBackAsADocument(t *testing.T) {
	form := []byte("%PDF-SYN-SCAN-FORM")
	fake := &fakeScanForms{body: `{"SCANFormMetadata":{"manifestNumber":"9475711899560000000001"},"SCANFormImage":"` + base64.StdEncoding.EncodeToString(form) + `"}`}
	answer, err := manifestGateway("SYN-CLIENT:SYN-SECRET").SubmitManifest(context.Background(), manifestRequest(t, fake.server(t)))
	if err != nil {
		t.Fatal(err)
	}
	if answer.Outcome.Disposition() != outbound.Accepted || answer.ChannelReference != "9475711899560000000001" {
		t.Fatalf("answer = %s / %q", answer.Outcome.Disposition(), answer.ChannelReference)
	}
	wantDigest, _ := domain.DigestLabelDocumentBody(form)
	if document := answer.Document; string(document.Content) != string(form) || document.Format != "PDF" || document.Role != "MANIFEST" ||
		document.Granularity != domain.LabelDocumentPerBatch || document.Digest != wantDigest.String() {
		t.Fatalf("document = %+v", document)
	}
	shipment, _ := fake.seen["shipment"].(map[string]any)
	numbers, _ := shipment["trackingNumbers"].([]any)
	from, _ := fake.seen["fromAddress"].(map[string]any)
	if fake.seen["form"] != "5630" || fake.seen["mailingDate"] != "2026-12-03" || fake.seen["entryFacilityZIPCode"] != "90745" ||
		fake.seen["destinationEntryFacilityType"] != "NONE" || len(numbers) != 2 || numbers[1] != "9400100000000000000012" ||
		from["streetAddress"] != "1 SYN Hub Rd" || from["city"] != "Carson" || from["state"] != "CA" || from["ZIPCode"] != "90745" {
		t.Fatalf("发给对端的请求 = %+v", fake.seen)
	}
}

// Covers: 处置判定——对端读过之后的拒绝（跟踪号已经进过清单）带原因；5xx 与答 2xx 却没有清单号说不清；被挡回与凭据
// 没有值是请求没被接下，后者一次调用都不发；配置为零值即未配置。自查列出没有值的凭据变量与没填的州。
func TestUSPSScanFormDispositionsFollowWhatThePeerAnswered(t *testing.T) {
	for name, testCase := range map[string]struct {
		fake        *fakeScanForms
		disposition outbound.Disposition
		evidence    string
	}{
		"already manifested":    {&fakeScanForms{status: 400, body: `{"error":{"code":"400","message":"tracking number already manifested"}}`}, outbound.Rejected, "already manifested"},
		"server error":          {&fakeScanForms{status: 503}, outbound.AnswerUndetermined, ""},
		"2xx without a number":  {&fakeScanForms{body: `{"SCANFormMetadata":{}}`}, outbound.AnswerUndetermined, ""},
		"forbidden":             {&fakeScanForms{status: 403}, outbound.ProvenNotAccepted, "403"},
		"number but no picture": {&fakeScanForms{body: `{"SCANFormMetadata":{"manifestNumber":"SYN-MF-NUMBER"}}`}, outbound.Accepted, ""},
	} {
		answer, err := manifestGateway("SYN-CLIENT:SYN-SECRET").SubmitManifest(context.Background(), manifestRequest(t, testCase.fake.server(t)))
		if err != nil || answer.Outcome.Disposition() != testCase.disposition || !strings.Contains(answer.Outcome.Evidence(), testCase.evidence) {
			t.Errorf("%s: %s / %q %v", name, answer.Outcome.Disposition(), answer.Outcome.Evidence(), err)
		}
		if testCase.disposition == outbound.Accepted && len(answer.Document.Content) != 0 {
			t.Errorf("%s: 对端没给文件却交回了一份件", name)
		}
	}

	fake := &fakeScanForms{body: `{"SCANFormMetadata":{"manifestNumber":"SYN-MF-NUMBER"}}`}
	endpoint := fake.server(t)
	withoutCredential := manifestGateway("")
	answer, err := withoutCredential.SubmitManifest(context.Background(), manifestRequest(t, endpoint))
	if err != nil || answer.Outcome.Disposition() != outbound.ProvenNotAccepted || fake.calls.Load() != 0 {
		t.Fatalf("凭据没有值：%s %v（对端被调 %d 次）", answer.Outcome.Disposition(), err, fake.calls.Load())
	}
	request := manifestRequest(t, endpoint)
	request.Origin.Region = ""
	if missing := withoutCredential.MissingManifestConfiguration(request); len(missing) != 2 ||
		missing[0] != "credential variable IDP_PARCEL_LABEL_SYN_TENANT_01__USPS" || !strings.Contains(missing[1], "region") {
		t.Fatalf("自查 = %v", missing)
	}
	if missing := manifestGateway("SYN-CLIENT:SYN-SECRET").MissingManifestConfiguration(manifestRequest(t, endpoint)); len(missing) != 0 {
		t.Fatalf("配齐的清单列出了缺口：%v", missing)
	}
	request = manifestRequest(t, endpoint)
	request.Configuration = outbound.ChannelConfiguration{}
	if answer, err = manifestGateway("SYN-CLIENT:SYN-SECRET").SubmitManifest(context.Background(), request); err != nil || answer.Outcome.Disposition() != outbound.NotConfigured {
		t.Fatalf("未配置：%s %v", answer.Outcome.Disposition(), err)
	}
}
