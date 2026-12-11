package application_test

import (
	"context"
	"strings"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/outbound"
)

// 本文件证渠道交接清单的两只编排：哪些面单进得了清单、清单各步的状态门、发往渠道时各处置格落成清单上的哪一步。面单交易
// 用领域造好直接放进内存仓储，清单仓储是 labelManifestRepositoryDouble，没有事务。

var manifestAt = time.Date(2026, 12, 2, 8, 0, 0, 0, time.UTC)

// labelManifestRepositoryDouble 照端口的代数作答：Insert 撞键答假，Save 库里不在 from 那一格答假。
type labelManifestRepositoryDouble struct {
	stored map[string]domain.LabelManifest
	order  []string
	locked []string
}

func newLabelManifestRepositoryDouble() *labelManifestRepositoryDouble {
	return &labelManifestRepositoryDouble{stored: map[string]domain.LabelManifest{}}
}

func (double *labelManifestRepositoryDouble) FindByID(_ context.Context, tenant domain.TenantID, id domain.LabelManifestID) (domain.LabelManifest, bool, error) {
	manifest, found := double.stored[id.String()]
	if !found || manifest.Tenant() != tenant {
		return domain.LabelManifest{}, false, nil
	}
	return manifest, true, nil
}

func (double *labelManifestRepositoryDouble) LockChannelAccount(_ context.Context, _ domain.TenantID, account domain.ChannelAccountReference) error {
	double.locked = append(double.locked, account.String())
	return nil
}

func (double *labelManifestRepositoryDouble) Insert(_ context.Context, manifest domain.LabelManifest) (bool, error) {
	if _, exists := double.stored[manifest.ID().String()]; exists {
		return false, nil
	}
	double.stored[manifest.ID().String()] = manifest
	double.order = append(double.order, manifest.ID().String())
	return true, nil
}

func (double *labelManifestRepositoryDouble) Save(_ context.Context, manifest domain.LabelManifest, from domain.LabelManifestState) (bool, error) {
	current, exists := double.stored[manifest.ID().String()]
	if !exists || current.State() != from {
		return false, nil
	}
	double.stored[manifest.ID().String()] = manifest
	return true, nil
}

func (double *labelManifestRepositoryDouble) ListOccupied(_ context.Context, _ domain.TenantID, entries []domain.LabelManifestEntry) ([]ports.LabelManifestOccupation, error) {
	var occupied []ports.LabelManifestOccupation
	for _, id := range double.order {
		manifest := double.stored[id]
		if manifest.State() == domain.LabelManifestRejected {
			continue
		}
		for _, listed := range manifest.Entries() {
			for _, wanted := range entries {
				if listed.Transaction() == wanted.Transaction() && listed.Parcel() == wanted.Parcel() {
					occupied = append(occupied, ports.LabelManifestOccupation{Transaction: listed.Transaction(), Parcel: listed.Parcel(), Manifest: manifest.ID()})
				}
			}
		}
	}
	return occupied, nil
}

func (double *labelManifestRepositoryDouble) List(context.Context, domain.ShipmentReadScope, int) ([]ports.LabelManifestListing, error) {
	return nil, nil
}

var _ ports.LabelManifestRepository = (*labelManifestRepositoryDouble)(nil)

// manifesterDouble 是带清单口的渠道适配器替身：只答预置的那一格，记下收到的请求。
type manifesterDouble struct {
	gatewayDouble
	// inFlight 在清单调用进行当中跑一次：用例拿它模拟「调用还没回来，有人先录了结果」。
	inFlight func()
	answer   ports.LabelManifestOutcome
	seen     ports.LabelManifestRequest
	calls    int
	missing  []string
}

func (double *manifesterDouble) SubmitManifest(_ context.Context, request ports.LabelManifestRequest) (ports.LabelManifestOutcome, error) {
	double.calls++
	double.seen = request
	if double.inFlight != nil {
		double.inFlight()
	}
	return double.answer, nil
}

func (double *manifesterDouble) MissingManifestConfiguration(ports.LabelManifestRequest) []string {
	return double.missing
}

// manifestStepsWithoutShell 直接把清单编排当已套壳的步用：测试里没有事务。
type manifestStepsWithoutShell struct {
	inner *application.LabelManifestHandler
}

