package tfhttp_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	tfhttp "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/http"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/application"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// 本文件证轨迹源端点两个口的传输层纪律：登记落成 201 带那条修订、不成立 200 `INPUT_NOT_ACCEPTED` 带哪一格；查阅口照实
// 转写本租户各家源的现状、凭据只显示变量名；405 与读不动的分法。编排是真处理器接内存登记册替身。

type trackingEndpointRegistryDouble struct {
	records []ports.TrackingSourceEndpointRecord
	listErr error
	asked   string
}

func (double *trackingEndpointRegistryDouble) Register(_ context.Context, endpoint domain.TrackingSourceEndpoint, registeredAt time.Time) (int64, error) {
	revision := int64(len(double.records) + 1)
	double.records = append(double.records, ports.TrackingSourceEndpointRecord{Endpoint: endpoint, Revision: revision, RegisteredAt: registeredAt})
	return revision, nil
}

func (double *trackingEndpointRegistryDouble) ListCurrent(_ context.Context, tenant domain.TenantID) ([]ports.TrackingSourceEndpointRecord, error) {
	double.asked = tenant.String()
	return double.records, double.listErr
}

func (double *trackingEndpointRegistryDouble) ListEveryCurrent(context.Context) ([]ports.TrackingSourceEndpointRecord, error) {
	return double.records, nil
}

type trackingEndpointIntakeDouble struct{ tenant domain.TenantID }

func (intake trackingEndpointIntakeDouble) IntakeTrackingSourceEndpointRegistration(
	_ context.Context, request *http.Request,
) (application.RegisterTrackingSourceEndpointCommand, error) {
	var payload tfhttp.TrackingSourceEndpointRegistrationPayload
	decoder := json.NewDecoder(request.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&payload); err != nil {
		return application.RegisterTrackingSourceEndpointCommand{}, err
	}
	return payload.Command(intake.tenant)
}

var trackingEndpointRegisteredAt = time.Date(2026, 12, 2, 9, 0, 0, 0, time.UTC)

func newTrackingEndpointHTTPFixture(t *testing.T) (*trackingEndpointRegistryDouble, http.Handler) {
	t.Helper()
	registry := &trackingEndpointRegistryDouble{}
	handler, err := application.NewRegisterTrackingSourceEndpointHandler(application.RegisterTrackingSourceEndpointDeps{
		Endpoints: registry, Clock: tfClock{at: trackingEndpointRegisteredAt},
	})
	if err != nil {
		t.Fatal(err)
	}
	intake := trackingEndpointIntakeDouble{tenant: httpValue(t, domain.NewTenantID, "TENANT-1")}
	return registry, tfhttp.NewRegisterTrackingSourceEndpointEndpoint(intake, handler)
}

const trackingEndpointRegistrationBody = `{"source":"SYN-USPS","kind":"usps","endpoint":"https://apis.syn.example",
 "credentialVar":"IDP_PARCEL_TRACKING_TENANT_1__USPS","timeoutMs":8000,"assigner":"SYN-PARTY-USPS",
 "pullIntervalSeconds":1800,"pullWindowSeconds":1209600,"maxSubjectsPerBeat":20}`

type trackingEndpointView struct {
	Outcome  string `json:"outcome"`
	Refusal  string `json:"refusal"`
	Endpoint *struct {
		Source              string `json:"source"`
		Kind                string `json:"kind"`
		Endpoint            string `json:"endpoint"`
		CredentialVar       string `json:"credentialVar"`
		TimeoutMs           int64  `json:"timeoutMs"`
		Assigner            string `json:"assigner"`
		PullIntervalSeconds int64  `json:"pullIntervalSeconds"`
		PullWindowSeconds   int64  `json:"pullWindowSeconds"`
		MaxSubjectsPerBeat  int    `json:"maxSubjectsPerBeat"`
		Revision            int64  `json:"revision"`
		RegisteredAt        string `json:"registeredAt"`
	} `json:"endpoint"`
}

