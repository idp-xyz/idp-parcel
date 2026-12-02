package application_test

import (
	"context"
	"sort"
	"strings"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/outbound"
)

// 本文件证出向编排（ADR-0090 的落点）：发起之前先落`已提交渠道`；处置格各译成交易上的哪一步；未配置与缺格不动状态。

type gatewayDouble struct {
	answer ports.LabelSubmissionOutcome
	calls  int
	seen   ports.LabelChannelRequest
	// missing 是适配器自查出的配置缺口（ports.LabelChannelReadiness）；空即配齐。
	missing []string
	// during 在渠道调用进行当中跑一次：用例拿它模拟「调用发出去之后调用方走了」。
	during func()
}

func (double *gatewayDouble) MissingConfiguration(ports.LabelChannelRequest) []string {
	return double.missing
}

func (double *gatewayDouble) SubmitLabelRequest(_ context.Context, request ports.LabelChannelRequest) (ports.LabelSubmissionOutcome, error) {
	double.calls++
	double.seen = request
	if double.during != nil {
		double.during()
	}
	return double.answer, nil
}

func (double *gatewayDouble) FetchLabelDocuments(context.Context, ports.LabelChannelRequest) (ports.LabelDocumentFetchOutcome, error) {
	return ports.LabelDocumentFetchOutcome{}, nil
}

func (double *gatewayDouble) QuerySubmission(context.Context, ports.LabelChannelRequest) (ports.LabelSubmissionQueryOutcome, error) {
	return ports.LabelSubmissionQueryOutcome{Support: ports.LabelChannelQueryNotOfferedByChannel}, nil
}

type endpointRegistryDouble struct {
	records map[string]ports.LabelChannelEndpointRecord
}

func (double *endpointRegistryDouble) Register(context.Context, domain.LabelChannelEndpoint, time.Time, string) (int64, error) {
	return 1, nil
}

func (double *endpointRegistryDouble) FindCurrent(_ context.Context, _ domain.TenantID, account domain.ChannelAccountReference) (ports.LabelChannelEndpointRecord, bool, error) {
	record, found := double.records[account.String()]
	return record, found, nil
}

func (double *endpointRegistryDouble) ListCurrent(context.Context, domain.TenantID) ([]ports.LabelChannelEndpointRecord, error) {
	return nil, nil
}

type contentSourceDouble struct {
	answer ports.LabelRequestContentAnswer
}

func (double contentSourceDouble) LoadLabelRequestContent(context.Context, domain.LabelChannelEndpoint, domain.LabelTransaction) (ports.LabelRequestContentAnswer, error) {
	return double.answer, nil
}

// resolverDouble 只认 SYNTH 这一家；gateway 可在构造之后换（作废的用例换成带作废口的那只）。
type resolverDouble struct{ gateway ports.LabelChannelGateway }

func (double *resolverDouble) GatewayFor(kind domain.LabelChannelKind) (ports.LabelChannelGateway, bool) {
	if kind.String() != "SYNTH" {
		return nil, false
	}
	return double.gateway, true
}

// stepsWithoutShell 直接把 06 编排当已套壳的步用：测试里没有事务。recordedUnder 记下记结果那一步拿到的上下文此刻的状态。
type stepsWithoutShell struct {
	inner         *application.LabelTransactionHandler
	recordedUnder *error
}

func (steps stepsWithoutShell) SubmitToChannel(ctx context.Context, command application.SubmitLabelTransactionCommand) (application.LabelTransactionResult, error) {
	return steps.inner.SubmitToChannel(ctx, command)
}

func (steps stepsWithoutShell) MarkResultUncertain(ctx context.Context, command application.MarkLabelResultUncertainCommand) (application.LabelTransactionResult, error) {
	return steps.inner.MarkResultUncertain(ctx, command)
}

func (steps stepsWithoutShell) RecordChannelResult(ctx context.Context, command application.RecordLabelChannelResultCommand) (application.LabelTransactionResult, error) {
	if steps.recordedUnder != nil {
		*steps.recordedUnder = ctx.Err()
	}
	if err := ctx.Err(); err != nil {
		return application.LabelTransactionResult{}, err
	}
	return steps.inner.RecordChannelResult(ctx, command)
}