func (steps manifestStepsWithoutShell) SubmitToChannel(ctx context.Context, command application.LabelManifestStepCommand) (application.LabelManifestResult, error) {
	return steps.inner.SubmitToChannel(ctx, command)
}

func (steps manifestStepsWithoutShell) MarkResultUncertain(ctx context.Context, command application.LabelManifestStepCommand) (application.LabelManifestResult, error) {
	return steps.inner.MarkResultUncertain(ctx, command)
}

func (steps manifestStepsWithoutShell) RecordResult(ctx context.Context, command application.RecordLabelManifestResultCommand) (application.LabelManifestResult, error) {
	return steps.inner.RecordResult(ctx, command)
}

type manifestFixture struct {
	tenant       domain.TenantID
	manifests    *labelManifestRepositoryDouble
	transactions *labelTransactionRepositoryDouble
	documents    *labelDocumentStoreDouble
	registry     *endpointRegistryDouble
	resolver     *resolverDouble
	manifester   *manifesterDouble
	handler      *application.LabelManifestHandler
	dispatch     *application.DispatchLabelManifestHandler
}

func newManifestFixture(t *testing.T) *manifestFixture {
	t.Helper()
	fixture := &manifestFixture{
		tenant:       mustValue(t, domain.NewTenantID, "SYN-TENANT-01"),
		manifests:    newLabelManifestRepositoryDouble(),
		transactions: newLabelTransactionRepositoryDouble(),
		documents:    newLabelDocumentStoreDouble(),
		registry:     &endpointRegistryDouble{records: map[string]ports.LabelChannelEndpointRecord{}},
		manifester:   &manifesterDouble{},
	}
	fixture.resolver = &resolverDouble{gateway: fixture.manifester}
	handler, err := application.NewLabelManifestHandler(application.LabelManifestDeps{
		Manifests: fixture.manifests, Transactions: fixture.transactions, Documents: fixture.documents, Clock: fixedClock{at: manifestAt},
	})
	if err != nil {
		t.Fatal(err)
	}
	fixture.handler = handler
	fixture.dispatch, err = application.NewDispatchLabelManifestHandler(application.DispatchLabelManifestDeps{
		Manifests: fixture.manifests, Endpoints: fixture.registry, Gateways: fixture.resolver,
		Steps: manifestStepsWithoutShell{inner: handler}, Clock: fixedClock{at: manifestAt},
	})
	if err != nil {
		t.Fatal(err)
	}
	return fixture
}

// settled 放进一笔各件都受理的面单交易：渠道账号与渠道服务方按参数给，面单号是「交易号/包裹」。
func (fixture *manifestFixture) settled(t *testing.T, transactionID, account, provider string, parcels ...string) {
	t.Helper()
	covered := make([]domain.DeclaredParcelID, 0, len(parcels))
	results := make([]domain.LabelTransactionParcelResultSpec, 0, len(parcels))
	for _, parcel := range parcels {
		id := mustValue(t, domain.NewDeclaredParcelID, parcel)
		covered = append(covered, id)
		results = append(results, domain.LabelTransactionParcelResultSpec{
			Parcel: id, Accepted: true, Identifier: mustValue(t, domain.NewChannelParcelIdentifier, transactionID+"/"+parcel),
		})
	}
	established, err := domain.EstablishLabelTransaction(domain.EstablishLabelTransactionSpec{
		Tenant:                 fixture.tenant,
		ID:                     mustValue(t, domain.NewLabelTransactionID, transactionID),
		CoveredParcels:         covered,
		ChannelAccount:         mustValue(t, domain.NewChannelAccountReference, account),
		AccountHolder:          mustValue(t, domain.NewChannelAccountHolderReference, "SYN-PARTY-HOLDER"),
		ServiceProvider:        mustValue(t, domain.NewChannelServiceProviderReference, provider),
		SettlementCounterparty: mustValue(t, domain.NewSettlementCounterpartyReference, "SYN-PARTY-SETTLEMENT"),
		Contract:               mustValue(t, domain.NewChannelContractReference, "SYN-CONTRACT"),
		Rate:                   mustValue(t, domain.NewChannelRateReference, "SYN-RATE"),
		ResponsibilityBasis:    mustValue(t, domain.NewResponsibilityBasisSnapshotReference, "SYN-BASIS"),
		EstablishedAt:          manifestAt.Add(-time.Hour),
	})
	if err != nil {
		t.Fatalf("建立面单交易：%v", err)
	}
	submitted, err := established.SubmitToChannel(manifestAt.Add(-50 * time.Minute))
	if err != nil {
		t.Fatalf("提交渠道：%v", err)
	}
	recorded, err := submitted.RecordChannelResult(domain.RecordChannelResultSpec{
		Outcome: domain.LabelTransactionSucceeded, ParcelResults: results, ObservedAt: manifestAt.Add(-40 * time.Minute),
	})
	if err != nil {
		t.Fatalf("记录渠道结果：%v", err)
	}
	fixture.transactions.stored[recorded.ID()] = recorded
}

