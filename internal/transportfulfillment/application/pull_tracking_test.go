package application_test

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/outbound"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/application"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// 本文件证拉取节拍的编排：该问谁由拉取册答、问一次记一笔、素材逐条交给收编执行器；没配齐的源什么也不发；一处出错不拖累
// 别处。收编执行器自己的规则在 adopt_tracking_material_test.go 里证，这里只用一个记账的替身。

var trackingPullNow = time.Date(2026, 12, 2, 9, 0, 0, 0, time.UTC)

type trackingEndpointsDouble struct {
	records []ports.TrackingSourceEndpointRecord
}

func (double *trackingEndpointsDouble) Register(context.Context, domain.TrackingSourceEndpoint, time.Time) (int64, error) {
	return int64(len(double.records) + 1), nil
}

func (double *trackingEndpointsDouble) ListCurrent(context.Context, domain.TenantID) ([]ports.TrackingSourceEndpointRecord, error) {
	return double.records, nil
}

func (double *trackingEndpointsDouble) ListEveryCurrent(context.Context) ([]ports.TrackingSourceEndpointRecord, error) {
	return double.records, nil
}

// trackingPullLedgerDouble 按源交回预置的该问清单，并记下每一笔问过。
type trackingPullLedgerDouble struct {
	due      map[string][]string
	recorded []ports.TrackingPullRecord
	failOn   string
}

func (double *trackingPullLedgerDouble) DueCredentials(_ context.Context, endpoint domain.TrackingSourceEndpoint, _ time.Time) ([]domain.ExternalCarrierCredentialReference, error) {
	var due []domain.ExternalCarrierCredentialReference
	for _, raw := range double.due[endpoint.Source().String()] {
		credential, err := domain.NewExternalCarrierCredentialReference(raw)
		if err != nil {
			return nil, err
		}
		due = append(due, credential)
	}
	return due, nil
}

func (double *trackingPullLedgerDouble) RecordPull(_ context.Context, record ports.TrackingPullRecord) error {
	if record.Credential.String() == double.failOn {
		return errors.New("synthetic: pull ledger unavailable")
	}
	double.recorded = append(double.recorded, record)
	return nil
}

// trackingSourceDouble 按凭证交回预置的答复，记下每次被问到的请求。missing 非空即自查出没配齐。
type trackingSourceDouble struct {
	answers map[string][]ports.TrackingPullOutcome
	asked   []ports.TrackingPullRequest
	missing []string
}

func (double *trackingSourceDouble) Pull(_ context.Context, request ports.TrackingPullRequest) (ports.TrackingPullOutcome, error) {
	double.asked = append(double.asked, request)
	credential := request.Subjects[0].CredentialReference
	pages := double.answers[credential]
	if len(pages) == 0 {
		return ports.TrackingPullOutcome{Support: ports.TrackingPullOffered, Outcome: outbound.Accept()}, nil
	}
	double.answers[credential] = pages[1:]
	return pages[0], nil
}

func (double *trackingSourceDouble) MissingConfiguration(ports.TrackingPullRequest) []string {
	return double.missing
}

type trackingSourcesDouble map[string]ports.TrackingSource

func (double trackingSourcesDouble) SourceFor(kind domain.TrackingSourceKind) (ports.TrackingSource, bool) {
	source, found := double[kind.String()]
	return source, found
}

// trackingAdopterDouble 记下交来的素材；事件号在 failing 里的那一笔回滚。结果类型的字段不可导出，替身交不出「新成事实」
// 那两格——一拍里新成几条事实由 cmd/parcel-dispatch 的端到端测试对着真收编执行器数。
type trackingAdopterDouble struct {
	adopted []ports.TrackingMaterial
	failing map[string]bool
}

func (double *trackingAdopterDouble) Adopt(_ context.Context, material ports.TrackingMaterial) (application.AdoptTrackingMaterialResult, error) {
	double.adopted = append(double.adopted, material)
	if double.failing[material.SourceEventID] {
		return application.AdoptTrackingMaterialResult{}, errors.New("synthetic: adoption rolled back")
	}
	return application.AdoptTrackingMaterialResult{}, nil
}