type attacherWithoutShell struct {
	inner *application.AttachLabelDocumentHandler
}

func (attacher attacherWithoutShell) AttachLabelDocument(ctx context.Context, command application.AttachLabelDocumentCommand) (application.LabelTransactionResult, error) {
	return attacher.inner.Attach(ctx, command)
}

type dispatchFixture struct {
	base     *labelTransactionFixture
	handler  *application.DispatchLabelToChannelHandler
	gateway  *gatewayDouble
	registry *endpointRegistryDouble
	store    *labelDocumentStoreDouble
	content  *contentSourceDouble
	resolver *resolverDouble
	// recordedUnder 是记结果那一步拿到的上下文当时的状态；nil 即没被取消。
	recordedUnder *error
}

func newDispatchFixture(t *testing.T) *dispatchFixture {
	t.Helper()
	base, attach, store := newAttachFixture(t)
	gateway := &gatewayDouble{}
	registry := &endpointRegistryDouble{records: map[string]ports.LabelChannelEndpointRecord{}}
	content := &contentSourceDouble{answer: ports.LabelRequestContentAnswer{Outcome: ports.LabelRequestContentComplete, Content: ports.LabelRequestContent{
		Shipper:   ports.LabelPartyContent{Name: "SYN Hub", Street1: "1 Hub Rd", City: "Carson", Region: "CA", PostalCode: "90745", Country: "US"},
		Recipient: ports.LabelPartyContent{Name: "SYN Recipient", Street1: "2 Ave", City: "Austin", Region: "TX", PostalCode: "73301", Country: "US"},
		Parcels:   []ports.LabelParcelContent{{Parcel: base.parcels[0], WeightValue: "1", WeightUnit: "LB"}, {Parcel: base.parcels[1], WeightValue: "1", WeightUnit: "LB"}},
	}}}
	resolver := &resolverDouble{gateway: gateway}
	recordedUnder := new(error)
	handler, err := application.NewDispatchLabelToChannelHandler(application.DispatchLabelToChannelDeps{
		Transactions: base.repository,
		ByParcel:     transactionsByParcel{repository: base.repository},
		Endpoints:    registry,
		Content:      content,
		Gateways:     resolver,
		Steps:        stepsWithoutShell{inner: base.handler, recordedUnder: recordedUnder},
		Documents:    attacherWithoutShell{inner: attach},
		Clock:        fixedClock{at: handlerClockAt},
	})
	if err != nil {
		t.Fatalf("构造出向编排：%v", err)
	}
	return &dispatchFixture{base: base, handler: handler, gateway: gateway, registry: registry, store: store, content: content, resolver: resolver, recordedUnder: recordedUnder}
}

func (fixture *dispatchFixture) registerEndpoint(t *testing.T, transaction domain.LabelTransaction) {
	t.Helper()
	kind, _ := domain.NewLabelChannelKind("SYNTH")
	endpoint, err := domain.NewLabelChannelEndpoint(domain.LabelChannelEndpointSpec{
		Tenant: transaction.Tenant(), ChannelAccount: transaction.ChannelAccount(), Kind: kind,
		Endpoint: "https://synth.example/api", CredentialVar: "IDP_PARCEL_LABEL_TENANT_1__SYNTH", Timeout: 5 * time.Second,
		Settings: map[string]string{"mailClass": "SYN"},
	})
	if err != nil {
		t.Fatal(err)
	}
	fixture.registry.records[transaction.ChannelAccount().String()] = ports.LabelChannelEndpointRecord{Endpoint: endpoint, Revision: 1}
}

func (fixture *dispatchFixture) dispatch(t *testing.T, id string) application.LabelDispatchResult {
	t.Helper()
	result, err := fixture.handler.Dispatch(context.Background(), application.DispatchLabelToChannelCommand{
		Tenant: fixture.base.tenant, TransactionID: mustValue(t, domain.NewLabelTransactionID, id),
	})
	if err != nil {
		t.Fatalf("dispatch: %v", err)
	}
	return result
}