func (fixture *manifestFixture) command(t *testing.T, id string, labels ...[2]string) application.EstablishLabelManifestCommand {
	t.Helper()
	command := application.EstablishLabelManifestCommand{
		Tenant: fixture.tenant, ID: mustValue(t, domain.NewLabelManifestID, id),
		ChannelAccount: mustValue(t, domain.NewChannelAccountReference, "SYN-CHANNEL-ACCOUNT"),
		HandoverDate:   "2026-12-03", EntryPostalCode: "90745",
		Origin: domain.LabelManifestOrigin{Street: "1 SYN Hub Rd", City: "Carson", Region: "CA", PostalCode: "90745"},
	}
	for _, label := range labels {
		command.Labels = append(command.Labels, application.LabelManifestLabel{
			Transaction: mustValue(t, domain.NewLabelTransactionID, label[0]), Parcel: mustValue(t, domain.NewDeclaredParcelID, label[1]),
		})
	}
	return command
}

func (fixture *manifestFixture) step(t *testing.T, id string) application.LabelManifestStepCommand {
	t.Helper()
	return application.LabelManifestStepCommand{Tenant: fixture.tenant, ID: mustValue(t, domain.NewLabelManifestID, id)}
}

func (fixture *manifestFixture) registerEndpoint(t *testing.T) {
	t.Helper()
	endpoint, err := domain.NewLabelChannelEndpoint(domain.LabelChannelEndpointSpec{
		Tenant: fixture.tenant, ChannelAccount: mustValue(t, domain.NewChannelAccountReference, "SYN-CHANNEL-ACCOUNT"),
		Kind: mustValue(t, domain.NewLabelChannelKind, "SYNTH"), Endpoint: "https://channel.syn.example",
		CredentialVar: "IDP_PARCEL_LABEL_SYN_TENANT_01__SYNTH", Timeout: 5 * time.Second, Settings: map[string]string{"k": "v"},
	})
	if err != nil {
		t.Fatalf("渠道端点夹具：%v", err)
	}
	fixture.registry.records["SYN-CHANNEL-ACCOUNT"] = ports.LabelChannelEndpointRecord{Endpoint: endpoint, Revision: 1, RegisteredAt: manifestAt}
}