func trackingPullEndpoint(t *testing.T, source, kind string) ports.TrackingSourceEndpointRecord {
	t.Helper()
	endpoint, err := domain.NewTrackingSourceEndpoint(domain.TrackingSourceEndpointSpec{
		Tenant:        mustRefValue(t, domain.NewTenantID, "tenant-1"),
		Source:        mustRefValue(t, domain.NewTrackingSourceReference, source),
		Kind:          mustRefValue(t, domain.NewTrackingSourceKind, kind),
		Endpoint:      "https://apis.syn.example",
		CredentialVar: "IDP_PARCEL_TRACKING_TENANT_1__SYN",
		Timeout:       5 * time.Second,
		Assigner:      mustRefValue(t, domain.NewCredentialAssignerReference, "carrier-x"),
		PullInterval:  30 * time.Minute, PullWindow: 240 * time.Hour, MaxSubjectsPerBeat: 10,
	})
	if err != nil {
		t.Fatalf("轨迹源端点夹具：%v", err)
	}
	return ports.TrackingSourceEndpointRecord{Endpoint: endpoint, Revision: 1, RegisteredAt: trackingPullNow}
}

type trackingPullFixture struct {
	endpoints *trackingEndpointsDouble
	ledger    *trackingPullLedgerDouble
	source    *trackingSourceDouble
	adopter   *trackingAdopterDouble
	handler   *application.PullTrackingHandler
}

func newTrackingPullFixture(t *testing.T) *trackingPullFixture {
	t.Helper()
	fixture := &trackingPullFixture{
		endpoints: &trackingEndpointsDouble{},
		ledger:    &trackingPullLedgerDouble{due: map[string][]string{}},
		source:    &trackingSourceDouble{answers: map[string][]ports.TrackingPullOutcome{}},
		adopter:   &trackingAdopterDouble{failing: map[string]bool{}},
	}
	handler, err := application.NewPullTrackingHandler(application.PullTrackingDeps{
		Endpoints: fixture.endpoints, Pulls: fixture.ledger, Sources: trackingSourcesDouble{"SYNTH": fixture.source},
		Adopter: fixture.adopter, Clock: fixedClock{at: trackingPullNow},
	})
	if err != nil {
		t.Fatalf("构造拉取节拍：%v", err)
	}
	fixture.handler = handler
	return fixture
}

func trackingMaterials(events ...string) []ports.TrackingMaterial {
	materials := make([]ports.TrackingMaterial, 0, len(events))
	for _, event := range events {
		materials = append(materials, ports.TrackingMaterial{SourceEventID: event})
	}
	return materials
}