// Covers: 受理——先落`已提交渠道`再调渠道（渠道看到的请求带端点取值与内容）；逐件结果与跟踪号记在交易上、交易级按逐件推成
// 成功；渠道交回的件经存放口落本体、记录带定位符。
func TestDispatchRecordsAnAcceptedAnswerWithItsDocuments(t *testing.T) {
	fixture := newDispatchFixture(t)
	transaction := fixture.base.mustEstablish(t, "LT-1")
	fixture.registerEndpoint(t, transaction)
	image := []byte("%PDF-1.4 label")
	digest, _ := domain.DigestLabelDocumentBody(image)
	fixture.gateway.answer = ports.LabelSubmissionOutcome{
		Outcome: outbound.Accept(), ChannelReference: "TRACK-1", DocumentAvailability: ports.LabelDocumentsReturnedWithSubmission,
		ParcelOutcomes: []ports.LabelChannelParcelOutcome{
			{Parcel: fixture.base.parcels[0], HasResult: true, Accepted: true, Identifier: "TRACK-1"},
			{Parcel: fixture.base.parcels[1], HasResult: true, Accepted: true, Identifier: "TRACK-2"},
		},
		Documents: []ports.LabelDocument{{Role: "LABEL", Format: "PDF", Granularity: domain.LabelDocumentPerParcel, CoveredParcels: fixture.base.parcels[:1], Digest: digest.String(), Content: image}},
	}

	result := fixture.dispatch(t, "LT-1")
	if result.Outcome() != application.LabelDispatchResultRecorded || result.Disposition() != outbound.Accepted {
		t.Fatalf("outcome = %s disposition = %s", result.Outcome(), result.Disposition())
	}
	if fixture.gateway.calls != 1 || fixture.gateway.seen.Settings["mailClass"] != "SYN" || fixture.gateway.seen.Content.Recipient.City != "Austin" {
		t.Fatalf("渠道看到的请求 = %+v（调用 %d 次）", fixture.gateway.seen, fixture.gateway.calls)
	}
	saved := fixture.base.repository.stored[transaction.ID()]
	if saved.State() != domain.LabelTransactionSucceeded || len(saved.ParcelResults()) != 2 || saved.ParcelResults()[1].Identifier().String() != "TRACK-2" {
		t.Fatalf("交易 = %s %+v", saved.State(), saved.ParcelResults())
	}
	if documents := saved.LabelDocuments(); len(documents) != 1 || !documents[0].BodyStored() || documents[0].Digest() != digest {
		t.Fatalf("载荷记录 = %+v", documents)
	}
	if _, stored := fixture.store.stored[digest.String()]; !stored {
		t.Fatal("本体没落进存放口")
	}
}

// Covers: `答案未确定`只标不确定、不重发（ADR-0090 决定二）；拒绝记成失败、逐件带原因；`确证未受理`也定成失败好让重试
// 交易指得回来。
func TestDispatchTranslatesTheOtherDispositions(t *testing.T) {
	cases := []struct {
		name    string
		answer  ports.LabelSubmissionOutcome
		outcome application.LabelDispatchOutcome
		state   domain.LabelTransactionState
	}{
		{"undetermined", ports.LabelSubmissionOutcome{Outcome: outbound.Undetermined()}, application.LabelDispatchResultUncertain, domain.LabelTransactionResultUncertain},
		{"rejected", ports.LabelSubmissionOutcome{Outcome: outbound.Reject("HTTP 400: bad ZIP")}, application.LabelDispatchResultRecorded, domain.LabelTransactionFailed},
		{"proven not accepted", ports.LabelSubmissionOutcome{Outcome: outbound.NotAccepted("connection refused")}, application.LabelDispatchResultRecorded, domain.LabelTransactionFailed},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			fixture := newDispatchFixture(t)
			transaction := fixture.base.mustEstablish(t, "LT-1")
			fixture.registerEndpoint(t, transaction)
			fixture.gateway.answer = testCase.answer

			result := fixture.dispatch(t, "LT-1")
			if result.Outcome() != testCase.outcome {
				t.Fatalf("outcome = %s, want %s", result.Outcome(), testCase.outcome)
			}
			saved := fixture.base.repository.stored[transaction.ID()]
			if saved.State() != testCase.state {
				t.Fatalf("state = %s, want %s", saved.State(), testCase.state)
			}
			if testCase.state == domain.LabelTransactionFailed && saved.ParcelResults()[0].Reason().String() == "" {
				t.Fatal("失败的逐件结果没带原因")
			}
		})
	}
}