// Covers: dox/contexts/parcel-shipment.md「面单交易与继续尝试」——建立清单。成立的清单抄下各张面单的渠道面单号与渠道服务方；
// 同一标识再建原样读回；没有这笔交易、交易属别的渠道账号、那一件没有受理的面单、面单已在渠道上作废或被换单替代、各笔的
// 渠道服务方不是同一个、面单已列在另一张没被拒绝的清单上，各自点名那一张答未受理；日期不成形同样未受理。建立先取渠道
// 账号的锁。
func TestALabelManifestListsOnlyLiveLabelsOfOneChannelAccount(t *testing.T) {
	fixture := newManifestFixture(t)
	fixture.settled(t, "LBL-1", "SYN-CHANNEL-ACCOUNT", "SYN-PARTY-CHANNEL", "PCL-1", "PCL-2")
	fixture.settled(t, "LBL-2", "SYN-CHANNEL-ACCOUNT", "SYN-PARTY-CHANNEL", "PCL-3")
	fixture.settled(t, "LBL-OTHER-ACCOUNT", "SYN-OTHER-ACCOUNT", "SYN-PARTY-CHANNEL", "PCL-4")
	fixture.settled(t, "LBL-OTHER-PROVIDER", "SYN-CHANNEL-ACCOUNT", "SYN-PARTY-OTHER", "PCL-5")

	established, err := fixture.handler.Establish(context.Background(), fixture.command(t, "MF-1", [2]string{"LBL-1", "PCL-1"}, [2]string{"LBL-2", "PCL-3"}))
	if err != nil || established.Outcome() != application.LabelManifestApplied {
		t.Fatalf("建立：%s %q %v", established.Outcome(), established.Refusal(), err)
	}
	manifest, _ := established.Manifest()
	entries := manifest.Entries()
	if manifest.State() != domain.LabelManifestEstablished || manifest.ServiceProvider().String() != "SYN-PARTY-CHANNEL" || len(entries) != 2 ||
		entries[0].Identifier().String() != "LBL-1/PCL-1" || entries[1].Identifier().String() != "LBL-2/PCL-3" ||
		manifest.HandoverDate() != "2026-12-03" || !manifest.EstablishedAt().Equal(manifestAt) {
		t.Fatalf("清单 = %+v", manifest)
	}
	if again, err := fixture.handler.Establish(context.Background(), fixture.command(t, "MF-1", [2]string{"LBL-1", "PCL-2"})); err != nil ||
		again.Outcome() != application.LabelManifestAlreadyApplied {
		t.Fatalf("同一标识再建：%s %v", again.Outcome(), err)
	}

	voided, err := fixture.transactions.stored[mustValue(t, domain.NewLabelTransactionID, "LBL-1")].AppendFollowUpAction(domain.FollowUpActionSpec{
		Kind: domain.ChannelVoidAction, Parcels: []domain.DeclaredParcelID{mustValue(t, domain.NewDeclaredParcelID, "PCL-2")},
		Reason: mustValue(t, domain.NewChannelResultReasonReference, "SYN-REASON"), OccurredAt: manifestAt.Add(-10 * time.Minute),
	})
	if err != nil {
		t.Fatalf("渠道作废：%v", err)
	}
	fixture.transactions.stored[voided.ID()] = voided
	fixture.settled(t, "LBL-REPLACED", "SYN-CHANNEL-ACCOUNT", "SYN-PARTY-CHANNEL", "PCL-6")
	replaced, err := fixture.transactions.stored[mustValue(t, domain.NewLabelTransactionID, "LBL-REPLACED")].AppendFollowUpAction(domain.FollowUpActionSpec{
		Kind: domain.ChannelReplacementAction, Parcels: []domain.DeclaredParcelID{mustValue(t, domain.NewDeclaredParcelID, "PCL-6")},
		Reason: mustValue(t, domain.NewChannelResultReasonReference, "SYN-REASON"), OccurredAt: manifestAt.Add(-10 * time.Minute),
	})
	if err != nil {
		t.Fatalf("换单替代：%v", err)
	}
	fixture.transactions.stored[replaced.ID()] = replaced
	if len(fixture.manifests.locked) == 0 || fixture.manifests.locked[0] != "SYN-CHANNEL-ACCOUNT" {
		t.Fatalf("建立没有先取渠道账号的锁：%v", fixture.manifests.locked)
	}

	manifestCauses := map[string][2]string{
		"no such transaction":   {"册上没有面单交易 LBL-MISSING", "labels"},
		"voided at the channel": {"包裹 PCL-2 在面单交易 LBL-1 上的面单已在渠道作废", "labels"},
		"already on a manifest": {"包裹 PCL-1（面单交易 LBL-1）已经列在清单 MF-1 上", "labels"},
	}
	for name, testCase := range map[string]struct {
		command application.EstablishLabelManifestCommand
		names   string
	}{
		"no such transaction":   {fixture.command(t, "MF-X", [2]string{"LBL-MISSING", "PCL-1"}), "LBL-MISSING"},
		"another account":       {fixture.command(t, "MF-X", [2]string{"LBL-OTHER-ACCOUNT", "PCL-4"}), "another channel account"},
		"no accepted label":     {fixture.command(t, "MF-X", [2]string{"LBL-2", "PCL-9"}), "PCL-9"},
		"voided at the channel": {fixture.command(t, "MF-X", [2]string{"LBL-1", "PCL-2"}), "voided"},
		"replaced by a label":   {fixture.command(t, "MF-X", [2]string{"LBL-REPLACED", "PCL-6"}), "replaced by another label"},
		"another provider":      {fixture.command(t, "MF-X", [2]string{"LBL-2", "PCL-3"}, [2]string{"LBL-OTHER-PROVIDER", "PCL-5"}), "another channel service provider"},
		"already on a manifest": {fixture.command(t, "MF-X", [2]string{"LBL-1", "PCL-1"}), "MF-1"},
		"no labels":             {fixture.command(t, "MF-X"), "at least one label"},
		"listed twice":          {fixture.command(t, "MF-X", [2]string{"LBL-OTHER-PROVIDER", "PCL-5"}, [2]string{"LBL-OTHER-PROVIDER", "PCL-5"}), "listed twice"},
		"malformed handover day": {func() application.EstablishLabelManifestCommand {
			c := fixture.command(t, "MF-X", [2]string{"LBL-OTHER-PROVIDER", "PCL-5"})
			c.HandoverDate = "12/03/2026"
			return c
		}(), "YYYY-MM-DD"},
	} {
		refused, err := fixture.handler.Establish(context.Background(), testCase.command)
		if err != nil || refused.Outcome() != application.LabelManifestNotAccepted || !strings.Contains(refused.Refusal(), testCase.names) {
			t.Errorf("%s: %s %q %v，want 未受理并点名 %q", name, refused.Outcome(), refused.Refusal(), err, testCase.names)
		}
		// 英文原话之外每一格都带一句中文原因：管理台示给录入的人的是它。
		if refused.NotAcceptedCause() == "" {
			t.Errorf("%s: 未受理没带原因", name)
		}
		if want, pinned := manifestCauses[name]; pinned && (refused.NotAcceptedCause() != want[0] || refused.NotAcceptedField() != want[1]) {
			t.Errorf("%s: 原因与那一格 = %q / %q, want %q / %q", name, refused.NotAcceptedCause(), refused.NotAcceptedField(), want[0], want[1])
		}
	}
	if len(fixture.manifests.stored) != 1 {
		t.Fatalf("未受理却落了清单：%d 张", len(fixture.manifests.stored))
	}
}