// Covers: 登记口——成立的落成一条修订，201 带它的全部格（kind 归成大写，凭据只是变量名）；再登一遍是下一条修订；不成立的
// 200 `INPUT_NOT_ACCEPTED` 带哪一格、登记册不多一行；只收 POST。
func TestRegisteringATrackingSourceEndpointAnswersTheRevisionOrTheRefusedField(t *testing.T) {
	registry, register := newTrackingEndpointHTTPFixture(t)

	post := func(body string) (*httptest.ResponseRecorder, trackingEndpointView) {
		recorder := httptest.NewRecorder()
		register.ServeHTTP(recorder, httptest.NewRequest(http.MethodPost, "/", strings.NewReader(body)))
		var view trackingEndpointView
		_ = json.Unmarshal(recorder.Body.Bytes(), &view)
		return recorder, view
	}

	recorder, view := post(trackingEndpointRegistrationBody)
	if recorder.Code != http.StatusCreated || view.Outcome != "ENDPOINT_REGISTERED" || view.Endpoint == nil {
		t.Fatalf("status = %d body = %s", recorder.Code, recorder.Body.String())
	}
	if got := *view.Endpoint; got.Source != "SYN-USPS" || got.Kind != "USPS" || got.Endpoint != "https://apis.syn.example" ||
		got.CredentialVar != "IDP_PARCEL_TRACKING_TENANT_1__USPS" || got.TimeoutMs != 8000 || got.Assigner != "SYN-PARTY-USPS" ||
		got.PullIntervalSeconds != 1800 || got.PullWindowSeconds != 1209600 || got.MaxSubjectsPerBeat != 20 ||
		got.Revision != 1 || got.RegisteredAt != "2026-12-02T09:00:00Z" {
		t.Fatalf("endpoint = %+v", got)
	}
	if _, again := post(trackingEndpointRegistrationBody); again.Endpoint == nil || again.Endpoint.Revision != 2 {
		t.Fatalf("再登一遍 = %+v", again)
	}

	withoutInterval := strings.Replace(trackingEndpointRegistrationBody, `"pullIntervalSeconds":1800,`, "", 1)
	recorder, view = post(withoutInterval)
	if recorder.Code != http.StatusOK || view.Outcome != "INPUT_NOT_ACCEPTED" || view.Refusal == "" || view.Endpoint != nil {
		t.Fatalf("缺拉取间隔：status = %d body = %s", recorder.Code, recorder.Body.String())
	}
	// 乘成时长会溢出的数：回绕出来可能是个小正数，不能被当成一个成立的时长收下。
	overflowing := strings.Replace(trackingEndpointRegistrationBody, `"pullWindowSeconds":1209600`, `"pullWindowSeconds":9223372036854775807`, 1)
	if recorder, view = post(overflowing); recorder.Code != http.StatusOK || view.Outcome != "INPUT_NOT_ACCEPTED" {
		t.Fatalf("拉取期大到溢出：status = %d body = %s", recorder.Code, recorder.Body.String())
	}
	if len(registry.records) != 2 {
		t.Fatalf("未受理却落了修订：%d 条", len(registry.records))
	}

	recorder = httptest.NewRecorder()
	register.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/", nil))
	if recorder.Code != http.StatusMethodNotAllowed {
		t.Fatalf("GET status = %d, want 405", recorder.Code)
	}
}

type trackingSourcesDouble struct {
	sources []ports.TrackingSourceOverview
	err     error
	asked   string
}

func (double *trackingSourcesDouble) ListTrackingSources(_ context.Context, tenant domain.TenantID, _ customerscope.Visibility) ([]ports.TrackingSourceOverview, error) {
	double.asked = tenant.String()
	return double.sources, double.err
}

