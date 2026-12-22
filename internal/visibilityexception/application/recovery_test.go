package application_test

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/application"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
)

var recoveryNow = time.Date(2026, 8, 20, 9, 0, 0, 123456789, time.UTC)

// recoveryMattersDouble 是内存里的追偿册，与真库同一条规矩：同一件包裹、同一个相对方、同一种损失同时只有一项没结束的。
type recoveryMattersDouble struct {
	matters []*domain.RecoveryMatter
	saves   int
}

func (double *recoveryMattersDouble) Find(_ context.Context, _ domain.TenantID, id domain.RecoveryMatterID) (*domain.RecoveryMatter, bool, error) {
	for _, matter := range double.matters {
		if matter.ID() == id {
			return matter, true, nil
		}
	}
	return nil, false, nil
}

func (double *recoveryMattersDouble) Lock(ctx context.Context, tenant domain.TenantID, id domain.RecoveryMatterID) (*domain.RecoveryMatter, bool, error) {
	return double.Find(ctx, tenant, id)
}

func (double *recoveryMattersDouble) ListOfParcel(_ context.Context, _ domain.TenantID, parcel domain.TrackedParcelReference) ([]*domain.RecoveryMatter, error) {
	var found []*domain.RecoveryMatter
	for _, matter := range double.matters {
		if matter.Parcel() == parcel {
			found = append(found, matter)
		}
	}
	return found, nil
}

func (double *recoveryMattersDouble) Open(_ context.Context, _ domain.TenantID, matter *domain.RecoveryMatter) (ports.RecoverySaveOutcome, error) {
	for _, standing := range double.matters {
		if _, closed := standing.Closure(); !closed && standing.Parcel() == matter.Parcel() &&
			standing.Counterparty() == matter.Counterparty() && standing.Kind() == matter.Kind() {
			return ports.RecoveryAlreadyOpen, nil
		}
	}
	double.matters = append(double.matters, matter)
	return ports.RecoverySaved, nil
}

func (double *recoveryMattersDouble) Save(context.Context, domain.TenantID, *domain.RecoveryMatter) error {
	double.saves++
	return nil
}

type recoveryIdentityDouble struct{ next int }

func (double *recoveryIdentityDouble) NextRecoveryMatterID(context.Context) (domain.RecoveryMatterID, error) {
	double.next++
	return domain.NewRecoveryMatterID(fmt.Sprintf("recovery-%d", double.next))
}

type recoverySuppliersDouble []ports.RecoverySupplier

func (double recoverySuppliersDouble) SuppliersOfParcel(context.Context, domain.TenantID, domain.TrackedParcelReference) ([]ports.RecoverySupplier, error) {
	return double, nil
}

// supplierLimitsDouble 按「协议/损失」给期限。
type supplierLimitsDouble map[string]ports.SupplierClaimLimit

func (double supplierLimitsDouble) ClaimLimitFor(
	_ context.Context, _ domain.TenantID, agreement domain.LiabilityBasisReference, kind domain.ClaimKindReference,
) (ports.SupplierClaimLimit, bool, error) {
	limit, stated := double[agreement.String()+"|"+kind.String()]
	return limit, stated, nil
}

type recoveryHandoffDouble struct {
	handed []domain.RecoveryAnswer
	err    error
}

func (double *recoveryHandoffDouble) HandOffRecoveryResponse(_ context.Context, _ domain.TenantID, matter *domain.RecoveryMatter) error {
	if double.err != nil {
		return double.err
	}
	verdict, _ := matter.Verdict()
	double.handed = append(double.handed, verdict.Answer)
	return nil
}

type recoveryFixture struct {
	matters    *recoveryMattersDouble
	identities *recoveryIdentityDouble
	accounts   accountViewDouble
	claims     *claimStoreDouble
	suppliers  recoverySuppliersDouble
	limits     supplierLimitsDouble
	delivery   *startFactDouble
	settlement *recoveryHandoffDouble
}

var haiyuServedAt = time.Date(2026, 8, 3, 4, 0, 0, 0, time.UTC)