// Covers: 逐件调用的渠道在说不清之前已经交出了第一件的面单——交易标`结果不确定`，那一张的件照收、面单号写进实据，
// 操作员照它录结果时用得上；不因为整笔说不清就把买到的那张丢掉。
func TestDispatchKeepsWhatTheChannelAlreadyIssuedWhenTheAnswerTurnsUncertain(t *testing.T) {
	fixture := newDispatchFixture(t)
	transaction := fixture.base.mustEstablish(t, "LT-1")
	fixture.registerEndpoint(t, transaction)
	image := []byte("%PDF-1.4 first label")
	digest, _ := domain.DigestLabelDocumentBody(image)
	fixture.gateway.answer = ports.LabelSubmissionOutcome{
		Outcome:        outbound.Undetermined(),
		ParcelOutcomes: []ports.LabelChannelParcelOutcome{{Parcel: fixture.base.parcels[0], HasResult: true, Accepted: true, Identifier: "TRACK-1"}},
		Documents:      []ports.LabelDocument{{Role: "LABEL", Format: "PDF", Granularity: domain.LabelDocumentPerParcel, CoveredParcels: fixture.base.parcels[:1], Digest: digest.String(), Content: image}},
	}

	result := fixture.dispatch(t, "LT-1")
	if result.Outcome() != application.LabelDispatchResultUncertain {
		t.Fatalf("outcome = %s, want RESULT_UNCERTAIN", result.Outcome())
	}
	if want := "labels already issued before the answer became uncertain: " + fixture.base.parcels[0].String() + "=TRACK-1"; result.Evidence() != want {
		t.Fatalf("evidence = %q, want %q", result.Evidence(), want)
	}
	saved := fixture.base.repository.stored[transaction.ID()]
	if saved.State() != domain.LabelTransactionResultUncertain || len(saved.ParcelResults()) != 0 {
		t.Fatalf("交易 = %s %+v，want 结果不确定且不记逐件结果", saved.State(), saved.ParcelResults())
	}
	if documents := saved.LabelDocuments(); len(documents) != 1 || documents[0].Digest() != digest {
		t.Fatalf("载荷记录 = %+v，want 已交出的那一张照收", documents)
	}
	if returned, present := result.Step().Transaction(); !present || len(returned.LabelDocuments()) != 1 {
		t.Fatal("回执里的交易没带上刚收的件")
	}
}

// Covers: 渠道调用发出去之后调用方走了（操作员关了页面，请求的上下文被取消）——渠道已经把面单卖出来，结果照样记在交易上，
// 不因取消而丢。
func TestDispatchStillRecordsTheAnswerWhenTheCallerLeavesDuringTheChannelCall(t *testing.T) {
	fixture := newDispatchFixture(t)
	transaction := fixture.base.mustEstablish(t, "LT-1")
	fixture.registerEndpoint(t, transaction)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	fixture.gateway.during = cancel
	fixture.gateway.answer = ports.LabelSubmissionOutcome{
		Outcome: outbound.Accept(),
		ParcelOutcomes: []ports.LabelChannelParcelOutcome{
			{Parcel: fixture.base.parcels[0], HasResult: true, Accepted: true, Identifier: "TRACK-1"},
			{Parcel: fixture.base.parcels[1], HasResult: true, Accepted: true, Identifier: "TRACK-2"},
		},
	}

	result, err := fixture.handler.Dispatch(ctx, application.DispatchLabelToChannelCommand{
		Tenant: fixture.base.tenant, TransactionID: mustValue(t, domain.NewLabelTransactionID, "LT-1"),
	})
	if err != nil || result.Outcome() != application.LabelDispatchResultRecorded {
		t.Fatalf("outcome = %s err = %v, want RESULT_RECORDED", result.Outcome(), err)
	}
	if ctx.Err() == nil || *fixture.recordedUnder != nil {
		t.Fatalf("调用方的上下文 = %v，记结果那一步的上下文 = %v；want 前者已取消、后者没有", ctx.Err(), *fixture.recordedUnder)
	}
	if saved := fixture.base.repository.stored[transaction.ID()]; saved.State() != domain.LabelTransactionSucceeded || len(saved.ParcelResults()) != 2 {
		t.Fatalf("交易 = %s %+v", saved.State(), saved.ParcelResults())
	}
}