// Covers: 手工路——人在渠道门户办完之后照回执录入。受理带清单号与清单文件，文件本体进存放口、摘要记在清单上，录入人
// 与原件同记；定局之后不再收结果；被拒绝的清单放出它列的面单，可以进另一张；录入人与原件只给一样、受理不带清单号、
// 拒绝不带原因都未受理。
func TestALabelManifestResultIsRecordedOnceAndARejectionFreesItsLabels(t *testing.T) {
	fixture := newManifestFixture(t)
	fixture.settled(t, "LBL-1", "SYN-CHANNEL-ACCOUNT", "SYN-PARTY-CHANNEL", "PCL-1")
	if _, err := fixture.handler.Establish(context.Background(), fixture.command(t, "MF-1", [2]string{"LBL-1", "PCL-1"})); err != nil {
		t.Fatal(err)
	}
	entry := application.ManualLabelEntry{EnteredBy: "SYN-OPERATOR", Original: "SYN-PORTAL-RECEIPT-1"}
	id := mustValue(t, domain.NewLabelManifestID, "MF-1")

	for name, command := range map[string]application.RecordLabelManifestResultCommand{
		"half an entry trail":    {Tenant: fixture.tenant, ID: id, Accepted: true, ChannelReference: "SYN-MANIFEST-9", ObservedAt: manifestAt, Entry: application.ManualLabelEntry{EnteredBy: "SYN-OPERATOR"}},
		"accepted, no reference": {Tenant: fixture.tenant, ID: id, Accepted: true, ObservedAt: manifestAt, Entry: entry},
		"rejected, no reason":    {Tenant: fixture.tenant, ID: id, ObservedAt: manifestAt, Entry: entry},
		"no observed time":       {Tenant: fixture.tenant, ID: id, Accepted: true, ChannelReference: "SYN-MANIFEST-9", Entry: entry},
	} {
		if refused, err := fixture.handler.RecordResult(context.Background(), command); err != nil || refused.Outcome() != application.LabelManifestNotAccepted {
			t.Errorf("%s: %s %v，want 未受理", name, refused.Outcome(), err)
		}
	}

	rejected, err := fixture.handler.RecordResult(context.Background(), application.RecordLabelManifestResultCommand{
		Tenant: fixture.tenant, ID: id, Reason: "SYN-DATE-NOT-ACCEPTED", ObservedAt: manifestAt, Entry: entry,
	})
	if err != nil || rejected.Outcome() != application.LabelManifestApplied {
		t.Fatalf("录入拒绝：%s %v", rejected.Outcome(), err)
	}
	if again, err := fixture.handler.RecordResult(context.Background(), application.RecordLabelManifestResultCommand{
		Tenant: fixture.tenant, ID: id, Accepted: true, ChannelReference: "SYN-MANIFEST-9", ObservedAt: manifestAt, Entry: entry,
	}); err != nil || again.Outcome() != application.LabelManifestStepNotAdmitted {
		t.Fatalf("定局之后再录：%s %v", again.Outcome(), err)
	}

	second, err := fixture.handler.Establish(context.Background(), fixture.command(t, "MF-2", [2]string{"LBL-1", "PCL-1"}))
	if err != nil || second.Outcome() != application.LabelManifestApplied {
		t.Fatalf("被拒绝的清单没放出面单：%s %q %v", second.Outcome(), second.Refusal(), err)
	}
	accepted, err := fixture.handler.RecordResult(context.Background(), application.RecordLabelManifestResultCommand{
		Tenant: fixture.tenant, ID: mustValue(t, domain.NewLabelManifestID, "MF-2"), Accepted: true, ChannelReference: " SYN-MANIFEST-9 ",
		ObservedAt: manifestAt, Entry: entry,
		Document: &application.LabelManifestDocumentUpload{Format: mustValue(t, domain.NewLabelDocumentFormat, "PDF"), MediaType: "application/pdf", Body: []byte("%PDF-SYN")},
	})
	if err != nil || accepted.Outcome() != application.LabelManifestApplied {
		t.Fatalf("录入受理：%s %q %v", accepted.Outcome(), accepted.Refusal(), err)
	}
	manifest, _ := accepted.Manifest()
	settlement, settled := manifest.Settlement()
	wantDigest, _ := domain.DigestLabelDocumentBody([]byte("%PDF-SYN"))
	if !settled || manifest.State() != domain.LabelManifestAccepted || settlement.Reference.String() != "SYN-MANIFEST-9" ||
		settlement.DocumentDigest != wantDigest || settlement.DocumentFormat.String() != "PDF" ||
		settlement.EnteredBy != "SYN-OPERATOR" || settlement.Original != "SYN-PORTAL-RECEIPT-1" {
		t.Fatalf("定局 = %+v（settled = %v）", settlement, settled)
	}
	if fixture.documents.storeCalls != 1 || fixture.documents.provenance[wantDigest.String()].EnteredBy != "SYN-OPERATOR" {
		t.Fatalf("清单文件本体没按录入人与原件存下：%d 次", fixture.documents.storeCalls)
	}
}