// newRecoveryFixture：海屿运过这件包裹两段，协议约定丢件从承运那天起 5 天内通知、30 天内提出，送到才算；石城的协议没写丢件的期限。
func newRecoveryFixture(t *testing.T) *recoveryFixture {
	t.Helper()
	zone, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatal(err)
	}
	return &recoveryFixture{
		matters: &recoveryMattersDouble{}, identities: &recoveryIdentityDouble{}, accounts: accountViewDouble{customer: "customer-1"},
		claims: newClaimStore(),
		suppliers: recoverySuppliersDouble{
			{Supplier: "SYN-HAIYU", Agreement: "SYN-AGREEMENT-HAIYU/v2", LegalEntity: "entity-cn", Services: []ports.RecoverySupplierService{
				{Scope: "segment-1", At: haiyuServedAt.Add(48 * time.Hour)}, {Scope: "segment-0", At: haiyuServedAt},
			}},
			{Supplier: "SYN-SHICHENG", Agreement: "SYN-AGREEMENT-SHICHENG/v1", LegalEntity: "entity-hk", Services: []ports.RecoverySupplierService{
				{Scope: "segment-2", At: haiyuServedAt.Add(96 * time.Hour)},
			}},
		},
		limits: supplierLimitsDouble{"SYN-AGREEMENT-HAIYU/v2|LOSS": {
			Start: domain.RecoveryStartsFromService, NoticeDays: 5, ClaimDays: 30, Zone: zone, CountsWhen: domain.RecoveryCountsWhenDelivered,
		}},
		delivery: &startFactDouble{}, settlement: &recoveryHandoffDouble{},
	}
}

func (fixture *recoveryFixture) handler(t *testing.T) *application.RecoveryHandler {
	t.Helper()
	handler, err := application.NewRecoveryHandler(application.RecoveryDeps{
		Matters: fixture.matters, Identities: fixture.identities, Accounts: fixture.accounts, Claims: fixture.claims,
		Suppliers: fixture.suppliers, Limits: fixture.limits, StartFacts: fixture.delivery, Settlement: fixture.settlement,
		Clock: fixedClock{at: recoveryNow},
	})
	if err != nil {
		t.Fatal(err)
	}
	return handler
}

func recoveryTenant(t *testing.T) domain.TenantID {
	return mustValue(t, domain.NewTenantID, "tenant-1")
}

func openRecovery(t *testing.T, supplier, agreement string) application.OpenRecoveryCommand {
	t.Helper()
	command := application.OpenRecoveryCommand{
		TenantID:     recoveryTenant(t),
		Parcel:       mustValue(t, domain.NewTrackedParcelReference, "parcel-1"),
		Kind:         mustValue(t, domain.NewClaimKindReference, "LOSS"),
		Counterparty: mustValue(t, domain.NewCounterpartyReference, supplier),
		Operator:     claimOperator,
	}
	if agreement != "" {
		command.Agreement = mustValue(t, domain.NewLiabilityBasisReference, agreement)
	}
	return command
}

func mustOpen(t *testing.T, handler *application.RecoveryHandler, command application.OpenRecoveryCommand) *domain.RecoveryMatter {
	t.Helper()
	result, err := handler.Open(t.Context(), command)
	if err != nil || result.Outcome != application.RecoveryRecorded {
		t.Fatalf("立项 = %s/%s %v", result.Outcome, result.Refusal, err)
	}
	return result.Matter
}