// Covers: 未配置与缺格都在改状态之前拦——交易仍是`已建立`、渠道零次调用；端点登了而适配器自查出没配齐（凭据变量没有值、
// 固定取值没登全）同样是未配置，缺的列出来；另一笔不在`已建立`的交易按状态门答。
func TestDispatchStopsBeforeSubmittingWhenItCannotSend(t *testing.T) {
	fixture := newDispatchFixture(t)
	transaction := fixture.base.mustEstablish(t, "LT-1")

	unconfigured := fixture.dispatch(t, "LT-1")
	if unconfigured.Outcome() != application.LabelDispatchChannelNotConfigured {
		t.Fatalf("outcome = %s, want CHANNEL_NOT_CONFIGURED", unconfigured.Outcome())
	}

	fixture.registerEndpoint(t, transaction)
	fixture.gateway.missing = []string{"credential variable IDP_PARCEL_LABEL_TENANT_1__SYNTH"}
	halfConfigured := fixture.dispatch(t, "LT-1")
	if halfConfigured.Outcome() != application.LabelDispatchChannelNotConfigured || len(halfConfigured.Missing()) != 1 || halfConfigured.Missing()[0] != "credential variable IDP_PARCEL_LABEL_TENANT_1__SYNTH" {
		t.Fatalf("outcome = %s missing = %v, want CHANNEL_NOT_CONFIGURED 并列出缺的凭据变量", halfConfigured.Outcome(), halfConfigured.Missing())
	}
	fixture.gateway.missing = nil

	fixture.content.answer = ports.LabelRequestContentAnswer{Outcome: ports.LabelRequestContentIncomplete, Missing: []string{"recipient.street1"}}
	incomplete := fixture.dispatch(t, "LT-1")
	if incomplete.Outcome() != application.LabelDispatchContentIncomplete || incomplete.Missing()[0] != "recipient.street1" {
		t.Fatalf("outcome = %s missing = %v", incomplete.Outcome(), incomplete.Missing())
	}
	if fixture.gateway.calls != 0 || fixture.base.repository.stored[transaction.ID()].State() != domain.LabelTransactionEstablished {
		t.Fatal("拦在发起之前的两格改了状态或调了渠道")
	}

	fixture.base.mustSubmit(t, "LT-1")
	refused := fixture.dispatch(t, "LT-1")
	if refused.Outcome() != application.LabelDispatchStepRefused || refused.Step().Outcome() != application.LabelTransactionStepNotAdmitted {
		t.Fatalf("outcome = %s step = %s", refused.Outcome(), refused.Step().Outcome())
	}
}

// transactionsByParcel 在内存仓储上答「这件包裹关联着哪些交易」，按交易标识排稳。
type transactionsByParcel struct {
	repository *labelTransactionRepositoryDouble
}

func (view transactionsByParcel) ListByCoveredParcel(_ context.Context, _ domain.TenantID, parcel domain.DeclaredParcelID) ([]domain.LabelTransaction, error) {
	var covering []domain.LabelTransaction
	for _, transaction := range view.repository.stored {
		for _, covered := range transaction.CoveredParcels() {
			if covered == parcel {
				covering = append(covering, transaction)
				break
			}
		}
	}
	sort.Slice(covering, func(left, right int) bool { return covering[left].ID().String() < covering[right].ID().String() })
	return covering, nil
}