// Covers: 一拍——拉取册点名的每份凭证各问一次，请求带端点的地址、凭据变量名、超时与分配方；交回的素材逐条交给收编执行器；
// 每份凭证记一笔问过，带那一次落在哪一格与素材条数；源交回游标时带着它接着问到没有更多。
func TestPullDueAsksEachDueCredentialOnceAndRecordsThePull(t *testing.T) {
	fixture := newTrackingPullFixture(t)
	fixture.endpoints.records = []ports.TrackingSourceEndpointRecord{trackingPullEndpoint(t, "SYN-SOURCE", "synth")}
	fixture.ledger.due["SYN-SOURCE"] = []string{"1Z-A", "1Z-B"}
	fixture.source.answers["1Z-A"] = []ports.TrackingPullOutcome{
		{Support: ports.TrackingPullOffered, Outcome: outbound.Accept(), Materials: trackingMaterials("a-1", "a-2"), NextCursor: "page-2"},
		{Support: ports.TrackingPullOffered, Outcome: outbound.Accept(), Materials: trackingMaterials("a-3")},
	}
	fixture.source.answers["1Z-B"] = []ports.TrackingPullOutcome{{Support: ports.TrackingPullOffered, Outcome: outbound.Reject("HTTP 404: no scans yet")}}

	summary, err := fixture.handler.PullDue(context.Background())
	if err != nil {
		t.Fatalf("pull: %v", err)
	}
	if summary.Sources != 1 || summary.Credentials != 2 || summary.Materials != 3 {
		t.Fatalf("summary = %+v, want 1 源 2 凭证 3 素材", summary)
	}
	if len(fixture.source.asked) != 3 {
		t.Fatalf("源被问 %d 次，want 3（A 两页、B 一次）", len(fixture.source.asked))
	}
	first := fixture.source.asked[0]
	if first.Tenant.String() != "tenant-1" || first.Source != "SYN-SOURCE" || first.Cursor != "" ||
		first.Configuration.EndpointReference() != "https://apis.syn.example" ||
		first.Configuration.CredentialReference() != "IDP_PARCEL_TRACKING_TENANT_1__SYN" ||
		first.Configuration.Timeout().Duration() != 5*time.Second ||
		len(first.Subjects) != 1 || first.Subjects[0].CredentialReference != "1Z-A" || first.Subjects[0].CarrierReference != "carrier-x" {
		t.Fatalf("第一问 = %+v", first)
	}
	if fixture.source.asked[1].Cursor != "page-2" || fixture.source.asked[1].Subjects[0].CredentialReference != "1Z-A" {
		t.Fatalf("第二问没带着游标接着问 A：%+v", fixture.source.asked[1])
	}
	if len(fixture.adopter.adopted) != 3 || fixture.adopter.adopted[2].SourceEventID != "a-3" {
		t.Fatalf("交给收编执行器 %d 条", len(fixture.adopter.adopted))
	}
	if len(fixture.ledger.recorded) != 2 {
		t.Fatalf("记了 %d 笔问过，want 2", len(fixture.ledger.recorded))
	}
	a, b := fixture.ledger.recorded[0], fixture.ledger.recorded[1]
	if a.Credential.String() != "1Z-A" || a.Disposition != outbound.Accepted || a.Materials != 3 || !a.PulledAt.Equal(trackingPullNow) ||
		b.Credential.String() != "1Z-B" || b.Disposition != outbound.Rejected || b.Materials != 0 {
		t.Fatalf("问过 = %+v / %+v", a, b)
	}
}

// Covers: 这一拍没法问的源什么也不发、也不记问过——产品里没有它登记的那家适配器、适配器自查出配置没齐、源不提供拉取；
// 都如实报成「源没准备好」，同一拍里别的源照问。
func TestPullDueSendsNothingForASourceThatIsNotReadyAndStillPullsTheOthers(t *testing.T) {
	fixture := newTrackingPullFixture(t)
	fixture.endpoints.records = []ports.TrackingSourceEndpointRecord{
		trackingPullEndpoint(t, "SYN-UNKNOWN-KIND", "nobody"),
		trackingPullEndpoint(t, "SYN-SOURCE", "synth"),
	}
	fixture.ledger.due["SYN-UNKNOWN-KIND"] = []string{"1Z-X"}
	fixture.ledger.due["SYN-SOURCE"] = []string{"1Z-A"}

	summary, err := fixture.handler.PullDue(context.Background())
	if !errors.Is(err, application.ErrTrackingSourceNotReady) {
		t.Fatalf("err = %v, want ErrTrackingSourceNotReady", err)
	}
	if summary.Credentials != 1 || len(fixture.source.asked) != 1 || len(fixture.ledger.recorded) != 1 {
		t.Fatalf("另一个源没照问：summary=%+v asked=%d recorded=%d", summary, len(fixture.source.asked), len(fixture.ledger.recorded))
	}

	// 自查没配齐与源不提供拉取这两格只留认得的那个源：报出来的「没准备好」只能是它自己的。
	fixture.endpoints.records = fixture.endpoints.records[1:]
	fixture.source.missing = []string{"credential variable IDP_PARCEL_TRACKING_TENANT_1__SYN"}
	fixture.source.asked, fixture.ledger.recorded = nil, nil
	if _, err := fixture.handler.PullDue(context.Background()); !errors.Is(err, application.ErrTrackingSourceNotReady) {
		t.Fatalf("自查没配齐：err = %v, want ErrTrackingSourceNotReady", err)
	}
	if len(fixture.source.asked) != 0 || len(fixture.ledger.recorded) != 0 {
		t.Fatalf("没配齐的源发了调用或记了问过：asked=%d recorded=%d", len(fixture.source.asked), len(fixture.ledger.recorded))
	}

	fixture.source.missing = nil
	fixture.ledger.due["SYN-SOURCE"] = []string{"1Z-A", "1Z-B"}
	fixture.source.answers["1Z-A"] = []ports.TrackingPullOutcome{{Support: ports.TrackingPullNotOfferedBySource}}
	if _, err := fixture.handler.PullDue(context.Background()); !errors.Is(err, application.ErrTrackingSourceNotReady) {
		t.Fatalf("源不提供拉取：err = %v, want ErrTrackingSourceNotReady", err)
	}
	if len(fixture.source.asked) != 1 || len(fixture.ledger.recorded) != 0 {
		t.Fatalf("不提供拉取的源被接着问了下一份或记了问过：asked=%d recorded=%d", len(fixture.source.asked), len(fixture.ledger.recorded))
	}
}