// Covers: VE CONTEXT「无需等待客户提出索赔、客户责任结论或客户赔付」——索赔册空着照样立得起；责任法人与期限取自那一家当时用的协议，
// 从最早承运那天数起。同一种损失再立一次交回原来那一项。点名 `AT-VE-131`。
func TestRecoveryOpensFromTheAgreementWithoutAnyClaim(t *testing.T) {
	fixture := newRecoveryFixture(t)
	handler := fixture.handler(t)
	command := openRecovery(t, "SYN-HAIYU", "SYN-AGREEMENT-HAIYU/v2")
	// 人填的那一步协议已经写了：以协议为准，不收这一条。
	command.Deadlines = []application.EnteredDeadline{{
		Kind: domain.FormalAssertion, At: recoveryNow.Add(time.Hour), MetBy: domain.RecoveryCountsWhenSent, Basis: "口头说的",
	}}
	matter := mustOpen(t, handler, command)
	if matter.LegalEntity().String() != "entity-cn" || !matter.OpenedAt().Equal(recoveryNow.Truncate(time.Microsecond)) {
		t.Fatalf("法人 %s，立于 %s", matter.LegalEntity(), matter.OpenedAt())
	}
	deadlines := matter.Deadlines()
	if len(deadlines) != 2 {
		t.Fatalf("期限 = %+v", deadlines)
	}
	for index, want := range []struct {
		kind domain.RecoveryStepKind
		days int
		at   string
	}{
		{domain.PreliminaryNotice, 5, "2026-08-08T16:00:00Z"},
		{domain.FormalAssertion, 30, "2026-09-02T16:00:00Z"},
	} {
		got := deadlines[index]
		if got.Kind != want.kind || got.Days != want.days || got.Source != domain.RecoveryDeadlineFromAgreement ||
			!got.StartedAt.Equal(haiyuServedAt) || got.MetBy != domain.RecoveryCountsWhenDelivered || got.Basis != "SYN-AGREEMENT-HAIYU/v2" {
			t.Errorf("第 %d 个期限 = %+v", index+1, got)
		}
		if got.At.Format(time.RFC3339) != want.at {
			t.Errorf("%s 到 %s，want %s", got.Kind, got.At.Format(time.RFC3339), want.at)
		}
	}

	again, err := handler.Open(t.Context(), command)
	if err != nil || again.Outcome != application.RecoveryExists || again.Matter.ID() != matter.ID() {
		t.Fatalf("再立一次 = %s %v", again.Outcome, err)
	}
	// 另一家、另一种损失各是各的一项。
	damage := command
	damage.Kind = mustValue(t, domain.NewClaimKindReference, "DAMAGE")
	if other := mustOpen(t, handler, damage); len(other.Deadlines()) != 1 || other.Deadlines()[0].Source != domain.RecoveryDeadlineEntered {
		t.Fatalf("协议没写的那种损失，期限 = %+v", other.Deadlines())
	}
}

func TestRecoveryOpeningRefusals(t *testing.T) {
	for name, test := range map[string]struct {
		prepare func(*recoveryFixture, *application.OpenRecoveryCommand)
		want    application.RecoveryRefusal
	}{
		"包裹不是本租户的": {func(fixture *recoveryFixture, _ *application.OpenRecoveryCommand) {
			fixture.accounts = accountViewDouble{}
		}, application.RecoveryRefusedParcelUnknown},
		"它没用这一版协议运过": {func(_ *recoveryFixture, command *application.OpenRecoveryCommand) {
			command.Agreement = mustValue(t, domain.NewLiabilityBasisReference, "SYN-AGREEMENT-HAIYU/v1")
		}, application.RecoveryRefusedSupplierUnknown},
		"没说凭什么追": {func(_ *recoveryFixture, command *application.OpenRecoveryCommand) {
			command.Agreement = domain.LiabilityBasisReference{}
			command.LegalEntity = mustValue(t, domain.NewLegalEntityReference, "entity-cn")
		}, application.RecoveryRefusedIncomplete},
		"没说归哪个主体": {func(_ *recoveryFixture, command *application.OpenRecoveryCommand) {
			command.Agreement, command.Grounds = domain.LiabilityBasisReference{}, "货运险保单"
		}, application.RecoveryRefusedIncomplete},
		"索赔不在册": {func(_ *recoveryFixture, command *application.OpenRecoveryCommand) {
			command.Claim = domain.ClaimReference{
				Batch: mustValue(t, domain.NewClaimBatchReference, "batch-9"), Item: mustValue(t, domain.NewClaimItemID, "item-9"),
			}
		}, application.RecoveryRefusedClaimUnknown},
	} {
		t.Run(name, func(t *testing.T) {
			fixture, command := newRecoveryFixture(t), openRecovery(t, "SYN-HAIYU", "SYN-AGREEMENT-HAIYU/v2")
			test.prepare(fixture, &command)
			result, err := fixture.handler(t).Open(t.Context(), command)
			if err != nil || result.Outcome != application.RecoveryNotAccepted || result.Refusal != test.want {
				t.Fatalf("立项 = %s/%s %v，want %s", result.Outcome, result.Refusal, err, test.want)
			}
			if len(fixture.matters.matters) != 0 {
				t.Fatal("没受理却立了项")
			}
		})
	}
}

