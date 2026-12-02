package postgres_test

import (
	"context"
	"errors"
	"testing"
	"time"

	bentoapp "go.idp.xyz/idp-bento-go/application"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/outbound"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
	adapter "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// 本文件对真实 PostgreSQL 16 证拉取节拍的两本册：轨迹源端点只增修订、读最新一条；「此刻该问谁」读的是凭证登记册本身，
// 按分配方、适用、拉取期、拉取间隔与一拍上限收窄。夹具全为合成登记（S 级）。

type trackingPullFixture struct {
	pulls       *adapter.TrackingPulls
	credentials *adapter.ExternalCarrierCredentials
	transactor  bentoapp.Transactor
}

func newTrackingPullFixture(t *testing.T) trackingPullFixture {
	t.Helper()
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	pulls, err := adapter.NewTrackingPulls(db)
	if err != nil {
		t.Fatal(err)
	}
	credentials, err := adapter.NewExternalCarrierCredentials(db, credentialClock{at: credentialNow})
	if err != nil {
		t.Fatal(err)
	}
	return trackingPullFixture{pulls: pulls, credentials: credentials, transactor: db.Transactor()}
}

type trackingEndpointOptions struct {
	tenant, source, assigner, address string
	interval, window                  time.Duration
	limit                             int
}

func trackingEndpoint(t *testing.T, options trackingEndpointOptions) domain.TrackingSourceEndpoint {
	t.Helper()
	if options.tenant == "" {
		options.tenant = "tenant-1"
	}
	if options.source == "" {
		options.source = "SYN-USPS"
	}
	if options.assigner == "" {
		options.assigner = "carrier-x"
	}
	if options.address == "" {
		options.address = "https://apis.syn.example"
	}
	if options.interval == 0 {
		options.interval = 30 * time.Minute
	}
	if options.window == 0 {
		options.window = 10 * 24 * time.Hour
	}
	if options.limit == 0 {
		options.limit = 50
	}
	endpoint, err := domain.NewTrackingSourceEndpoint(domain.TrackingSourceEndpointSpec{
		Tenant:        segmentRef(t, domain.NewTenantID, options.tenant),
		Source:        segmentRef(t, domain.NewTrackingSourceReference, options.source),
		Kind:          segmentRef(t, domain.NewTrackingSourceKind, "usps"),
		Endpoint:      options.address,
		CredentialVar: domain.TrackingSourceCredentialPrefix + outbound.CredentialTenantSegment(options.tenant) + "__USPS",
		Timeout:       8 * time.Second,
		Assigner:      segmentRef(t, domain.NewCredentialAssignerReference, options.assigner),
		PullInterval:  options.interval, PullWindow: options.window, MaxSubjectsPerBeat: options.limit,
	})
	if err != nil {
		t.Fatalf("轨迹源端点夹具：%v", err)
	}
	return endpoint
}

func (fixture trackingPullFixture) register(t *testing.T, endpoint domain.TrackingSourceEndpoint, at time.Time) int64 {
	t.Helper()
	var revision int64
	mustWithinDispatchTaskTransaction(t, fixture.transactor, t.Context(), func(txCtx context.Context) error {
		var err error
		revision, err = fixture.pulls.Register(txCtx, endpoint, at)
		return err
	})
	return revision
}

func (fixture trackingPullFixture) due(t *testing.T, endpoint domain.TrackingSourceEndpoint) []string {
	t.Helper()
	credentials, err := fixture.pulls.DueCredentials(t.Context(), endpoint, credentialNow)
	if err != nil {
		t.Fatalf("问该问谁：%v", err)
	}
	names := make([]string, 0, len(credentials))
	for _, credential := range credentials {
		names = append(names, credential.String())
	}
	return names
}

func (fixture trackingPullFixture) recordPull(t *testing.T, endpoint domain.TrackingSourceEndpoint, credential string, at time.Time, disposition outbound.Disposition) {
	t.Helper()
	mustWithinDispatchTaskTransaction(t, fixture.transactor, t.Context(), func(txCtx context.Context) error {
		return fixture.pulls.RecordPull(txCtx, ports.TrackingPullRecord{
			Tenant: endpoint.Tenant(), Source: endpoint.Source(),
			Credential: segmentRef(t, domain.NewExternalCarrierCredentialReference, credential),
			PulledAt:   at, Disposition: disposition, Materials: 2,
		})
	})
}

// Covers: 轨迹源端点只在事务里登记；同一个源再登是下一条修订、旧的留着，读口取最新一条并原样读回各格；别的租户读不到；
// 跨租户那一口每个（租户，源）各交最新一条。
func TestTrackingSourceEndpointsKeepEveryRevisionAndReadTheLatest(t *testing.T) {
	fixture := newTrackingPullFixture(t)
	ctx := t.Context()
	registeredAt := time.Date(2026, 12, 2, 9, 0, 0, 0, time.UTC)

	if _, err := fixture.pulls.Register(ctx, trackingEndpoint(t, trackingEndpointOptions{}), registeredAt); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatalf("无事务登记应返回 ErrTransactionRequired，实得：%v", err)
	}

	first := fixture.register(t, trackingEndpoint(t, trackingEndpointOptions{address: "https://apis-tem.syn.example"}), registeredAt)
	second := fixture.register(t, trackingEndpoint(t, trackingEndpointOptions{interval: time.Hour, window: 72 * time.Hour, limit: 7}), registeredAt.Add(time.Hour))
	other := fixture.register(t, trackingEndpoint(t, trackingEndpointOptions{source: "SYN-AGGREGATOR"}), registeredAt)
	elsewhere := fixture.register(t, trackingEndpoint(t, trackingEndpointOptions{tenant: "tenant-2"}), registeredAt)
	if first != 1 || second != 2 || other != 1 || elsewhere != 1 {
		t.Fatalf("revisions = %d %d %d %d, want 1 2 1 1", first, second, other, elsewhere)
	}

	listed, err := fixture.pulls.ListCurrent(ctx, segmentRef(t, domain.NewTenantID, "tenant-1"))
	if err != nil || len(listed) != 2 || listed[0].Endpoint.Source().String() != "SYN-AGGREGATOR" || listed[1].Endpoint.Source().String() != "SYN-USPS" {
		t.Fatalf("列表 = %+v err=%v", listed, err)
	}
	current := listed[1]
	endpoint := current.Endpoint
	if current.Revision != 2 || endpoint.Endpoint() != "https://apis.syn.example" || endpoint.Kind().String() != "USPS" ||
		endpoint.CredentialVar() != "IDP_PARCEL_TRACKING_TENANT_1__USPS" || endpoint.Timeout() != 8*time.Second ||
		endpoint.Assigner().String() != "carrier-x" || endpoint.PullInterval() != time.Hour || endpoint.PullWindow() != 72*time.Hour ||
		endpoint.MaxSubjectsPerBeat() != 7 || !current.RegisteredAt.Equal(registeredAt.Add(time.Hour)) {
		t.Fatalf("最新修订 = %+v", current)
	}

	every, err := fixture.pulls.ListEveryCurrent(ctx)
	if err != nil || len(every) != 3 {
		t.Fatalf("跨租户列表 = %d 条 err=%v，want 3", len(every), err)
	}
	if every[2].Endpoint.Tenant().String() != "tenant-2" || every[1].Revision != 2 {
		t.Fatalf("跨租户列表次序或修订不对：%+v", every)
	}
}