// Covers: 一处出错不拖累别处——一条素材没收编成、一笔问过没记下，各报各的错，别的素材照交、别的凭证照问照记；说不清的
// 那一次同样记一笔问过（等满间隔再问，不在下一拍立刻重拉）并报进错误里。
func TestPullDueKeepsGoingPastAFailedMaterialOrAnUnrecordedPull(t *testing.T) {
	fixture := newTrackingPullFixture(t)
	fixture.endpoints.records = []ports.TrackingSourceEndpointRecord{trackingPullEndpoint(t, "SYN-SOURCE", "synth")}
	fixture.ledger.due["SYN-SOURCE"] = []string{"1Z-A", "1Z-B", "1Z-C"}
	fixture.source.answers["1Z-A"] = []ports.TrackingPullOutcome{{Support: ports.TrackingPullOffered, Outcome: outbound.Accept(), Materials: trackingMaterials("a-1", "a-2")}}
	fixture.source.answers["1Z-B"] = []ports.TrackingPullOutcome{{Support: ports.TrackingPullOffered, Outcome: outbound.Accept(), Materials: trackingMaterials("b-1")}}
	fixture.source.answers["1Z-C"] = []ports.TrackingPullOutcome{{Support: ports.TrackingPullOffered, Outcome: outbound.Undetermined()}}
	fixture.adopter.failing["a-1"] = true
	fixture.ledger.failOn = "1Z-B"

	summary, err := fixture.handler.PullDue(context.Background())
	if err == nil {
		t.Fatal("一条素材没收编成、一笔问过没记下，这一拍该报错")
	}
	if len(fixture.adopter.adopted) != 3 || summary.Credentials != 3 || summary.Materials != 3 {
		t.Fatalf("没接着做完：adopted=%d summary=%+v", len(fixture.adopter.adopted), summary)
	}
	if len(fixture.ledger.recorded) != 2 || fixture.ledger.recorded[0].Credential.String() != "1Z-A" ||
		fixture.ledger.recorded[1].Credential.String() != "1Z-C" || fixture.ledger.recorded[1].Disposition != outbound.AnswerUndetermined {
		t.Fatalf("记下的问过 = %+v", fixture.ledger.recorded)
	}
}