// 一件包裹属于不止一份委托时分不清是哪个客户的，追供应商用不着分清。
func TestAParcelOfSeveralOrdersCanStillBeRecovered(t *testing.T) {
	fixture := newRecoveryFixture(t)
	fixture.accounts = accountViewDouble{err: ports.ErrAmbiguousCustomerAccount}
	mustOpen(t, fixture.handler(t), openRecovery(t, "SYN-HAIYU", "SYN-AGREEMENT-HAIYU/v2"))

	fixture.accounts = accountViewDouble{err: errors.New("不通")}
	if _, err := fixture.handler(t).Open(t.Context(), openRecovery(t, "SYN-HAIYU", "SYN-AGREEMENT-HAIYU/v2")); err == nil {
		t.Fatal("查不到包裹归属被当成了业务答案")
	}
}

// 能追的各家连同照协议的期限一起答；没选损失就不算期限。
func TestRecoveryOptionsNameWhoCarriedTheParcel(t *testing.T) {
	fixture := newRecoveryFixture(t)
	handler := fixture.handler(t)
	parcel, kind := mustValue(t, domain.NewTrackedParcelReference, "parcel-1"), mustValue(t, domain.NewClaimKindReference, "LOSS")
	options, known, err := handler.Options(t.Context(), recoveryTenant(t), customerscope.All(), parcel, kind)
	if err != nil || !known || len(options.Candidates) != 2 {
		t.Fatalf("能追的 = %+v %v %v", options, known, err)
	}
	if haiyu := options.Candidates[0].Agreed; haiyu.State != application.AgreementLimitComputed || len(haiyu.Deadlines) != 2 {
		t.Fatalf("海屿 = %+v", haiyu)
	}
	if shicheng := options.Candidates[1].Agreed; shicheng.State != application.AgreementLimitNotStated {
		t.Fatalf("石城 = %+v", shicheng)
	}
	options, _, err = handler.Options(t.Context(), recoveryTenant(t), customerscope.All(), parcel, domain.ClaimKindReference{})
	if err != nil || options.Candidates[0].Agreed.State != application.AgreementLimitNotStated {
		t.Fatalf("没选损失 = %+v %v", options, err)
	}
	mustOpen(t, handler, openRecovery(t, "SYN-HAIYU", "SYN-AGREEMENT-HAIYU/v2"))
	if options, _, _ = handler.Options(t.Context(), recoveryTenant(t), customerscope.All(), parcel, kind); len(options.Matters) != 1 {
		t.Fatalf("已有的追偿 = %+v", options.Matters)
	}
	fixture.accounts = accountViewDouble{}
	if _, known, err := fixture.handler(t).Options(t.Context(), recoveryTenant(t), customerscope.All(), parcel, kind); err != nil || known {
		t.Fatalf("不是本租户的包裹 = %v %v", known, err)
	}
}

func stepOf(t *testing.T, matter *domain.RecoveryMatter) application.RecoveryStep {
	return application.RecoveryStep{TenantID: recoveryTenant(t), Matter: matter.ID(), Revision: matter.Revision(), Operator: claimOperator}
}

