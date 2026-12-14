package application_test

import (
	"context"
	"errors"
	"slices"
	"strconv"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// Covers: UC-PS-001 步骤 1、2、3A、3B、3C — 先保全来源再判定归属，且只有本产品对整个准入
// 范围持有生产权威之后才建立委托。
func TestSubmitEstablishesSubmittedRequestAfterPreservingSource(t *testing.T) {
	fixture := newFixture(t)

	result, err := fixture.handler.Handle(context.Background(), fixture.command(t))
	if err != nil {
		t.Fatalf("handle: %v", err)
	}

	if result.Outcome() != application.OutcomeSubmitted {
		t.Fatalf("outcome = %q, want SUBMITTED", result.Outcome())
	}
	// 取号排在建单答「已建成」之后（ADR-0355 决定三「取号只发生在确定要落单的那一步」），记号与建单同在守卫那一笔里。
	if got, want := fixture.calls, []string{
		"preserve-source", "decide-ownership", "record-ownership", "insert-request", "issue-document-number", "record-document-number",
	}; !slices.Equal(got, want) {
		t.Fatalf("call order = %v, want %v", got, want)
	}

	stored, found := fixture.requests.stored(t, fixture.identity(t))
	if !found {
		t.Fatal("no shipment request was stored for the submitted source")
	}
	if stored.State() != domain.ShipmentRequestSubmitted {
		t.Fatalf("stored state = %q, want SUBMITTED", stored.State())
	}
	if stored.AcceptanceDecisionTask().IsComplete() {
		t.Fatal("submission completed the acceptance decision task")
	}
	requestID, present := result.ShipmentRequestID()
	if !present || requestID != stored.ShipmentRequestID() {
		t.Fatal("result does not reference the stored request")
	}
}

// Covers: UC-PS-001 结果语义 — 同一逻辑请求的重放返回原结果，而不是造出第二份委托。
//
// Covers: `AT-PS-003`「同一逻辑请求以相同内容重试 → 返回原结果……不创建第二份来源、
// 归属记录或委托」的编排半边。数据库级唯一性（并发重放挤过内存判重时的最后一道）属
// 持久化半边，仍阻断于 Bento 闸门（ADR-0017/0026），此处钉不了也不冒领。
func TestSubmitReplayReturnsExistingResultWithoutASecondRequest(t *testing.T) {
	fixture := newFixture(t)
	ctx := context.Background()

	first, err := fixture.handler.Handle(ctx, fixture.command(t))
	if err != nil {
		t.Fatalf("first handle: %v", err)
	}
	fixture.calls = nil

	replay, err := fixture.handler.Handle(ctx, fixture.command(t))
	if err != nil {
		t.Fatalf("replay handle: %v", err)
	}

	if replay.Outcome() != application.OutcomeExistingResult {
		t.Fatalf("replay outcome = %q, want EXISTING_RESULT", replay.Outcome())
	}
	replayed, present := replay.ShipmentRequestID()
	original, _ := first.ShipmentRequestID()
	if !present || replayed != original {
		t.Fatal("replay returned a different shipment request")
	}
	if fixture.requests.insertCount != 1 {
		t.Fatalf("insert count = %d, want 1", fixture.requests.insertCount)
	}
	if fixture.ownership.decideCount != 1 {
		t.Fatalf("replay decided ownership again: %d decisions", fixture.ownership.decideCount)
	}
	// 「已有结果」一行：已经形成生产归属时返回原归属结果——建单所据的那一次，不是重发这一刻再判的。
	decision, carried := replay.OwnershipDecision()
	if !carried || decision.DecisionID().String() != "decision-1" {
		t.Fatalf("replay ownership = %v (carried %v), want the original decision-1", decision.DecisionID(), carried)
	}
}

// Covers: UC-PS-001 一致性幂等与并发 — occurredAt/receivedAt 不同仍算重放，只追加这次观察；
// 它不重新保全、不重新判定，也不覆盖原始来源事实。
func TestSubmitReplayAppendsTheObservationWithoutOverwriting(t *testing.T) {
	fixture := newFixture(t)
	ctx := context.Background()

	if _, err := fixture.handler.Handle(ctx, fixture.command(t)); err != nil {
		t.Fatalf("first handle: %v", err)
	}

	later := fixture.command(t)
	later.OccurredAt = later.OccurredAt.Add(time.Hour)
	later.ReceivedAt = later.ReceivedAt.Add(time.Hour)

	replay, err := fixture.handler.Handle(ctx, later)
	if err != nil {
		t.Fatalf("later handle: %v", err)
	}

	if replay.Outcome() != application.OutcomeExistingResult {
		t.Fatalf("outcome = %q, want EXISTING_RESULT; timestamps must not reclassify a replay", replay.Outcome())
	}
	if got := len(fixture.sources.observations); got != 1 {
		t.Fatalf("appended observations = %d, want 1", got)
	}
	observed := fixture.sources.observations[0]
	if !observed.OccurredAt().Equal(later.OccurredAt) || !observed.ReceivedAt().Equal(later.ReceivedAt) {
		t.Fatalf("appended observation carries %v/%v, want the later timestamps", observed.OccurredAt(), observed.ReceivedAt())
	}

	preserved, _ := fixture.sources.stored(t, fixture.identity(t))
	if !preserved.OccurredAt().Equal(time.Date(2026, 8, 7, 10, 0, 0, 0, time.UTC)) {
		t.Fatalf("the observation overwrote the preserved source: %v", preserved.OccurredAt())
	}
	if fixture.sources.preserveCount != 1 {
		t.Fatalf("preserve count = %d, want 1", fixture.sources.preserveCount)
	}
}

// Covers: UC-PS-001 结果语义 — 同一逻辑身份携带不同的规范化载荷是冲突，绝不是第二份委托。
//
// Covers: `AT-PS-004`「同一逻辑请求身份携带不同内容 → 返回冲突或进入受控纠正；原始提交
// 和原决定不被覆盖」——本用例钉「冲突且原件不被覆盖」这一支；受控纠正是或语义的另一支，
// 其接入契约属实例半边（`PAR-INT-01`），不在此冒领。
func TestSubmitConflictPreservesTheOriginalWithoutBuilding(t *testing.T) {
	fixture := newFixture(t)
	ctx := context.Background()

	if _, err := fixture.handler.Handle(ctx, fixture.command(t)); err != nil {
		t.Fatalf("first handle: %v", err)
	}

	changed := fixture.command(t)
	changed.PayloadDigest = mustValue(t, domain.NewPayloadDigest, "digest-2")
	conflict, err := fixture.handler.Handle(ctx, changed)
	if err != nil {
		t.Fatalf("conflicting handle: %v", err)
	}

	if conflict.Outcome() != application.OutcomeIngressConflict {
		t.Fatalf("outcome = %q, want INGRESS_CONFLICT", conflict.Outcome())
	}
	if fixture.requests.insertCount != 1 {
		t.Fatalf("a conflict created a second request: %d inserts", fixture.requests.insertCount)
	}
	preserved, _ := fixture.sources.stored(t, fixture.identity(t))
	if preserved.Digest().String() != "digest-1" {
		t.Fatalf("conflict overwrote the preserved payload: %q", preserved.Digest())
	}
}

// Covers: PBC-04 / ADR-0031 — Insert 答「已存在」不是技术错误。同内容按重放规则答已有结果，
// 且不追加观察：走到这一格时本次已经 Preserve 过自己那一份。同一来源身份的续办在守卫里一次一路，
// 这一格只剩守卫之外的写入能撞上，用例让读委托读空一次来走到它。
func TestSubmitConcurrentInsertAlreadyExistsReturnsExistingResultWithoutAppendingObservation(t *testing.T) {
	fixture := newFixture(t)
	ctx := context.Background()

	first, err := fixture.handler.Handle(ctx, fixture.command(t))
	if err != nil {
		t.Fatalf("first handle: %v", err)
	}
	firstID, present := first.ShipmentRequestID()
	if !present {
		t.Fatal("first submit did not name a shipment request")
	}
	fixture.calls = nil
	fixture.sources.missPreservedOnce = true
	fixture.requests.missesOnFind = 2

	concurrent, err := fixture.handler.Handle(ctx, fixture.command(t))
	if err != nil {
		t.Fatalf("concurrent handle: %v", err)
	}
	if concurrent.Outcome() != application.OutcomeExistingResult {
		t.Fatalf("outcome = %q, want EXISTING_RESULT", concurrent.Outcome())
	}
	replayed, present := concurrent.ShipmentRequestID()
	if !present || replayed != firstID {
		t.Fatal("concurrent insert conflict did not name the existing request")
	}
	if got := len(fixture.sources.observations); got != 0 {
		t.Fatalf("appended observations = %d, want 0", got)
	}
	if fixture.requests.insertCount != 2 {
		t.Fatalf("insert attempts = %d, want 2", fixture.requests.insertCount)
	}
	if len(fixture.requests.records) != 1 {
		t.Fatalf("stored requests = %d, want 1", len(fixture.requests.records))
	}
}

// Covers: ADR-0031 入口条件 — 「已存在」不是终局的已有结果；内容不同仍答接入冲突。
func TestSubmitConcurrentInsertAlreadyExistsWithDifferentContentIsIngressConflict(t *testing.T) {
	fixture := newFixture(t)
	ctx := context.Background()

	if _, err := fixture.handler.Handle(ctx, fixture.command(t)); err != nil {
		t.Fatalf("first handle: %v", err)
	}
	fixture.sources.missPreservedOnce = true
	fixture.requests.missesOnFind = 2

	changed := fixture.command(t)
	changed.PayloadDigest = mustValue(t, domain.NewPayloadDigest, "digest-2")
	result, err := fixture.handler.Handle(ctx, changed)
	if err != nil {
		t.Fatalf("concurrent handle: %v", err)
	}
	if result.Outcome() != application.OutcomeIngressConflict {
		t.Fatalf("outcome = %q, want INGRESS_CONFLICT", result.Outcome())
	}
	if got := len(fixture.sources.observations); got != 0 {
		t.Fatalf("appended observations = %d, want 0", got)
	}
	preserved, _ := fixture.sources.stored(t, fixture.identity(t))
	if preserved.Digest().String() != "digest-1" {
		t.Fatalf("concurrent preserve overwrote the original: %q", preserved.Digest())
	}
}

// Covers: UC-PS-001 结果语义与首发试点叠加条件 — 三种拒绝彼此分明。暂停回答的是本产品此刻
// 是否接新活，而不是范围归谁，所以它不得被报成归属未决。
//
// Covers: `AT-PS-010`「试点准入规则排除整份委托 → 不建立委托接受或拒绝决定……否则保持
// 生产归属未决」——三分支各断不建单且回报归属决定与闸门理由。真实权威方与交接证据属
// 实例半边（`PAR-GOV-03..07` 待登记），不构成此处的洞。
func TestSubmitFormsNoRequestWhenThisProductLacksAuthority(t *testing.T) {
	cases := map[string]struct {
		authority domain.ProductionAuthorityKind
		control   domain.AdmissionControl
		want      application.SubmitOutcome
	}{
		"other authority":  {domain.ProductionAuthorityOther, domain.AdmissionControlOpen, application.OutcomeOtherProductionAuthority},
		"unresolved":       {domain.ProductionAuthorityUnresolved, domain.AdmissionControlOpen, application.OutcomeOwnershipUnresolved},
		"admission paused": {domain.ProductionAuthorityIDPParcel, domain.AdmissionControlPaused, application.OutcomeAdmissionPaused},
	}

	for name, testCase := range cases {
		t.Run(name, func(t *testing.T) {
			fixture := newFixture(t)
			fixture.ownership.authority = testCase.authority
			fixture.ownership.control = testCase.control

			result, err := fixture.handler.Handle(context.Background(), fixture.command(t))
			if err != nil {
				t.Fatalf("handle: %v", err)
			}

			if result.Outcome() != testCase.want {
				t.Fatalf("outcome = %q, want %q", result.Outcome(), testCase.want)
			}
			if _, present := result.ShipmentRequestID(); present {
				t.Fatal("a refusal named a shipment request")
			}
			if decision, present := result.OwnershipDecision(); !present || decision.Authority() != testCase.authority {
				t.Fatal("a refusal did not report the ownership decision behind it")
			}
			if len(result.GateBlockReasons()) == 0 {
				t.Fatal("a refusal reported no gate block reason")
			}
			if fixture.requests.insertCount != 0 {
				t.Fatalf("a request was built without production authority: %d inserts", fixture.requests.insertCount)
			}
			if _, found := fixture.sources.stored(t, fixture.identity(t)); !found {
				t.Fatal("the source was not preserved even though ownership was evaluated")
			}
		})
	}
}

// Covers: UC-PS-001 步骤 3B「其他权威时安全交接并返回渠道中立关联」与 `AT-PS-010`「已明确其他当前
// 权威且可安全交接时交给该权威」——ADR-0128 决定二：归属凭接管记录判为`其他权威`之后，编排把完整
// 拟受理范围投递给那个权威、观察确认、经 AssessSafeHandoff 形成评估并记到决定上；完整且范围相符的
// 确认才答「非本产品归属结束」，确认引用就是返回给调用方的渠道中立关联。委托照旧不建。
func TestSubmitHandsTheScopeToTheOtherAuthorityAndReturnsItsConfirmation(t *testing.T) {
	fixture := newFixture(t)
	fixture.ownership.authority = domain.ProductionAuthorityOther

	result, err := fixture.handler.Handle(context.Background(), fixture.command(t))
	if err != nil {
		t.Fatalf("handle: %v", err)
	}

	if result.Outcome() != application.OutcomeOtherProductionAuthority {
		t.Fatalf("outcome = %q, want OTHER_PRODUCTION_AUTHORITY", result.Outcome())
	}
	if got, want := fixture.calls, []string{"preserve-source", "decide-ownership", "deliver-handoff", "record-ownership"}; !slices.Equal(got, want) {
		t.Fatalf("call order = %v, want %v", got, want)
	}
	if fixture.requests.insertCount != 0 {
		t.Fatalf("a request was built for a scope another authority owns: %d inserts", fixture.requests.insertCount)
	}

	if len(fixture.handoff.deliveries) != 1 {
		t.Fatalf("deliveries = %d, want exactly one", len(fixture.handoff.deliveries))
	}
	delivery := fixture.handoff.deliveries[0]
	if delivery.Scope != fixture.command(t).AdmissionScope {
		t.Fatalf("delivered scope = %v; the handoff must carry the complete admission scope", delivery.Scope)
	}
	if delivery.TargetAuthority.String() != "other-authority-1" {
		t.Fatalf("delivered to %q, want the authority the decision named", delivery.TargetAuthority)
	}
	if delivery.AttemptID.String() == "" {
		t.Fatal("the delivery carried no attempt identity")
	}

	decision, present := result.OwnershipDecision()
	if !present || decision.Authority() != domain.ProductionAuthorityOther {
		t.Fatal("the result did not carry the other-authority decision")
	}
	assessment, recorded := decision.SafeHandoff()
	if !recorded || assessment.Status() != domain.SafeHandoffConfirmed {
		t.Fatalf("safe handoff = %#v, %t; want a confirmed assessment on the decision", assessment, recorded)
	}
	if confirmation, ok := assessment.ConfirmationReference(); !ok || confirmation.String() != "confirmation-1" {
		t.Fatalf("confirmation reference = %v, %t; want the channel-neutral link the other authority issued", confirmation, ok)
	}
	if stop, ok := decision.HandoffReference(); !ok || stop.String() != "handoff-1" {
		t.Fatalf("stop evidence = %v, %t; the handoff step must not touch HandoffRef", stop, ok)
	}
	if assessment.AttemptID() != delivery.AttemptID {
		t.Fatal("the assessment was formed for a different attempt than the one delivered")
	}
}

// Covers: UC-PS-001 步骤 3B「权威或交接无法确定时保持生产归属未决」与结果行「生产归属未决」要携带
// 「安全续办引用」——ADR-0128 决定三：接管记录在、但交接观察不是完整且范围相符的确认，归属决定仍是
// `其他权威`，结果落「生产归属未决」，未决原因取评估的原因格、续办引用取评估的续办引用；出向通道
// 未配置走同一条路、自成一格，不冒充成功。
func TestSubmitKeepsOwnershipUnresolvedWhenTheHandoffIsNotConfirmed(t *testing.T) {
	confirmation := mustValue(t, domain.NewHandoffConfirmationReference, "confirmation-1")
	cases := map[string]struct {
		observe    func(ports.ProductionHandoffDelivery) ports.ProductionHandoffObservation
		wantReason domain.HandoffUnresolvedReason
	}{
		"partial confirmation": {
			observe: func(delivery ports.ProductionHandoffDelivery) ports.ProductionHandoffObservation {
				return ports.ProductionHandoffObservation{
					Observation:          domain.HandoffObservationPartialConfirmation,
					ConfirmedScopeDigest: mustValue(t, domain.NewAdmissionScopeDigest, "half-of-scope-1"),
					ConfirmationRef:      confirmation,
				}
			},
			wantReason: domain.HandoffUnresolvedPartialConfirmation,
		},
		"timed out": {
			observe: func(ports.ProductionHandoffDelivery) ports.ProductionHandoffObservation {
				return ports.ProductionHandoffObservation{Observation: domain.HandoffObservationTimedOut}
			},
			wantReason: domain.HandoffUnresolvedTimedOut,
		},
		"confirmation cannot be queried": {
			observe: func(delivery ports.ProductionHandoffDelivery) ports.ProductionHandoffObservation {
				return ports.ProductionHandoffObservation{
					Observation:          domain.HandoffObservationQueryUnavailable,
					ConfirmedScopeDigest: delivery.Scope.Digest(),
					ConfirmationRef:      confirmation,
				}
			},
			wantReason: domain.HandoffUnresolvedQueryUnavailable,
		},
		"target failure": {
			observe: func(ports.ProductionHandoffDelivery) ports.ProductionHandoffObservation {
				return ports.ProductionHandoffObservation{Observation: domain.HandoffObservationFailed}
			},
			wantReason: domain.HandoffUnresolvedTargetFailure,
		},
		"channel unconfigured": {
			observe: func(ports.ProductionHandoffDelivery) ports.ProductionHandoffObservation {
				return ports.ProductionHandoffObservation{Observation: domain.HandoffObservationChannelUnconfigured}
			},
			wantReason: domain.HandoffUnresolvedChannelUnconfigured,
		},
		"complete confirmation of a different scope": {
			observe: func(ports.ProductionHandoffDelivery) ports.ProductionHandoffObservation {
				return ports.ProductionHandoffObservation{
					Observation:          domain.HandoffObservationCompleteConfirmation,
					ConfirmedScopeDigest: mustValue(t, domain.NewAdmissionScopeDigest, "scope-9"),
					ConfirmationRef:      confirmation,
					QueryRef:             mustValue(t, domain.NewHandoffQueryReference, "query-1"),
					EffectiveAt:          time.Date(2026, 8, 7, 11, 30, 0, 0, time.UTC),
				}
			},
			wantReason: domain.HandoffUnresolvedScopeMismatch,
		},
	}

	for name, testCase := range cases {
		t.Run(name, func(t *testing.T) {
			fixture := newFixture(t)
			fixture.ownership.authority = domain.ProductionAuthorityOther
			fixture.handoff.observe = testCase.observe

			result, err := fixture.handler.Handle(context.Background(), fixture.command(t))
			if err != nil {
				t.Fatalf("handle: %v", err)
			}

			if result.Outcome() != application.OutcomeOwnershipUnresolved {
				t.Fatalf("outcome = %q, want OWNERSHIP_UNRESOLVED", result.Outcome())
			}
			if fixture.requests.insertCount != 0 {
				t.Fatalf("a request was built while the handoff stayed unresolved: %d inserts", fixture.requests.insertCount)
			}
			decision, present := result.OwnershipDecision()
			if !present || decision.Authority() != domain.ProductionAuthorityOther {
				t.Fatal("an unconfirmed handoff rewrote the ownership decision away from OTHER")
			}
			assessment, recorded := decision.SafeHandoff()
			if !recorded || assessment.Status() != domain.SafeHandoffUnresolved {
				t.Fatalf("safe handoff = %#v, %t; want an unresolved assessment on the decision", assessment, recorded)
			}
			if reason, ok := assessment.UnresolvedReason(); !ok || reason != testCase.wantReason {
				t.Fatalf("unresolved reason = %s, %t; want %s", reason, ok, testCase.wantReason)
			}
			if continuation, ok := assessment.ContinuationReference(); !ok || continuation.String() == "" {
				t.Fatal("an unresolved handoff carried no continuation reference")
			}
			if _, ok := assessment.ConfirmationReference(); ok {
				t.Fatal("an unresolved handoff exposed a confirmation reference as if it had succeeded")
			}
			if !slices.Contains(result.GateBlockReasons(), domain.FutureSubmissionOtherAuthority) {
				t.Fatalf("gate block reasons = %v, want OTHER_AUTHORITY among them", result.GateBlockReasons())
			}
		})
	}
}

// Covers: 交接只发生在归属已判为`其他权威`之后（ADR-0128 决定二「接管记录在前」）——本产品自己承接、
// 权威未决、以及本产品暂停准入三种决定都不投递：投递是对外动作、不可撤，没有对方可交或对方是谁都
// 不知道时发出去的是一笔两边都可能写的范围。
func TestSubmitDeliversNothingUnlessAnotherAuthorityOwnsTheScope(t *testing.T) {
	cases := map[string]struct {
		authority domain.ProductionAuthorityKind
		control   domain.AdmissionControl
	}{
		"this product":     {domain.ProductionAuthorityIDPParcel, domain.AdmissionControlOpen},
		"unresolved":       {domain.ProductionAuthorityUnresolved, domain.AdmissionControlOpen},
		"admission paused": {domain.ProductionAuthorityIDPParcel, domain.AdmissionControlPaused},
	}
	for name, testCase := range cases {
		t.Run(name, func(t *testing.T) {
			fixture := newFixture(t)
			fixture.ownership.authority = testCase.authority
			fixture.ownership.control = testCase.control

			if _, err := fixture.handler.Handle(context.Background(), fixture.command(t)); err != nil {
				t.Fatalf("handle: %v", err)
			}
			if len(fixture.handoff.deliveries) != 0 {
				t.Fatalf("deliveries = %d; nothing may be handed over without an established other authority", len(fixture.handoff.deliveries))
			}
		})
	}
}

// Covers: 依赖调不通不折成任何一格观察——出向通道自身坏了（对方应答译不进词表、本方调用失败）是
// 错误上抛；把它读成`超时`或`失败`会让一次本方故障看起来像对方的交接答复（ADR-0029 的分界）。
func TestSubmitSurfacesAHandoffChannelFailureRatherThanObservingIt(t *testing.T) {
	fixture := newFixture(t)
	fixture.ownership.authority = domain.ProductionAuthorityOther
	failure := errors.New("handoff channel unavailable")
	fixture.handoff.err = failure

	_, err := fixture.handler.Handle(context.Background(), fixture.command(t))
	if !errors.Is(err, failure) {
		t.Fatalf("error = %v, want the channel failure", err)
	}
	if fixture.requests.insertCount != 0 {
		t.Fatal("a request was built after the handoff channel failed")
	}
}

// Covers: UC-PS-001 步骤 3A 先于 3B — 立不起最小委托身份的输入不产生占位委托，也没有值得
// 拿去问权威的准入范围。
func TestSubmitWithoutDeclaredParcelsIsNotAccepted(t *testing.T) {
	fixture := newFixture(t)
	command := fixture.command(t)
	command.DeclaredParcelIDs = nil

	result, err := fixture.handler.Handle(context.Background(), command)
	if err != nil {
		t.Fatalf("handle: %v", err)
	}

	if result.Outcome() != application.OutcomeInputNotAccepted {
		t.Fatalf("outcome = %q, want INPUT_NOT_ACCEPTED", result.Outcome())
	}
	if fixture.ownership.decideCount != 0 {
		t.Fatal("ownership was decided for input that established no request identity")
	}
	if fixture.requests.insertCount != 0 {
		t.Fatalf("a placeholder request was created: %d inserts", fixture.requests.insertCount)
	}
	if _, found := fixture.sources.stored(t, fixture.identity(t)); !found {
		t.Fatal("unusable input discarded the preserved source")
	}
}

// Covers: UC-PS-001 — 一次查询不得泄露某个对象存在于另一个租户或客户范围里。
func TestSubmitIsolatesScopesSharingASourceRequestKey(t *testing.T) {
	fixture := newFixture(t)
	ctx := context.Background()

	if _, err := fixture.handler.Handle(ctx, fixture.command(t)); err != nil {
		t.Fatalf("first handle: %v", err)
	}

	neighbour := fixture.command(t)
	neighbour.Identity = sourceIdentity(t, "tenant-2", "customer-1", "source-a", "key-1")
	neighbour.ShipmentRequestID = mustValue(t, domain.NewShipmentRequestID, "request-2")

	result, err := fixture.handler.Handle(ctx, neighbour)
	if err != nil {
		t.Fatalf("neighbour handle: %v", err)
	}

	if result.Outcome() != application.OutcomeSubmitted {
		t.Fatalf("neighbour outcome = %q, want SUBMITTED", result.Outcome())
	}
	if fixture.requests.insertCount != 2 {
		t.Fatalf("insert count = %d, want 2 independent requests", fixture.requests.insertCount)
	}
}

// Covers: 本切片不得越过的边界 — 仓储失败不得被悄悄吞成一个业务结果。
func TestSubmitSurfacesPreservationFailureRatherThanDeciding(t *testing.T) {
	fixture := newFixture(t)
	failure := errors.New("preservation unavailable")
	fixture.sources.preserveErr = failure

	_, err := fixture.handler.Handle(context.Background(), fixture.command(t))
	if !errors.Is(err, failure) {
		t.Fatalf("error = %v, want the preservation failure", err)
	}
	if fixture.ownership.decideCount != 0 {
		t.Fatal("ownership was decided after the source failed to be preserved")
	}
}

type fixture struct {
	handler   *application.SubmitShipmentRequestHandler
	sources   *sourceRepositoryDouble
	requests  *shipmentRequestRepositoryDouble
	ownership *ownershipAuthorityDouble
	answers   *submissionAnswersDouble
	handoff   *handoffChannelDouble
	numbers   *documentNumberIssuerDouble
	calls     []string
}

func newFixture(t *testing.T) *fixture {
	t.Helper()
	value := &fixture{}
	record := func(name string) { value.calls = append(value.calls, name) }

	value.sources = &sourceRepositoryDouble{records: map[domain.SourceIdentity]domain.SourceSubmissionFingerprint{}, record: record}
	value.requests = &shipmentRequestRepositoryDouble{records: map[domain.SourceIdentity]domain.ShipmentRequest{}, record: record}
	value.ownership = &ownershipAuthorityDouble{
		t:         t,
		authority: domain.ProductionAuthorityIDPParcel,
		control:   domain.AdmissionControlOpen,
		record:    record,
	}
	value.answers = &submissionAnswersDouble{record: record}
	value.handoff = &handoffChannelDouble{t: t, record: record}
	value.numbers = &documentNumberIssuerDouble{record: record}
	value.handler = application.NewSubmitShipmentRequestHandler(
		value.sources,
		value.requests,
		value.ownership,
		value.answers,
		sequentialGuard{},
		value.handoff,
		&identityFactoryDouble{},
		fixedClock{at: time.Date(2026, 8, 7, 12, 0, 0, 0, time.UTC)},
		value.numbers,
		value.requests,
	)
	return value
}

func (value *fixture) identity(t *testing.T) domain.SourceIdentity {
	t.Helper()
	return sourceIdentity(t, "tenant-1", "customer-1", "source-a", "key-1")
}

func (value *fixture) command(t *testing.T) application.SubmitShipmentRequestCommand {
	t.Helper()
	scope, err := domain.NewAdmissionScope(
		mustValue(t, domain.NewAdmissionScopeReference, "scope-ref-1"),
		mustValue(t, domain.NewAdmissionScopeDigest, "scope-1"),
	)
	if err != nil {
		t.Fatalf("new admission scope: %v", err)
	}
	return application.SubmitShipmentRequestCommand{
		Identity:          value.identity(t),
		PayloadDigest:     mustValue(t, domain.NewPayloadDigest, "digest-1"),
		OccurredAt:        time.Date(2026, 8, 7, 10, 0, 0, 0, time.UTC),
		ReceivedAt:        time.Date(2026, 8, 7, 10, 0, 1, 0, time.UTC),
		BatchID:           mustValue(t, domain.NewSubmissionBatchID, "batch-1"),
		ShipmentRequestID: mustValue(t, domain.NewShipmentRequestID, "request-1"),
		DeclaredParcelIDs: []domain.DeclaredParcelID{mustValue(t, domain.NewDeclaredParcelID, "parcel-1")},
		AdmissionScope:    scope,
		ExpectedRevision:  mustValue(t, domain.NewProductionOwnershipRevision, "rev-1"),
	}
}

// rejectPrior 让夹具里已建的委托真经领域越过拒绝边界（先例：supplementableRequestStore）：
// 假状态挡不住 EstablishPriorRequestLink 的互证，也证明不了编排读回的是那份终态。
func (value *fixture) rejectPrior(t *testing.T) domain.ShipmentRequest {
	t.Helper()
	prior, found := value.requests.stored(t, value.identity(t))
	if !found {
		t.Fatal("no prior request to reject")
	}
	rejected, err := prior.RejectByAuthority(domain.ActiveRejectionSpec{
		DecisionID: mustValue(t, domain.NewAcceptanceDecisionID, "decision-0"),
		Authority:  mustValue(t, domain.NewRejectionAuthorityReference, "PC-REJECT-ROLE-0"),
		Decider:    mustValue(t, domain.NewDeciderReference, "OPERATOR-0"),
		Reason:     mustValue(t, domain.NewRejectionReasonReference, "EARLIER_DECISION"),
		Evidence:   mustValue(t, domain.NewRejectionEvidenceReference, "EVID-0"),
		DecidedAt:  time.Date(2026, 8, 7, 12, 30, 0, 0, time.UTC),
	})
	if err != nil {
		t.Fatalf("reject prior: %v", err)
	}
	value.requests.records[value.identity(t)] = rejected
	return rejected
}

// linkedCommand 造第二份提交：新来源身份、新委托编号，指名夹具里那份原委托。
func (value *fixture) linkedCommand(t *testing.T, kind domain.RequestLinkKind) application.SubmitShipmentRequestCommand {
	t.Helper()
	command := value.command(t)
	command.Identity = sourceIdentity(t, "tenant-1", "customer-1", "source-a", "key-2")
	command.ShipmentRequestID = mustValue(t, domain.NewShipmentRequestID, "request-2")
	command.Link = application.PriorRequestClaim{
		PriorIdentity:  value.identity(t),
		PriorRequestID: mustValue(t, domain.NewShipmentRequestID, "request-1"),
		Kind:           kind,
	}
	return command
}

// Covers: `AT-PS-036`②「已拒绝委托修正资料 → 关联新委托，保留原决定」与 `AT-PS-076`
// 的建立半边——关联新委托走完整提交管线出生，出处指回原委托；原委托的状态与决定原样
// 留在库里，没有被这次关联改写。
func TestALinkedSubmissionIsBornCarryingItsProvenance(t *testing.T) {
	fixture := newFixture(t)
	ctx := context.Background()
	if _, err := fixture.handler.Handle(ctx, fixture.command(t)); err != nil {
		t.Fatalf("submit prior: %v", err)
	}
	fixture.rejectPrior(t)

	result, err := fixture.handler.Handle(ctx, fixture.linkedCommand(t, domain.LinkRejectedCorrection))
	if err != nil {
		t.Fatalf("submit linked: %v", err)
	}

	if result.Outcome() != application.OutcomeSubmitted {
		t.Fatalf("outcome = %q, want SUBMITTED", result.Outcome())
	}
	linked, found := fixture.requests.stored(t, sourceIdentity(t, "tenant-1", "customer-1", "source-a", "key-2"))
	if !found {
		t.Fatal("no linked request was stored")
	}
	link, present := linked.PriorRequestLink()
	if !present || link.PriorRequestID().String() != "request-1" || link.Kind() != domain.LinkRejectedCorrection {
		t.Fatalf("link = %#v present = %v; 出处必须指回原委托并声明方向", link, present)
	}
	prior, _ := fixture.requests.stored(t, fixture.identity(t))
	if prior.State() != domain.ShipmentRequestRejected {
		t.Fatalf("prior state = %q; 建立关联改写了原委托", prior.State())
	}
}

// Covers: 关联指名的统一不可见——查无此委托、编号不符、跨客户指名同一个答案`查无原委托`
// （`AT-PS-075` 的纪律在关联指名上一字不差）；话没说全另归输入未受理。四种情况都不建委托。
func TestAClaimOnAnInvisiblePriorIsUniformlyNotFound(t *testing.T) {
	ctx := context.Background()

	t.Run("never submitted", func(t *testing.T) {
		fixture := newFixture(t)
		result, err := fixture.handler.Handle(ctx, fixture.linkedCommand(t, domain.LinkRejectedCorrection))
		if err != nil {
			t.Fatalf("handle: %v", err)
		}
		if result.Outcome() != application.OutcomePriorRequestNotFound {
			t.Fatalf("outcome = %q, want PRIOR_REQUEST_NOT_FOUND", result.Outcome())
		}
		if fixture.requests.insertCount != 0 {
			t.Fatal("指名立不住还建了委托")
		}
	})

	t.Run("request id mismatch", func(t *testing.T) {
		fixture := newFixture(t)
		if _, err := fixture.handler.Handle(ctx, fixture.command(t)); err != nil {
			t.Fatalf("submit prior: %v", err)
		}
		fixture.rejectPrior(t)
		command := fixture.linkedCommand(t, domain.LinkRejectedCorrection)
		command.Link.PriorRequestID = mustValue(t, domain.NewShipmentRequestID, "request-9")

		result, err := fixture.handler.Handle(ctx, command)
		if err != nil {
			t.Fatalf("handle: %v", err)
		}
		if result.Outcome() != application.OutcomePriorRequestNotFound {
			t.Fatalf("outcome = %q, want PRIOR_REQUEST_NOT_FOUND", result.Outcome())
		}
	})

	t.Run("another customer's prior", func(t *testing.T) {
		fixture := newFixture(t)
		if _, err := fixture.handler.Handle(ctx, fixture.command(t)); err != nil {
			t.Fatalf("submit prior: %v", err)
		}
		fixture.rejectPrior(t)
		command := fixture.linkedCommand(t, domain.LinkRejectedCorrection)
		command.Identity = sourceIdentity(t, "tenant-1", "customer-2", "source-a", "key-2")

		result, err := fixture.handler.Handle(ctx, command)
		if err != nil {
			t.Fatalf("handle: %v", err)
		}
		if result.Outcome() != application.OutcomePriorRequestNotFound {
			t.Fatalf("outcome = %q, want PRIOR_REQUEST_NOT_FOUND；跨客户指名与查无必须同答", result.Outcome())
		}
	})

	t.Run("half a claim", func(t *testing.T) {
		fixture := newFixture(t)
		command := fixture.linkedCommand(t, domain.LinkRejectedCorrection)
		command.Link.PriorIdentity = domain.SourceIdentity{}

		result, err := fixture.handler.Handle(ctx, command)
		if err != nil {
			t.Fatalf("handle: %v", err)
		}
		if result.Outcome() != application.OutcomeInputNotAccepted {
			t.Fatalf("outcome = %q, want INPUT_NOT_ACCEPTED", result.Outcome())
		}
	})
}

// Covers: 方向与原委托终态不符时关联不适用——待决委托没有方向可用（普通纠错走同一委托
// 的新提交版本，BD-PS-005），答复与「查无」分格，客户才知道该走哪条路。
func TestAClaimAgainstAPendingPriorIsIneligible(t *testing.T) {
	fixture := newFixture(t)
	ctx := context.Background()
	if _, err := fixture.handler.Handle(ctx, fixture.command(t)); err != nil {
		t.Fatalf("submit prior: %v", err)
	}

	result, err := fixture.handler.Handle(ctx, fixture.linkedCommand(t, domain.LinkRejectedCorrection))
	if err != nil {
		t.Fatalf("handle: %v", err)
	}

	if result.Outcome() != application.OutcomeLinkIneligible {
		t.Fatalf("outcome = %q, want LINK_INELIGIBLE", result.Outcome())
	}
	if fixture.requests.insertCount != 1 {
		t.Fatalf("insert count = %d, want 1（只有原委托那一次）", fixture.requests.insertCount)
	}
	if fixture.ownership.decideCount != 1 {
		t.Fatalf("decide count = %d; 指名立不住不该消耗准入决定", fixture.ownership.decideCount)
	}
}

type sourceRepositoryDouble struct {
	records           map[domain.SourceIdentity]domain.SourceSubmissionFingerprint
	observations      []domain.SourceSubmissionFingerprint
	record            func(string)
	preserveErr       error
	preserveCount     int
	missPreservedOnce bool
}

func (double *sourceRepositoryDouble) FindPreserved(
	_ context.Context,
	identity domain.SourceIdentity,
) (domain.SourceSubmissionFingerprint, bool, error) {
	// 模拟并发下「读保全」尚未看见另一方刚写上的指纹，好让编排走到 Insert 的已存在分支。
	if double.missPreservedOnce {
		double.missPreservedOnce = false
		return domain.SourceSubmissionFingerprint{}, false, nil
	}
	existing, found := double.records[identity]
	return existing, found, nil
}

func (double *sourceRepositoryDouble) Preserve(
	_ context.Context,
	submission domain.SourceSubmissionFingerprint,
) error {
	double.record("preserve-source")
	if double.preserveErr != nil {
		return double.preserveErr
	}
	double.preserveCount++
	// 先到先得：已保全的来源事实不可被并发后到者覆盖。
	if _, found := double.records[submission.Identity()]; found {
		return nil
	}
	double.records[submission.Identity()] = submission
	return nil
}

func (double *sourceRepositoryDouble) AppendObservation(
	_ context.Context,
	observed domain.SourceSubmissionFingerprint,
) error {
	double.record("append-observation")
	double.observations = append(double.observations, observed)
	return nil
}

func (double *sourceRepositoryDouble) stored(
	t *testing.T,
	identity domain.SourceIdentity,
) (domain.SourceSubmissionFingerprint, bool) {
	t.Helper()
	existing, found := double.records[identity]
	return existing, found
}

type shipmentRequestRepositoryDouble struct {
	records     map[domain.SourceIdentity]domain.ShipmentRequest
	record      func(string)
	insertCount int
	// failNextInsert 让下一次建单那一笔没落成（只此一次）：它扮演建单事务回滚，委托因此不在。
	failNextInsert error
	// missesOnFind 让接下来这么多次按来源身份读委托读不到：同一来源身份的建单在续办守卫里一次一路，撞「已存在」只剩守卫之外的
	// 写入一条路，用例借它走到那一格。编排在守卫外、守卫里各读一次，所以要走到建单就得读空两次。
	missesOnFind int
}

func (double *shipmentRequestRepositoryDouble) FindBySourceIdentity(
	_ context.Context,
	identity domain.SourceIdentity,
) (domain.ShipmentRequest, bool, error) {
	if double.missesOnFind > 0 {
		double.missesOnFind--
		return domain.ShipmentRequest{}, false, nil
	}
	existing, found := double.records[identity]
	return existing, found, nil
}

func (double *shipmentRequestRepositoryDouble) Insert(
	_ context.Context,
	identity domain.SourceIdentity,
	request domain.ShipmentRequest,
) (ports.ShipmentRequestInsertOutcome, error) {
	double.record("insert-request")
	double.insertCount++
	if err := double.failNextInsert; err != nil {
		double.failNextInsert = nil
		return ports.ShipmentRequestInsertOutcomeInvalid, err
	}
	if _, found := double.records[identity]; found {
		return ports.ShipmentRequestAlreadyExists, nil
	}
	double.records[identity] = request
	return ports.ShipmentRequestInserted, nil
}

func (double *shipmentRequestRepositoryDouble) Save(
	_ context.Context,
	identity domain.SourceIdentity,
	request domain.ShipmentRequest,
) (ports.ShipmentRequestSaveOutcome, error) {
	double.records[identity] = request
	return ports.ShipmentRequestSaved, nil
}

// RecordShipmentDocumentNumbering 扮演把开立结果记在刚建成的委托上：生产仓储只写那两列，替身整份换上带号的聚合，读回
// 时带着号，重放据它答原号。
func (double *shipmentRequestRepositoryDouble) RecordShipmentDocumentNumbering(
	_ context.Context,
	identity domain.SourceIdentity,
	request domain.ShipmentRequest,
) error {
	double.record("record-document-number")
	if _, found := double.records[identity]; !found {
		return errors.New("document numbering recorded on a request that was never inserted")
	}
	double.records[identity] = request
	return nil
}

func (double *shipmentRequestRepositoryDouble) stored(
	t *testing.T,
	identity domain.SourceIdentity,
) (domain.ShipmentRequest, bool) {
	t.Helper()
	existing, found := double.records[identity]
	return existing, found
}

type ownershipAuthorityDouble struct {
	t           *testing.T
	authority   domain.ProductionAuthorityKind
	control     domain.AdmissionControl
	record      func(string)
	decideCount int
	// failNext 让下一次判归属答不出（只此一次），扮演准入权威的依赖失败。
	failNext error
}

func (double *ownershipAuthorityDouble) DecideProductionOwnership(
	_ context.Context,
	scope domain.AdmissionScope,
) (domain.ProductionOwnershipDecision, error) {
	double.t.Helper()
	double.record("decide-ownership")
	double.decideCount++
	if err := double.failNext; err != nil {
		double.failNext = nil
		return domain.ProductionOwnershipDecision{}, err
	}

	// 决定号随判断次数走：重发要答「原归属结果」时，用例凭它分得出答的是哪一次。
	spec := domain.ProductionOwnershipDecisionSpec{
		DecisionID:       mustValue(double.t, domain.NewProductionOwnershipDecisionID, "decision-"+strconv.Itoa(double.decideCount)),
		Scope:            scope,
		Authority:        double.authority,
		AdmissionControl: double.control,
		RuleVersion:      mustValue(double.t, domain.NewProductionOwnershipRuleVersion, "rule-1"),
		AsOf:             time.Date(2026, 8, 7, 11, 0, 0, 0, time.UTC),
		Validity:         validity(double.t),
		Revision:         mustValue(double.t, domain.NewProductionOwnershipRevision, "rev-1"),
		DecisionAt:       time.Date(2026, 8, 7, 11, 0, 0, 0, time.UTC),
	}
	switch double.authority {
	case domain.ProductionAuthorityOther:
		spec.OtherAuthorityRef = mustValue(double.t, domain.NewProductionAuthorityReference, "other-authority-1")
		spec.HandoffRef = mustValue(double.t, domain.NewHandoffConfirmationReference, "handoff-1")
	case domain.ProductionAuthorityUnresolved:
		spec.UnresolvedReason = domain.OwnershipUnresolvedAuthorityNotUnique
		spec.ContinuationRef = mustValue(double.t, domain.NewOwnershipContinuationReference, "continue-1")
	}
	if double.control == domain.AdmissionControlPaused {
		spec.SuspensionRef = mustValue(double.t, domain.NewOwnershipSuspensionReference, "suspend-1")
	}

	decision, err := domain.NewProductionOwnershipDecision(spec)
	if err != nil {
		double.t.Fatalf("new ownership decision: %v", err)
	}
	return decision, nil
}

// handoffChannelDouble 扮演通往他方生产权威的出向通道。缺省对投递来的范围给出完整、范围相符、
// 可查询的确认——那是`其他权威`分支唯一能答「非本产品归属结束」的观察；要走未决路的用例自己换
// observe。它记下每一次投递，好让用例核对交出去的是不是完整拟受理范围、以及有没有多投。
type handoffChannelDouble struct {
	t          *testing.T
	record     func(string)
	observe    func(ports.ProductionHandoffDelivery) ports.ProductionHandoffObservation
	err        error
	deliveries []ports.ProductionHandoffDelivery
}

func (double *handoffChannelDouble) DeliverAdmissionScope(
	_ context.Context,
	delivery ports.ProductionHandoffDelivery,
) (ports.ProductionHandoffObservation, error) {
	double.t.Helper()
	double.record("deliver-handoff")
	double.deliveries = append(double.deliveries, delivery)
	if double.err != nil {
		return ports.ProductionHandoffObservation{}, double.err
	}
	if double.observe != nil {
		return double.observe(delivery), nil
	}
	return ports.ProductionHandoffObservation{
		Observation:          domain.HandoffObservationCompleteConfirmation,
		ConfirmedScopeDigest: delivery.Scope.Digest(),
		ConfirmationRef:      mustValue(double.t, domain.NewHandoffConfirmationReference, "confirmation-1"),
		QueryRef:             mustValue(double.t, domain.NewHandoffQueryReference, "query-1"),
		EffectiveAt:          time.Date(2026, 8, 7, 11, 30, 0, 0, time.UTC),
	}, nil
}

// submissionAnswersDouble 按记下的先后保存每一次归属答案，只追加。
type submissionAnswersDouble struct {
	record  func(string)
	entries []recordedSubmissionAnswer
	err     error
}

type recordedSubmissionAnswer struct {
	identity domain.SourceIdentity
	answer   ports.SubmissionAnswer
}

func (double *submissionAnswersDouble) RecordSubmissionAnswer(
	_ context.Context,
	identity domain.SourceIdentity,
	answer ports.SubmissionAnswer,
) error {
	double.record("record-ownership")
	if double.err != nil {
		return double.err
	}
	double.entries = append(double.entries, recordedSubmissionAnswer{identity: identity, answer: answer})
	return nil
}

func (double *submissionAnswersDouble) FindLatestSubmissionAnswer(
	_ context.Context,
	identity domain.SourceIdentity,
) (ports.SubmissionAnswer, bool, error) {
	for index := len(double.entries) - 1; index >= 0; index-- {
		if double.entries[index].identity == identity {
			return double.entries[index].answer, true, nil
		}
	}
	return ports.SubmissionAnswer{}, false, nil
}

func (double *submissionAnswersDouble) FindSubmissionAnswerForRequest(
	_ context.Context,
	identity domain.SourceIdentity,
	request domain.ShipmentRequestID,
) (ports.SubmissionAnswer, bool, error) {
	for _, entry := range double.entries {
		if entry.identity == identity && entry.answer.Allowed() && entry.answer.ShipmentRequestID == request {
			return entry.answer, true, nil
		}
	}
	return ports.SubmissionAnswer{}, false, nil
}

func (double *submissionAnswersDouble) recordedFor(identity domain.SourceIdentity) int {
	count := 0
	for _, entry := range double.entries {
		if entry.identity == identity {
			count++
		}
	}
	return count
}

// sequentialGuard 直接调 fn：内存替身的用例一次只走一路；守卫真的排队由 cmd/parcel-api 的真库并发用例取证。
type sequentialGuard struct{}

// documentNumberIssuerDouble 扮演平台编号组件：默认按次序出号；outcome 设成时区未配置或撞号时答那一种，failNext 让下一次取号失败。
type documentNumberIssuerDouble struct {
	record   func(string)
	issued   int
	outcome  ports.ShipmentDocumentNumberIssueOutcome
	failNext error
}

func (double *documentNumberIssuerDouble) IssueShipmentDocumentNumber(
	context.Context,
	domain.TenantID,
	domain.CustomerAccountID,
) (ports.ShipmentDocumentNumberIssue, error) {
	double.record("issue-document-number")
	if err := double.failNext; err != nil {
		double.failNext = nil
		return ports.ShipmentDocumentNumberIssue{}, err
	}
	if double.outcome != ports.ShipmentDocumentNumberIssueOutcomeInvalid && double.outcome != ports.ShipmentDocumentNumberAssigned {
		return ports.ShipmentDocumentNumberIssue{Outcome: double.outcome}, nil
	}
	double.issued++
	number, err := domain.NewShipmentDocumentNumber("P20260807" + strconv.Itoa(100000+double.issued))
	if err != nil {
		return ports.ShipmentDocumentNumberIssue{}, err
	}
	return ports.ShipmentDocumentNumberIssue{Outcome: ports.ShipmentDocumentNumberAssigned, Number: number}, nil
}

func (sequentialGuard) Exclusively(ctx context.Context, _ domain.SourceIdentity, fn func(context.Context) error) error {
	return fn(ctx)
}

type identityFactoryDouble struct {
	versions int
	tasks    int
}

func (double *identityFactoryDouble) NextSubmissionVersionID(_ context.Context) (domain.SubmissionVersionID, error) {
	double.versions++
	return domain.NewSubmissionVersionID("version-" + strconv.Itoa(double.versions))
}

func (double *identityFactoryDouble) NextAcceptanceDecisionTaskID(_ context.Context) (domain.AcceptanceDecisionTaskID, error) {
	double.tasks++
	return domain.NewAcceptanceDecisionTaskID("task-" + strconv.Itoa(double.tasks))
}

type fixedClock struct{ at time.Time }

func (clock fixedClock) Now() time.Time { return clock.at }

var (
	_ ports.SourceSubmissionRepository      = (*sourceRepositoryDouble)(nil)
	_ ports.ShipmentRequestRepository       = (*shipmentRequestRepositoryDouble)(nil)
	_ ports.ProductionOwnershipAuthority    = (*ownershipAuthorityDouble)(nil)
	_ ports.SubmissionAnswers               = (*submissionAnswersDouble)(nil)
	_ ports.OtherProductionAuthorityChannel = (*handoffChannelDouble)(nil)
	_ ports.SubmissionIdentityFactory       = (*identityFactoryDouble)(nil)
	_ ports.Clock                           = fixedClock{}
)

// Covers: ADR-0184 决定四——接单入口配好的客户包裹件号随委托落下；配对指着成员集合外与画像不贴合同格，
// 答`输入未受理`、不建单、来源照常保全。
func TestCustomerParcelNumbersRideTheRequestAndAStrayOneIsNotAccepted(t *testing.T) {
	ctx := context.Background()
	number := func(parcel, value string) domain.CustomerParcelNumberDeclaration {
		declaration, err := domain.DeclareCustomerParcelNumber(
			mustValue(t, domain.NewDeclaredParcelID, parcel), mustValue(t, domain.NewExternalIdentifierNumber, value))
		if err != nil {
			t.Fatalf("配对：%v", err)
		}
		return declaration
	}

	fixture := newFixture(t)
	command := fixture.command(t)
	command.CustomerParcelNumbers = []domain.CustomerParcelNumberDeclaration{number("parcel-1", "CUST-0001")}
	result, err := fixture.handler.Handle(ctx, command)
	if err != nil || result.Outcome() != application.OutcomeSubmitted {
		t.Fatalf("outcome = %q, err = %v, want SUBMITTED", result.Outcome(), err)
	}
	stored, _ := fixture.requests.stored(t, fixture.identity(t))
	if got := stored.CustomerParcelNumbers(); len(got) != 1 || got[0].Number().String() != "CUST-0001" {
		t.Fatalf("委托上的客户包裹件号 = %+v", got)
	}

	stray := newFixture(t)
	command = stray.command(t)
	command.CustomerParcelNumbers = []domain.CustomerParcelNumberDeclaration{number("parcel-9", "CUST-0009")}
	result, err = stray.handler.Handle(ctx, command)
	if err != nil || result.Outcome() != application.OutcomeInputNotAccepted {
		t.Fatalf("outcome = %q, err = %v, want INPUT_NOT_ACCEPTED", result.Outcome(), err)
	}
	if stray.requests.insertCount != 0 {
		t.Fatal("配对立不起来也建了单")
	}
	if _, found := stray.sources.stored(t, stray.identity(t)); !found {
		t.Fatal("来源没保全")
	}
}