// Covers: 发往渠道——没登渠道端点、适配器自查出缺口、渠道没有清单口，都在改状态之前拦下、一次调用都不发；发起之前先把
// `已发往渠道`落下；渠道受理记清单号与文件，拒绝与请求没到渠道记成已拒绝并带原因，说不清只标结果不确定、不重发，受理却
// 没带清单号同样按说不清；发过一次的清单不再发第二次。
func TestDispatchingALabelManifestFollowsTheChannelsDisposition(t *testing.T) {
	prepare := func(t *testing.T) *manifestFixture {
		fixture := newManifestFixture(t)
		fixture.settled(t, "LBL-1", "SYN-CHANNEL-ACCOUNT", "SYN-PARTY-CHANNEL", "PCL-1", "PCL-2")
		if _, err := fixture.handler.Establish(context.Background(), fixture.command(t, "MF-1", [2]string{"LBL-1", "PCL-1"}, [2]string{"LBL-1", "PCL-2"})); err != nil {
			t.Fatal(err)
		}
		return fixture
	}

	fixture := prepare(t)
	unconfigured, err := fixture.dispatch.Dispatch(context.Background(), fixture.step(t, "MF-1"))
	if err != nil || unconfigured.Outcome() != application.LabelManifestDispatchChannelNotConfigured {
		t.Fatalf("没登端点：%s %v", unconfigured.Outcome(), err)
	}
	fixture.registerEndpoint(t)
	fixture.manifester.missing = []string{"credential variable IDP_PARCEL_LABEL_SYN_TENANT_01__SYNTH"}
	if missing, err := fixture.dispatch.Dispatch(context.Background(), fixture.step(t, "MF-1")); err != nil ||
		missing.Outcome() != application.LabelManifestDispatchChannelNotConfigured || len(missing.Missing()) != 1 {
		t.Fatalf("适配器自查出缺口：%s %v %v", missing.Outcome(), missing.Missing(), err)
	}
	fixture.resolver.gateway = &gatewayDouble{}
	if notOffered, err := fixture.dispatch.Dispatch(context.Background(), fixture.step(t, "MF-1")); err != nil ||
		notOffered.Outcome() != application.LabelManifestDispatchNotOfferedByChannel {
		t.Fatalf("渠道没有清单口：%s %v", notOffered.Outcome(), err)
	}
	if fixture.manifester.calls != 0 || fixture.manifests.stored["MF-1"].State() != domain.LabelManifestEstablished {
		t.Fatalf("拦在发起之前的几格动了清单或调了渠道：%d 次，状态 %s", fixture.manifester.calls, fixture.manifests.stored["MF-1"].State())
	}

	fixture.resolver.gateway, fixture.manifester.missing = fixture.manifester, nil
	fixture.manifester.answer = ports.LabelManifestOutcome{
		Outcome: outbound.Accept(), ChannelReference: "SYN-MANIFEST-1",
		Document: ports.LabelDocument{Role: "MANIFEST", Format: "PDF", Content: []byte("%PDF-SYN-FORM")},
	}
	recorded, err := fixture.dispatch.Dispatch(context.Background(), fixture.step(t, "MF-1"))
	if err != nil || recorded.Outcome() != application.LabelManifestDispatchResultRecorded || recorded.Disposition() != outbound.Accepted {
		t.Fatalf("渠道受理：%s / %s %v", recorded.Outcome(), recorded.Disposition(), err)
	}
	seen := fixture.manifester.seen
	if seen.Manifest.String() != "MF-1" || len(seen.Identifiers) != 2 || seen.Identifiers[0] != "LBL-1/PCL-1" || seen.HandoverDate != "2026-12-03" ||
		seen.EntryPostalCode != "90745" || seen.Origin.Region != "CA" || seen.Settings["k"] != "v" ||
		seen.Configuration.EndpointReference() != "https://channel.syn.example" {
		t.Fatalf("交给渠道的请求 = %+v", seen)
	}
	manifest := fixture.manifests.stored["MF-1"]
	settlement, _ := manifest.Settlement()
	if _, submitted := manifest.SubmittedAt(); !submitted || manifest.State() != domain.LabelManifestAccepted ||
		settlement.Reference.String() != "SYN-MANIFEST-1" || settlement.DocumentFormat.String() != "PDF" || settlement.EnteredBy != "" ||
		fixture.documents.storeCalls != 1 {
		t.Fatalf("受理之后的清单 = %s / %+v", manifest.State(), settlement)
	}
	if again, err := fixture.dispatch.Dispatch(context.Background(), fixture.step(t, "MF-1")); err != nil ||
		again.Outcome() != application.LabelManifestDispatchStepRefused || fixture.manifester.calls != 1 {
		t.Fatalf("发过的清单再发：%s %v（渠道被调 %d 次）", again.Outcome(), err, fixture.manifester.calls)
	}

	for name, testCase := range map[string]struct {
		answer  ports.LabelManifestOutcome
		outcome application.LabelManifestDispatchOutcome
		state   domain.LabelManifestState
		reason  string
	}{
		"rejected":                   {ports.LabelManifestOutcome{Outcome: outbound.Reject("HTTP 400: tracking number already manifested")}, application.LabelManifestDispatchResultRecorded, domain.LabelManifestRejected, "already manifested"},
		"not taken":                  {ports.LabelManifestOutcome{Outcome: outbound.NotAccepted("token endpoint answered HTTP 401")}, application.LabelManifestDispatchResultRecorded, domain.LabelManifestRejected, "HTTP 401"},
		"undetermined":               {ports.LabelManifestOutcome{Outcome: outbound.Undetermined()}, application.LabelManifestDispatchResultUncertain, domain.LabelManifestResultUncertain, ""},
		"accepted without reference": {ports.LabelManifestOutcome{Outcome: outbound.Accept()}, application.LabelManifestDispatchResultUncertain, domain.LabelManifestResultUncertain, ""},
	} {
		fixture := prepare(t)
		fixture.registerEndpoint(t)
		fixture.manifester.answer = testCase.answer
		result, err := fixture.dispatch.Dispatch(context.Background(), fixture.step(t, "MF-1"))
		manifest := fixture.manifests.stored["MF-1"]
		settlement, _ := manifest.Settlement()
		if err != nil || result.Outcome() != testCase.outcome || manifest.State() != testCase.state || !strings.Contains(settlement.Reason, testCase.reason) {
			t.Errorf("%s: %s / %s / %q %v", name, result.Outcome(), manifest.State(), settlement.Reason, err)
		}
		if again, _ := fixture.dispatch.Dispatch(context.Background(), fixture.step(t, "MF-1")); again.Outcome() != application.LabelManifestDispatchStepRefused || fixture.manifester.calls != 1 {
			t.Errorf("%s: 之后又发了一次（渠道被调 %d 次）", name, fixture.manifester.calls)
		}
	}
}