// 从签收那天数起的期限，立项时还没签收就算不出：照实答，签收之后照协议补上。
func TestADeadlineCountedFromDeliveryIsAddedOnceDelivered(t *testing.T) {
	fixture := newRecoveryFixture(t)
	limit := fixture.limits["SYN-AGREEMENT-HAIYU/v2|LOSS"]
	limit.Start, limit.NoticeDays = domain.RecoveryStartsFromDelivery, 0
	fixture.limits["SYN-AGREEMENT-HAIYU/v2|LOSS"] = limit
	handler := fixture.handler(t)
	matter := mustOpen(t, handler, openRecovery(t, "SYN-HAIYU", "SYN-AGREEMENT-HAIYU/v2"))
	if len(matter.Deadlines()) != 0 {
		t.Fatalf("还没签收就有了期限：%+v", matter.Deadlines())
	}
	described, found, err := handler.Describe(t.Context(), recoveryTenant(t), customerscope.All(), matter.ID())
	if err != nil || !found || described.Agreed.State != application.AgreementLimitAwaitingDelivery || described.Agreed.Limit.ClaimDays != 30 {
		t.Fatalf("全貌 = %+v %v %v", described.Agreed, found, err)
	}
	fromAgreement := application.SetRecoveryDeadlineCommand{
		RecoveryStep: stepOf(t, matter), Kind: domain.FormalAssertion, Source: domain.RecoveryDeadlineFromAgreement,
	}
	waiting, err := handler.SetDeadline(t.Context(), fromAgreement)
	if err != nil || waiting.Refusal != application.RecoveryRefusedAwaitingDelivery || waiting.Matter == nil {
		t.Fatalf("还没签收就补 = %+v %v", waiting, err)
	}

	fixture.delivery.at, fixture.delivery.recorded = haiyuServedAt, true
	added, err := handler.SetDeadline(t.Context(), fromAgreement)
	if err != nil || added.Outcome != application.RecoveryRecorded {
		t.Fatalf("签收之后补 = %+v %v", added, err)
	}
	if deadline, _ := matter.DeadlineOf(domain.FormalAssertion); deadline.Start != domain.RecoveryStartsFromDelivery ||
		deadline.At.Format(time.RFC3339) != "2026-09-02T16:00:00Z" || deadline.RecordedBy != claimOperator {
		t.Fatalf("补上的期限 = %+v", deadline)
	}
	notice := fromAgreement
	notice.RecoveryStep, notice.Kind = stepOf(t, matter), domain.PreliminaryNotice
	if silent, err := handler.SetDeadline(t.Context(), notice); err != nil || silent.Refusal != application.RecoveryRefusedNotStated {
		t.Fatalf("协议没要求先通知 = %+v %v", silent, err)
	}
}

// 页面打开之后有人办过别的步，这一步就停下来；不存在的一项如实答没有。
func TestAStepOnAStalePageIsHeld(t *testing.T) {
	fixture := newRecoveryFixture(t)
	handler := fixture.handler(t)
	matter := mustOpen(t, handler, openRecovery(t, "SYN-HAIYU", "SYN-AGREEMENT-HAIYU/v2"))
	submit := application.RecordRecoveryActionCommand{
		RecoveryStep: stepOf(t, matter), Kind: domain.FormalAssertion, Milestone: domain.RecoverySubmitted,
		Channel: "邮件", Content: "索赔函", OccurredAt: recoveryNow.Add(-time.Hour),
	}
	if first, err := handler.RecordAction(t.Context(), submit); err != nil || first.Outcome != application.RecoveryRecorded {
		t.Fatalf("提出 = %+v %v", first, err)
	}
	again, err := handler.RecordAction(t.Context(), submit)
	if err != nil || again.Outcome != application.RecoveryChanged || again.Matter == nil || len(matter.Actions()) != 1 {
		t.Fatalf("同一笔再来 = %+v %v，动作 %d", again, err, len(matter.Actions()))
	}
	missing := submit
	missing.Matter = mustValue(t, domain.NewRecoveryMatterID, "recovery-9")
	if result, err := handler.RecordAction(t.Context(), missing); err != nil || result.Outcome != application.RecoveryUnknown {
		t.Fatalf("没有这一项 = %+v %v", result, err)
	}
}