// Covers: 各家轨迹源的现状——按信封的租户读，规则与端点登过才在场、没有等着的就没有「最早一条」；一家都没有答空表而不是 404；读不动
// 500；只收 GET。
func TestQueryingTrackingSourcesSaysWhatEachSourceHasAndLacks(t *testing.T) {
	registry, register := newTrackingEndpointHTTPFixture(t)
	register.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodPost, "/", strings.NewReader(trackingEndpointRegistrationBody)))
	rule, err := domain.RegisterEffectiveTimeRule(domain.EffectiveTimeRuleSpec{
		TenantID: httpValue(t, domain.NewTenantID, "TENANT-1"),
		Source:   httpValue(t, domain.NewTrackingSourceReference, "SYN-USPS"),
		Version:  httpValue(t, domain.NewEffectiveTimeRuleVersion, "SYN-RULE/1"),
		Content:  domain.EffectiveTimeRuleContent{SourceTimeMeaning: domain.SourceTimeIsEventOccurrence, Anchor: domain.AnchoredAtOccurrence, Offset: 90 * time.Second},
	})
	if err != nil {
		t.Fatal(err)
	}
	oldest := trackingEndpointRegisteredAt.Add(-time.Hour)
	reader := &trackingSourcesDouble{}
	query := tfhttp.NewQueryTrackingSourcesEndpoint(grantedIntake(), reader)
	get := func() *httptest.ResponseRecorder {
		recorder := httptest.NewRecorder()
		query.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/", nil))
		return recorder
	}

	if recorder := get(); recorder.Code != http.StatusOK || strings.TrimSpace(recorder.Body.String()) != `{"outcome":"TRACKING_SOURCES_LISTED","sources":[]}` {
		t.Fatalf("一家都没有：status = %d body = %s", recorder.Code, recorder.Body.String())
	}
	if reader.asked != "TENANT-1" {
		t.Fatalf("读的是租户 %q，want 信封里的 TENANT-1", reader.asked)
	}

	reader.sources = []ports.TrackingSourceOverview{
		{Source: "SYN-HAND", Pending: 2, OldestPendingAt: &oldest, LastReceivedAt: &trackingEndpointRegisteredAt},
		{Source: "SYN-USPS", Endpoint: &registry.records[0], Rule: &ports.EffectiveTimeRuleRecord{Rule: rule, RecordedAt: trackingEndpointRegisteredAt}},
	}
	var view struct{ Sources []json.RawMessage }
	if err := json.Unmarshal(get().Body.Bytes(), &view); err != nil || len(view.Sources) != 2 {
		t.Fatalf("两家源 = %v %+v", err, view)
	}
	if got, want := string(view.Sources[0]), `{"source":"SYN-HAND","pending":2,"oldestPendingAt":"2026-12-02T08:00:00Z","lastReceivedAt":"2026-12-02T09:00:00Z"}`; got != want {
		t.Fatalf("只有手工录入的那家 = %s, want %s", got, want)
	}
	for _, wanted := range []string{
		`"rule":{"version":"SYN-RULE/1","sourceTimeMeaning":"EVENT_OCCURRENCE","anchor":"OCCURRED_AT","offsetSeconds":90,"recordedAt":"2026-12-02T09:00:00Z"}`,
		`"credentialVar":"IDP_PARCEL_TRACKING_TENANT_1__USPS"`, `"revision":1`, `"pending":0`,
	} {
		if !strings.Contains(string(view.Sources[1]), wanted) {
			t.Fatalf("登过规则与端点的那家缺 %s：%s", wanted, view.Sources[1])
		}
	}

	reader.err = errors.New("synthetic: registry unavailable")
	if recorder := get(); recorder.Code != http.StatusInternalServerError {
		t.Fatalf("读不动 status = %d, want 500", recorder.Code)
	}
	recorder := httptest.NewRecorder()
	query.ServeHTTP(recorder, httptest.NewRequest(http.MethodPost, "/", nil))
	if recorder.Code != http.StatusMethodNotAllowed {
		t.Fatalf("POST status = %d, want 405", recorder.Code)
	}
}