// Covers: dox/contexts/parcel-shipment.md 发往渠道——发起之前逐件核覆盖的包裹在别的交易上的面单。重试交易照抄原交易的
// 覆盖：原交易上两件都已买到，这一笔不发、逐件点名是哪张面单在哪笔交易上，渠道零次调用、状态不动。其中一件的面单被渠道
// 作废之后只剩另一件拦着；两件都作废才放行。`替代`关系指回的那一笔不算。别的交易渠道结果还没定的也拦。
func TestDispatchDoesNotBuyASecondLabelForAParcelThatStillHoldsOne(t *testing.T) {
	fixture := newDispatchFixture(t)
	base := fixture.base
	first := base.mustEstablish(t, "LT-1")
	fixture.registerEndpoint(t, first)
	base.mustSubmit(t, "LT-1")
	base.mustRecordResult(t, "LT-1", domain.LabelTransactionSucceeded, true)

	linked := func(id string, kind domain.LabelTransactionLinkKind) {
		t.Helper()
		command := base.establishCommand(t, id)
		command.PriorTransactionID, command.PriorLinkKind = first.ID(), kind
		result, err := base.handler.Establish(context.Background(), command)
		if err != nil || result.Outcome() != application.LabelTransactionApplied {
			t.Fatalf("建立 %s：%q %v", id, result.Outcome(), err)
		}
	}
	linked("LT-2-RETRY", domain.LabelTransactionRetry)
	refused := fixture.dispatch(t, "LT-2-RETRY")
	if refused.Outcome() != application.LabelDispatchParcelAlreadyLabelled || len(refused.Missing()) != 2 ||
		!strings.Contains(refused.Missing()[0], base.parcels[0].String()) || !strings.Contains(refused.Missing()[0], "CN-1") || !strings.Contains(refused.Missing()[0], "LT-1") ||
		!strings.Contains(refused.Missing()[1], base.parcels[1].String()) || !strings.Contains(refused.Missing()[1], "CN-2") {
		t.Fatalf("outcome = %s missing = %v，want PARCEL_ALREADY_LABELLED 并逐件点名", refused.Outcome(), refused.Missing())
	}
	if fixture.gateway.calls != 0 || base.repository.stored[mustValue(t, domain.NewLabelTransactionID, "LT-2-RETRY")].State() != domain.LabelTransactionEstablished {
		t.Fatal("拦下的这一笔改了状态或调了渠道")
	}

	voidLabel := func(parcels ...domain.DeclaredParcelID) {
		t.Helper()
		voided, err := base.repository.stored[first.ID()].AppendFollowUpAction(domain.FollowUpActionSpec{
			Kind: domain.ChannelVoidAction, Parcels: parcels,
			Reason: mustValue(t, domain.NewChannelResultReasonReference, "SYN-VOID"), OccurredAt: handlerClockAt.Add(2 * time.Hour),
		})
		if err != nil {
			t.Fatalf("作废：%v", err)
		}
		base.repository.stored[first.ID()] = voided
	}
	voidLabel(base.parcels[0])
	half := fixture.dispatch(t, "LT-2-RETRY")
	if half.Outcome() != application.LabelDispatchParcelAlreadyLabelled || len(half.Missing()) != 1 || !strings.Contains(half.Missing()[0], base.parcels[1].String()) {
		t.Fatalf("一件作废之后应只剩另一件拦着：%s %v", half.Outcome(), half.Missing())
	}

	linked("LT-3-REPLACEMENT", domain.LabelTransactionReplacement)
	fixture.gateway.answer = ports.LabelSubmissionOutcome{Outcome: outbound.Undetermined()}
	replacing := fixture.dispatch(t, "LT-3-REPLACEMENT")
	if replacing.Outcome() != application.LabelDispatchResultUncertain || fixture.gateway.calls != 1 {
		t.Fatalf("换单指回的那一笔不该拦着：%s（渠道调用 %d 次）", replacing.Outcome(), fixture.gateway.calls)
	}

	voidLabel(base.parcels[1])
	pending := fixture.dispatch(t, "LT-2-RETRY")
	if pending.Outcome() != application.LabelDispatchParcelAlreadyLabelled || len(pending.Missing()) != 2 || !strings.Contains(pending.Missing()[0], "LT-3-REPLACEMENT") ||
		!strings.Contains(pending.Missing()[0], "no settled channel result") || fixture.gateway.calls != 1 {
		t.Fatalf("另一笔渠道结果还没定时也该拦：%s %v（渠道调用 %d 次）", pending.Outcome(), pending.Missing(), fixture.gateway.calls)
	}
}