// Covers: VE CONTEXT「响应不是金额」——要补材料与还在审不交结算；认可与拒赔才交，交不出去这一笔整个不成立。
func TestOnlyAVerdictReachesSettlement(t *testing.T) {
	fixture := newRecoveryFixture(t)
	handler := fixture.handler(t)
	matter := mustOpen(t, handler, openRecovery(t, "SYN-HAIYU", "SYN-AGREEMENT-HAIYU/v2"))
	ledger, err := application.NewRecoveryLedger(fixture.matters)
	if err != nil {
		t.Fatal(err)
	}
	respond := func(answer domain.RecoveryAnswer, accepted int64) application.RecoveryResult {
		t.Helper()
		result, err := handler.RecordResponse(t.Context(), application.RecordRecoveryResponseCommand{
			RecoveryStep: stepOf(t, matter), Answer: answer, Reference: "来函-1", AcceptedMinor: accepted, RespondedAt: recoveryNow.Add(-time.Minute),
		})
		if err != nil {
			t.Fatal(err)
		}
		return result
	}
	if early := respond(domain.RecoveryUnderReview, 0); early.Refusal != application.RecoveryRefusedNotSubmitted {
		t.Fatalf("没提出就有答复 = %+v", early)
	}
	if _, err := handler.RecordAction(t.Context(), application.RecordRecoveryActionCommand{
		RecoveryStep: stepOf(t, matter), Kind: domain.FormalAssertion, Milestone: domain.RecoverySubmitted,
		Channel: "邮件", Content: "索赔函", OccurredAt: recoveryNow.Add(-time.Hour),
	}); err != nil {
		t.Fatal(err)
	}
	respond(domain.RecoveryMoreInformation, 0)
	if missing := respond(domain.RecoveryAccepted, 0); missing.Refusal != application.RecoveryRefusedAmountMissing {
		t.Fatalf("金额没核定就认可 = %+v", missing)
	}
	if len(fixture.settlement.handed) != 0 {
		t.Fatalf("交给结算 = %v", fixture.settlement.handed)
	}
	if err := ledger.LearnAmount(t.Context(), recoveryTenant(t), matter.ID(),
		domain.RecoveryAmount{Sequence: 1, Currency: "USD", TotalMinor: 5000, DecidedAt: recoveryNow}); err != nil {
		t.Fatal(err)
	}
	if accepted := respond(domain.RecoveryPartiallyAccepted, 3000); accepted.Outcome != application.RecoveryRecorded {
		t.Fatalf("部分认可 = %+v", accepted)
	}
	if len(fixture.settlement.handed) != 1 || fixture.settlement.handed[0] != domain.RecoveryPartiallyAccepted {
		t.Fatalf("交给结算 = %v", fixture.settlement.handed)
	}

	// 欠着就不能结束；收齐之后能。
	closing := application.CloseRecoveryCommand{RecoveryStep: stepOf(t, matter), Reason: "收齐了"}
	if owed, err := handler.Close(t.Context(), closing); err != nil || owed.Refusal != application.RecoveryRefusedStillOwed {
		t.Fatalf("欠着就结束 = %+v %v", owed, err)
	}
	if err := ledger.LearnCollection(t.Context(), recoveryTenant(t), matter.ID(),
		domain.RecoveryCollection{AmountMinor: 3000, AsOf: recoveryNow}); err != nil {
		t.Fatal(err)
	}
	if closed, err := handler.Close(t.Context(), closing); err != nil || closed.Outcome != application.RecoveryRecorded {
		t.Fatalf("收齐之后结束 = %+v %v", closed, err)
	}

	fixture.settlement.err = errors.New("交不出去")
	second := mustOpen(t, handler, openRecovery(t, "SYN-HAIYU", "SYN-AGREEMENT-HAIYU/v2"))
	if _, err := handler.RecordAction(t.Context(), application.RecordRecoveryActionCommand{
		RecoveryStep: stepOf(t, second), Kind: domain.FormalAssertion, Milestone: domain.RecoverySubmitted,
		Channel: "邮件", Content: "索赔函", OccurredAt: recoveryNow.Add(-time.Hour),
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := handler.RecordResponse(t.Context(), application.RecordRecoveryResponseCommand{
		RecoveryStep: stepOf(t, second), Answer: domain.RecoveryRejected, Reference: "来函-2", RespondedAt: recoveryNow.Add(-time.Minute),
	}); err == nil {
		t.Fatal("交不到结算也当成记下了")
	}
}

// 结算说的那一项这里没有是缺陷，不能悄悄吞掉。
func TestTheLedgerRefusesAMatterItDoesNotHave(t *testing.T) {
	ledger, err := application.NewRecoveryLedger(&recoveryMattersDouble{})
	if err != nil {
		t.Fatal(err)
	}
	err = ledger.LearnAmount(t.Context(), recoveryTenant(t), mustValue(t, domain.NewRecoveryMatterID, "recovery-9"),
		domain.RecoveryAmount{Sequence: 1, Currency: "USD", TotalMinor: 5000, DecidedAt: recoveryNow})
	if !errors.Is(err, application.ErrRecoveryMatterMissing) {
		t.Fatalf("err = %v", err)
	}
	if _, err := application.NewRecoveryHandler(application.RecoveryDeps{}); err == nil {
		t.Fatal("缺协作方也装配成了")
	}
}