// Covers: 渠道调用进行当中有人先录了结果——连接器的结果被状态门挡回，渠道已经给出的清单号不跟着丢：写进这一步答复的
// 实据里，清单上留的是人录的那一份。
func TestAManifestNumberIssuedDuringAPreemptedDispatchIsReportedNotLost(t *testing.T) {
	fixture := newManifestFixture(t)
	fixture.settled(t, "LBL-1", "SYN-CHANNEL-ACCOUNT", "SYN-PARTY-CHANNEL", "PCL-1")
	if _, err := fixture.handler.Establish(context.Background(), fixture.command(t, "MF-1", [2]string{"LBL-1", "PCL-1"})); err != nil {
		t.Fatal(err)
	}
	fixture.registerEndpoint(t)
	fixture.manifester.answer = ports.LabelManifestOutcome{Outcome: outbound.Accept(), ChannelReference: "SYN-MANIFEST-FROM-CHANNEL"}
	fixture.manifester.inFlight = func() {
		entered, err := fixture.handler.RecordResult(context.Background(), application.RecordLabelManifestResultCommand{
			Tenant: fixture.tenant, ID: mustValue(t, domain.NewLabelManifestID, "MF-1"), Reason: "SYN-ENTERED-BY-HAND", ObservedAt: manifestAt,
			Entry: application.ManualLabelEntry{EnteredBy: "SYN-OPERATOR", Original: "SYN-PORTAL-RECEIPT-1"},
		})
		if err != nil || entered.Outcome() != application.LabelManifestApplied {
			t.Errorf("调用当中的手工录入：%s %v", entered.Outcome(), err)
		}
	}
	result, err := fixture.dispatch.Dispatch(context.Background(), fixture.step(t, "MF-1"))
	if err != nil || result.Outcome() != application.LabelManifestDispatchStepRefused || result.Disposition() != outbound.Accepted ||
		!strings.Contains(result.Evidence(), "SYN-MANIFEST-FROM-CHANNEL") {
		t.Fatalf("被抢先定局的发往渠道：%s / %s / %q %v", result.Outcome(), result.Disposition(), result.Evidence(), err)
	}
	if fixture.manifests.stored["MF-1"].State() != domain.LabelManifestRejected {
		t.Fatalf("清单 = %s，want 人录的那一份（已拒绝）", fixture.manifests.stored["MF-1"].State())
	}
}