// Covers: 源这一次没给出答复（请求没被接下、说不清）——照记一笔问过，把对端给的实据报进这一拍的错误里，这一拍对这个源
// 收手：排在后面的凭证不问（对端不答时每问一份都要等到超时），它们仍是该问的，下一拍再问。对端读过之后的拒绝是答复，
// 不报错、接着问（TestPullDueAsksEachDueCredentialOnceAndRecordsThePull 里那一份被拒的凭证）。
func TestPullDueStopsASourceForTheBeatOnceItGivesNoAnswer(t *testing.T) {
	for name, outcome := range map[string]outbound.Outcome{
		"not taken":    outbound.NotAccepted("token endpoint answered HTTP 401"),
		"undetermined": outbound.Undetermined(),
	} {
		fixture := newTrackingPullFixture(t)
		fixture.endpoints.records = []ports.TrackingSourceEndpointRecord{trackingPullEndpoint(t, "SYN-SOURCE", "synth")}
		fixture.ledger.due["SYN-SOURCE"] = []string{"1Z-A", "1Z-B"}
		fixture.source.answers["1Z-A"] = []ports.TrackingPullOutcome{{Support: ports.TrackingPullOffered, Outcome: outcome}}

		_, err := fixture.handler.PullDue(context.Background())
		if err == nil || !strings.Contains(err.Error(), outcome.Disposition().String()) || !strings.Contains(err.Error(), "1Z-A") ||
			!strings.Contains(err.Error(), outcome.Evidence()) {
			t.Fatalf("%s: err = %v，want 点名凭证并带那一格与对端给的实据", name, err)
		}
		if len(fixture.source.asked) != 1 {
			t.Fatalf("%s: 源没给出答复之后又问了 %d 份", name, len(fixture.source.asked)-1)
		}
		if len(fixture.ledger.recorded) != 1 || fixture.ledger.recorded[0].Credential.String() != "1Z-A" ||
			fixture.ledger.recorded[0].Disposition != outcome.Disposition() {
			t.Fatalf("%s: 问过 = %+v", name, fixture.ledger.recorded)
		}
	}
}

// Covers: 登记轨迹源端点——成立的落成一条修订并交回；不成立的答未受理并说哪一格，登记册不被碰。
func TestRegisterTrackingSourceEndpointAdmitsThroughTheDomainGate(t *testing.T) {
	registry := &trackingEndpointsDouble{}
	handler, err := application.NewRegisterTrackingSourceEndpointHandler(application.RegisterTrackingSourceEndpointDeps{
		Endpoints: registry, Clock: fixedClock{at: trackingPullNow},
	})
	if err != nil {
		t.Fatal(err)
	}
	command := application.RegisterTrackingSourceEndpointCommand{
		TenantID: mustRefValue(t, domain.NewTenantID, "tenant-1"), Source: " SYN-USPS ", Kind: "usps",
		Endpoint: "https://apis.syn.example", CredentialVar: "IDP_PARCEL_TRACKING_TENANT_1__USPS", Timeout: 8 * time.Second,
		Assigner: "carrier-x", PullInterval: 30 * time.Minute, PullWindow: 240 * time.Hour, MaxSubjectsPerBeat: 20,
	}
	result, err := handler.Register(context.Background(), command)
	if err != nil || result.Outcome() != application.TrackingSourceEndpointRegistered {
		t.Fatalf("outcome = %s err = %v", result.Outcome(), err)
	}
	record, present := result.Record()
	if !present || record.Revision != 1 || record.Endpoint.Source().String() != "SYN-USPS" || record.Endpoint.Kind().String() != "USPS" ||
		!record.RegisteredAt.Equal(trackingPullNow) {
		t.Fatalf("record = %+v present = %v", record, present)
	}

	command.CredentialVar = "IDP_PARCEL_TRACKING_TENANT_2__USPS"
	refused, err := handler.Register(context.Background(), command)
	if err != nil || refused.Outcome() != application.TrackingSourceEndpointRegistrationNotAccepted || refused.Refusal() == "" {
		t.Fatalf("别的租户的凭据变量：outcome = %s refusal = %q err = %v", refused.Outcome(), refused.Refusal(), err)
	}
	if _, present := refused.Record(); present {
		t.Fatal("未受理却交回了一条修订")
	}
}