// Covers: 「此刻该问谁」——只列端点指名的分配方发出、标识载运对象、此刻适用、适用起点还在拉取期之内的当前版凭证；问过的
// 要等满一个拉取间隔才再出现，哪一格的问过都算；没问过的排在前面；至多一拍上限那么多份。
func TestDueCredentialsFollowTheCredentialRegistryAndThePullCadence(t *testing.T) {
	fixture := newTrackingPullFixture(t)
	ctx := t.Context()
	for _, options := range []credentialFixtureOptions{
		{credential: "carrier-x/1Z-A", version: "ECV-A", reference: "PCL-A"},
		{credential: "carrier-x/1Z-B", version: "ECV-B", reference: "PCL-B"},
		{credential: "carrier-x/1Z-ENDED", version: "ECV-E", reference: "PCL-E", until: credentialNow.Add(-time.Hour)},
		{credential: "carrier-x/BOOKING", version: "ECV-K", reference: "BKG-1", kind: domain.IdentifiesBooking},
	} {
		mustSaveCredential(t, fixture.transactor, ctx, fixture.credentials, credentialRecord(t, options))
	}
	endpoint := trackingEndpoint(t, trackingEndpointOptions{})

	if due := fixture.due(t, endpoint); len(due) != 2 || due[0] != "carrier-x/1Z-A" || due[1] != "carrier-x/1Z-B" {
		t.Fatalf("due = %v, want 两份适用中的载运对象凭证", due)
	}
	if due := fixture.due(t, trackingEndpoint(t, trackingEndpointOptions{assigner: "carrier-y"})); len(due) != 0 {
		t.Fatalf("别的分配方的端点 due = %v, want 空", due)
	}
	if due := fixture.due(t, trackingEndpoint(t, trackingEndpointOptions{window: 48 * time.Hour})); len(due) != 0 {
		t.Fatalf("适用起点已出拉取期 due = %v, want 空", due)
	}
	if due := fixture.due(t, trackingEndpoint(t, trackingEndpointOptions{tenant: "tenant-2"})); len(due) != 0 {
		t.Fatalf("别的租户的端点 due = %v, want 空", due)
	}

	if err := fixture.pulls.RecordPull(ctx, ports.TrackingPullRecord{}); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatalf("无事务记问过应返回 ErrTransactionRequired，实得：%v", err)
	}
	// A 十分钟前问过（说不清那一格也算问过）：间隔三十分钟，这一拍不再问；B 没问过，照问。
	fixture.recordPull(t, endpoint, "carrier-x/1Z-A", credentialNow.Add(-10*time.Minute), outbound.AnswerUndetermined)
	if due := fixture.due(t, endpoint); len(due) != 1 || due[0] != "carrier-x/1Z-B" {
		t.Fatalf("A 刚问过之后 due = %v, want 只剩 B", due)
	}
	// 同一份凭证在别的源上的问过不算这个源的。
	if due := fixture.due(t, trackingEndpoint(t, trackingEndpointOptions{source: "SYN-AGGREGATOR"})); len(due) != 2 {
		t.Fatalf("另一个源 due = %v, want 两份都该问", due)
	}
	// 再记一笔覆盖上一笔：A 的问过挪到四十分钟前，满了间隔又该问；B 刚问过。久没问的 A 在前。
	fixture.recordPull(t, endpoint, "carrier-x/1Z-A", credentialNow.Add(-40*time.Minute), outbound.Accepted)
	fixture.recordPull(t, endpoint, "carrier-x/1Z-B", credentialNow.Add(-35*time.Minute), outbound.Accepted)
	if due := fixture.due(t, endpoint); len(due) != 2 || due[0] != "carrier-x/1Z-A" {
		t.Fatalf("都满了间隔 due = %v, want A 在前", due)
	}
	if due := fixture.due(t, trackingEndpoint(t, trackingEndpointOptions{limit: 1})); len(due) != 1 || due[0] != "carrier-x/1Z-A" {
		t.Fatalf("一拍上限一份 due = %v, want 只有最久没问的 A", due)
	}
}
