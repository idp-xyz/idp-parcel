package postgres_test

import (
	"context"
	"errors"
	"testing"
	"time"

	bentoapp "go.idp.xyz/idp-bento-go/application"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	adapter "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// 本文件对真实 PostgreSQL 16 证待批准发布载体与审批职责规则两张表（0028；ADR-0126 Decision 三）：录入落点
// 四格（新行 / 同一次录入重放 / 待批准期间修订 / 已批准后内容固定）、往返经重建门、状态推进带前态条件、
// 租户是身份不是过滤器、CHECK 守住三格痕迹与摘要前缀；规则一租户一条、撞键不覆盖、缺行即未登记。

var (
	draftSubmittedAt = time.Date(2026, 9, 1, 9, 0, 0, 0, time.UTC)
	draftApprovedAt  = time.Date(2026, 9, 1, 10, 0, 0, 0, time.UTC)
	draftPublishedAt = time.Date(2026, 9, 1, 11, 0, 0, 0, time.UTC)
)

func newDraftRegistry(t *testing.T) (*adapter.PublicationDrafts, *adapter.ApprovalDutyRules, bentoapp.Transactor, *bentopg.DB) {
	t.Helper()
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	drafts := newDraftsOn(t, db)
	rules, err := adapter.NewApprovalDutyRules(db)
	if err != nil {
		t.Fatalf("构造审批职责规则册：%v", err)
	}
	return drafts, rules, db.Transactor(), db
}

func newDraftsOn(t *testing.T, db *bentopg.DB) *adapter.PublicationDrafts {
	t.Helper()
	drafts, err := adapter.NewPublicationDrafts(db)
	if err != nil {
		t.Fatalf("构造载体册：%v", err)
	}
	return drafts
}

func draftShellIn(t *testing.T, tenant, scope, objectID, version string) domain.PublicationDraftShell {
	t.Helper()
	interval, err := domain.NewEffectiveInterval(effectiveAtRow, effectiveAtRow.Add(90*24*time.Hour))
	if err != nil {
		t.Fatalf("有效区间：%v", err)
	}
	return domain.PublicationDraftShell{
		TenantID:  pcTenant(t, tenant),
		Kind:      domain.CreditPolicyObject,
		ObjectID:  pcValue(t, domain.NewCommercialObjectID, objectID),
		Version:   pcValue(t, domain.NewCommercialVersionLabel, version),
		Scope:     pcValue(t, domain.NewCommercialScopeReference, scope),
		Effective: interval,
		References: map[domain.CommercialObjectKind]domain.CommercialObjectID{
			domain.ServiceProductObject: pcValue(t, domain.NewCommercialObjectID, "product-1"),
		},
	}
}

func creditDraftContent(t *testing.T, minor int64) domain.PublicationContent {
	t.Helper()
	interval, err := domain.NewEffectiveInterval(effectiveAtRow, time.Time{})
	if err != nil {
		t.Fatalf("正文区间：%v", err)
	}
	return domain.PublicationContent{Kind: domain.CreditPolicyObject, CreditPolicy: &domain.CreditPolicyBody{
		LegalEntity: pcValue(t, domain.NewLegalEntityReference, "legal-1"),
		Level:       pcValue(t, domain.NewAuthorityLevel, "level-commercial"),
		ChargeType:  pcValue(t, domain.NewChargeTypeReference, "charge-freight"),
		Limit:       creditAmountLimit(t, minor),
		Effective:   interval,
	}}
}

func pendingDraft(t *testing.T, shell domain.PublicationDraftShell, minor int64, submitter string) domain.PublicationDraft {
	t.Helper()
	draft, err := domain.SubmitPublicationDraft(shell, creditDraftContent(t, minor),
		pcValue(t, domain.NewOperatorSubjectReference, submitter), draftSubmittedAt)
	if err != nil {
		t.Fatalf("录入载体：%v", err)
	}
	return draft
}

func approveDraft(t *testing.T, draft domain.PublicationDraft, approver string) domain.PublicationDraft {
	t.Helper()
	subject, err := domain.NewOperatorSubject(pcValue(t, domain.NewOperatorSubjectReference, approver), nil)
	if err != nil {
		t.Fatalf("批准者：%v", err)
	}
	rule, err := domain.NewApprovalDutyRule(draft.Tenant(), true, domain.AuthorityLevel{})
	if err != nil {
		t.Fatalf("规则：%v", err)
	}
	approved, err := draft.Approve(subject, rule, draftApprovedAt)
	if err != nil {
		t.Fatalf("批准：%v", err)
	}
	return approved
}

func mustSubmitDraft(t *testing.T, transactor bentoapp.Transactor, ctx context.Context, drafts *adapter.PublicationDrafts, draft domain.PublicationDraft) ports.PublicationDraftSubmitOutcome {
	t.Helper()
	var outcome ports.PublicationDraftSubmitOutcome
	mustWithinPublicationTransaction(t, transactor, ctx, func(txCtx context.Context) error {
		var err error
		outcome, err = drafts.SubmitDraft(txCtx, draft)
		return err
	})
	return outcome
}

func mustAdvanceDraft(t *testing.T, transactor bentoapp.Transactor, ctx context.Context, drafts *adapter.PublicationDrafts, draft domain.PublicationDraft) ports.PublicationDraftAdvanceOutcome {
	t.Helper()
	var outcome ports.PublicationDraftAdvanceOutcome
	mustWithinPublicationTransaction(t, transactor, ctx, func(txCtx context.Context) error {
		var err error
		outcome, err = drafts.AdvanceDraft(txCtx, draft)
		return err
	})
	return outcome
}

func loadDraft(t *testing.T, ctx context.Context, drafts *adapter.PublicationDrafts, tenant string, shell domain.PublicationDraftShell) (domain.PublicationDraft, bool) {
	t.Helper()
	draft, found, err := drafts.LoadDraft(ctx, pcTenant(t, tenant), shell.Kind, shell.ObjectID, shell.Version)
	if err != nil {
		t.Fatalf("读载体：%v", err)
	}
	return draft, found
}

// Covers: PBC-08 行为面负向证据——载体册与规则册的三个写口在无事务上下文必须被 RequireExecutor 拒绝。拒绝先于任何
// 入参解读；载体写口里 SubmitDraft 与 AdvanceDraft 各自在拒绝之后才看状态，所以零值载体也能证到这一格。
func TestPublicationDraftWritesRefuseToRunOutsideATransaction(t *testing.T) {
	drafts, rules, _, _ := newDraftRegistry(t)
	ctx := t.Context()

	repo, _, _, _ := newSupplierAgreementContents(t)
	if _, err := repo.TerminateSupplierAgreement(ctx, ports.SupplierTermination{}, time.Now()); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务不能终止协议：%v", err)
	}
	if _, err := drafts.ReturnDraft(ctx, domain.PublicationDraft{}, "", "", time.Now()); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务不能退回：%v", err)
	}
	if _, err := drafts.SubmitDraft(ctx, domain.PublicationDraft{}); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务录入载体应返回 ErrTransactionRequired，实得：%v", err)
	}
	if _, err := drafts.AdvanceDraft(ctx, domain.PublicationDraft{}); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务推进载体应返回 ErrTransactionRequired，实得：%v", err)
	}
	if _, err := rules.SaveApprovalDutyRule(ctx, domain.ApprovalDutyRule{}); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务登记审批职责规则应返回 ErrTransactionRequired，实得：%v", err)
	}
	if _, err := rules.RegisterApprovalDutyRule(ctx, domain.ApprovalDutyRule{}, domain.OperatorSubjectReference{}); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务带登记人登记审批职责规则应返回 ErrTransactionRequired，实得：%v", err)
	}
}

// Covers: ADR-0126 Decision 三 — 录入往返经重建门：壳（含指名引用）、正文、算出的摘要、录入者与状态原样读回。
func TestADraftRoundTripsThroughTheRehydrationGate(t *testing.T) {
	drafts, _, transactor, _ := newDraftRegistry(t)
	ctx := t.Context()
	shell := draftShellIn(t, "tenant-1", "scope-1", "credit-1", "v1")
	submitted := pendingDraft(t, shell, 500_000, "op-submitter")

	if outcome := mustSubmitDraft(t, transactor, ctx, drafts, submitted); outcome != ports.PublicationDraftSaved {
		t.Fatalf("submit outcome = %s, want SAVED", outcome)
	}
	stored, found := loadDraft(t, ctx, drafts, "tenant-1", shell)
	if !found {
		t.Fatal("录入的载体读不回来")
	}
	if !stored.SameSubmissionAs(submitted) || stored.Status() != domain.PublicationDraftPendingApproval {
		t.Fatalf("读回的载体不是录入的那份：%#v", stored)
	}
	if stored.Submitter().String() != "op-submitter" || !stored.SubmittedAt().Equal(draftSubmittedAt) {
		t.Fatalf("录入者 = %s at %s", stored.Submitter(), stored.SubmittedAt())
	}
	if minor, ok := stored.Content().CreditPolicy.Limit.AmountMinor(); !ok || minor != 500_000 {
		t.Fatalf("正文额度 = %d, %v", minor, ok)
	}
	if reference, ok := stored.PublicationSpec().References[domain.ServiceProductObject]; !ok || reference.String() != "product-1" {
		t.Fatalf("指名引用没读回：%#v", stored.PublicationSpec().References)
	}
	if stored.Canonical().Digest() != submitted.Canonical().Digest() {
		t.Fatalf("摘要 %s ≠ %s", stored.Canonical().Digest(), submitted.Canonical().Digest())
	}
}

// Covers: 供应商协议以外的稿也退得回去：原因读得回来，编号与版本留着；没改就重交不算数，改过重交原因随之清掉；退过的、内容
// 已经变过的不再退一次。
func TestAReturnedDraftKeepsItsVersionUntilItIsRevised(t *testing.T) {
	drafts, _, transactor, _ := newDraftRegistry(t)
	ctx := t.Context()
	shell := draftShellIn(t, "tenant-1", "scope-1", "credit-1", "v1")
	submitted := pendingDraft(t, shell, 500_000, "op-submitter")
	mustSubmitDraft(t, transactor, ctx, drafts, submitted)
	sendBack := func(draft domain.PublicationDraft) bool {
		t.Helper()
		var returned bool
		mustWithinPublicationTransaction(t, transactor, ctx, func(txCtx context.Context) error {
			var err error
			returned, err = drafts.ReturnDraft(txCtx, draft, "op-approver", "SYN-额度写高了", draftApprovedAt)
			return err
		})
		return returned
	}

	if sendBack(pendingDraft(t, shell, 900_000, "op-submitter")) {
		t.Fatal("内容对不上的稿也退了")
	}
	if !sendBack(submitted) {
		t.Fatal("待批准的稿没退成")
	}
	if stored, _ := loadDraft(t, ctx, drafts, "tenant-1", shell); stored.ReturnReason() != "SYN-额度写高了" || stored.Status() != domain.PublicationDraftPendingApproval {
		t.Fatalf("退回之后 = %q, %s", stored.ReturnReason(), stored.Status())
	}
	if sendBack(submitted) {
		t.Fatal("退过的又退了一次")
	}
	if outcome := mustSubmitDraft(t, transactor, ctx, drafts, submitted); outcome != ports.PublicationDraftUnchangedAfterReturn {
		t.Fatalf("没改就重交 = %s, want UNCHANGED_AFTER_RETURN", outcome)
	}
	if outcome := mustSubmitDraft(t, transactor, ctx, drafts, pendingDraft(t, shell, 400_000, "op-submitter")); outcome != ports.PublicationDraftRevised {
		t.Fatalf("改过重交 = %s, want REVISED", outcome)
	}
	if stored, _ := loadDraft(t, ctx, drafts, "tenant-1", shell); stored.ReturnReason() != "" {
		t.Fatalf("改过重交之后还带着退回原因：%q", stored.ReturnReason())
	}
}

// Covers: ADR-0126 Decision 三 — 同一次录入再录是重放（行一字不动）；`待批准`期间换内容或换壳是修订（行被替换，
// 录入者随之更新）；`已批准`之后换内容答`内容已固定`、同一次录入仍是重放。
func TestSubmittingAgainDistinguishesReplayRevisionAndFixedContent(t *testing.T) {
	drafts, _, transactor, _ := newDraftRegistry(t)
	ctx := t.Context()
	shell := draftShellIn(t, "tenant-1", "scope-1", "credit-1", "v1")
	mustSubmitDraft(t, transactor, ctx, drafts, pendingDraft(t, shell, 500_000, "op-submitter"))

	if outcome := mustSubmitDraft(t, transactor, ctx, drafts, pendingDraft(t, shell, 500_000, "op-other")); outcome != ports.PublicationDraftReplayed {
		t.Fatalf("replay outcome = %s, want REPLAYED", outcome)
	}
	if stored, _ := loadDraft(t, ctx, drafts, "tenant-1", shell); stored.Submitter().String() != "op-submitter" {
		t.Fatalf("重放改动了原行的录入者：%s", stored.Submitter())
	}

	revised := pendingDraft(t, shell, 1, "op-reviser")
	if outcome := mustSubmitDraft(t, transactor, ctx, drafts, revised); outcome != ports.PublicationDraftRevised {
		t.Fatalf("revision outcome = %s, want REVISED", outcome)
	}
	stored, _ := loadDraft(t, ctx, drafts, "tenant-1", shell)
	if !stored.SameSubmissionAs(revised) || stored.Submitter().String() != "op-reviser" {
		t.Fatalf("修订没有替换行：%#v", stored)
	}

	rescoped := pendingDraft(t, draftShellIn(t, "tenant-1", "scope-2", "credit-1", "v1"), 1, "op-reviser")
	if outcome := mustSubmitDraft(t, transactor, ctx, drafts, rescoped); outcome != ports.PublicationDraftRevised {
		t.Fatalf("rescope outcome = %s, want REVISED（换壳也是修订）", outcome)
	}
	if stored, _ := loadDraft(t, ctx, drafts, "tenant-1", shell); stored.Scope().String() != "scope-2" {
		t.Fatalf("换范围没落进行：%s", stored.Scope())
	}

	if outcome := mustAdvanceDraft(t, transactor, ctx, drafts, approveDraft(t, rescoped, "op-approver")); outcome != ports.PublicationDraftAdvanced {
		t.Fatalf("advance outcome = %s, want ADVANCED", outcome)
	}
	if outcome := mustSubmitDraft(t, transactor, ctx, drafts, pendingDraft(t, shell, 2, "op-late")); outcome != ports.PublicationDraftContentFixed {
		t.Fatalf("outcome after approval = %s, want CONTENT_FIXED", outcome)
	}
	if outcome := mustSubmitDraft(t, transactor, ctx, drafts, rescoped); outcome != ports.PublicationDraftReplayed {
		t.Fatalf("same submission after approval = %s, want REPLAYED", outcome)
	}
	if stored, _ := loadDraft(t, ctx, drafts, "tenant-1", shell); stored.Status() != domain.PublicationDraftApproved {
		t.Fatalf("已批准的载体被再录改回了：%s", stored.Status())
	}
}

// Covers: ADR-0126 Decision 三 — 推进带前态条件：批准写回后读回`已批准`带批准者；发布写回后`已发布`带三刻；
// 基于过期状态的推进答`已被替换`而不是盖过去；不存在的载体答`未找到`。
func TestAdvancingADraftRequiresThePriorStateItWasBasedOn(t *testing.T) {
	drafts, _, transactor, _ := newDraftRegistry(t)
	ctx := t.Context()
	shell := draftShellIn(t, "tenant-1", "scope-1", "credit-1", "v1")
	pending := pendingDraft(t, shell, 500_000, "op-submitter")
	mustSubmitDraft(t, transactor, ctx, drafts, pending)

	approved := approveDraft(t, pending, "op-approver")
	if outcome := mustAdvanceDraft(t, transactor, ctx, drafts, approved); outcome != ports.PublicationDraftAdvanced {
		t.Fatalf("approve advance = %s", outcome)
	}
	stored, _ := loadDraft(t, ctx, drafts, "tenant-1", shell)
	approver, ok := stored.Approver()
	if stored.Status() != domain.PublicationDraftApproved || !ok || approver.String() != "op-approver" {
		t.Fatalf("读回 = %#v", stored)
	}
	if at, _ := stored.ApprovedAt(); !at.Equal(draftApprovedAt) {
		t.Fatalf("approvedAt = %s", at)
	}

	// 第二个批准者基于同一份`待批准`快照动手：库上已是`已批准`，后到者答`已被替换`。
	if outcome := mustAdvanceDraft(t, transactor, ctx, drafts, approveDraft(t, pending, "op-second")); outcome != ports.PublicationDraftAdvanceSuperseded {
		t.Fatalf("stale approve advance = %s, want SUPERSEDED", outcome)
	}
	stored, _ = loadDraft(t, ctx, drafts, "tenant-1", shell)
	if approver, _ := stored.Approver(); approver.String() != "op-approver" {
		t.Fatalf("后到的批准盖掉了先到的：%s", approver)
	}

	published, err := approved.MarkPublished(draftPublishedAt)
	if err != nil {
		t.Fatalf("mark published: %v", err)
	}
	if outcome := mustAdvanceDraft(t, transactor, ctx, drafts, published); outcome != ports.PublicationDraftAdvanced {
		t.Fatalf("publish advance = %s", outcome)
	}
	stored, _ = loadDraft(t, ctx, drafts, "tenant-1", shell)
	if at, ok := stored.PublishedAt(); stored.Status() != domain.PublicationDraftPublished || !ok || !at.Equal(draftPublishedAt) {
		t.Fatalf("发布后读回 = %#v", stored)
	}
	if outcome := mustAdvanceDraft(t, transactor, ctx, drafts, published); outcome != ports.PublicationDraftAdvanceSuperseded {
		t.Fatalf("publishing twice = %s, want SUPERSEDED", outcome)
	}

	unknown := approveDraft(t, pendingDraft(t, draftShellIn(t, "tenant-1", "scope-1", "credit-9", "v1"), 1, "op-submitter"), "op-approver")
	if outcome := mustAdvanceDraft(t, transactor, ctx, drafts, unknown); outcome != ports.PublicationDraftAdvanceNotFound {
		t.Fatalf("advancing an unknown draft = %s, want NOT_FOUND", outcome)
	}
}

// Covers: ADR-0126 Decision 三 — 批准只落在批准者读到的那一次录入上。批准者读到之后录入者换范围重录（正文与摘要
// 不变、壳变了），基于旧壳的批准写回答`已被替换`，行上的壳与`待批准`都不动；基于重录后那份的批准才落得下。只钉摘要
// 分不出这两份——摘要一样，壳不一样。
func TestApprovalLandsOnlyOnTheSubmissionTheApproverRead(t *testing.T) {
	drafts, _, transactor, _ := newDraftRegistry(t)
	ctx := t.Context()
	shell := draftShellIn(t, "tenant-1", "scope-1", "credit-1", "v1")
	mustSubmitDraft(t, transactor, ctx, drafts, pendingDraft(t, shell, 500_000, "op-submitter"))
	read, found := loadDraft(t, ctx, drafts, "tenant-1", shell)
	if !found {
		t.Fatal("批准者读不到刚录入的载体")
	}

	rescoped := pendingDraft(t, draftShellIn(t, "tenant-1", "scope-2", "credit-1", "v1"), 500_000, "op-submitter")
	if outcome := mustSubmitDraft(t, transactor, ctx, drafts, rescoped); outcome != ports.PublicationDraftRevised {
		t.Fatalf("rescope outcome = %s, want REVISED", outcome)
	}
	if rescoped.Canonical().Digest() != read.Canonical().Digest() {
		t.Fatalf("换范围不该换摘要：%s ≠ %s", rescoped.Canonical().Digest(), read.Canonical().Digest())
	}

	if outcome := mustAdvanceDraft(t, transactor, ctx, drafts, approveDraft(t, read, "op-approver")); outcome != ports.PublicationDraftAdvanceSuperseded {
		t.Fatalf("approving the shell the approver never read = %s, want SUPERSEDED", outcome)
	}
	stored, _ := loadDraft(t, ctx, drafts, "tenant-1", shell)
	if stored.Status() != domain.PublicationDraftPendingApproval || stored.Scope().String() != "scope-2" {
		t.Fatalf("基于旧壳的批准改动了行：status=%s scope=%s", stored.Status(), stored.Scope())
	}
	if _, approved := stored.Approver(); approved {
		t.Fatal("基于旧壳的批准留下了批准者")
	}

	if outcome := mustAdvanceDraft(t, transactor, ctx, drafts, approveDraft(t, stored, "op-approver")); outcome != ports.PublicationDraftAdvanced {
		t.Fatalf("approving the submission actually read = %s, want ADVANCED", outcome)
	}
}

// Covers: ADR-0003 — 租户是身份不是过滤器：他租户读不到本租户的载体，两租户同号版本各自一行。
func TestDraftsAreBoundToTheirTenant(t *testing.T) {
	drafts, _, transactor, _ := newDraftRegistry(t)
	ctx := t.Context()
	mine := draftShellIn(t, "tenant-1", "scope-1", "credit-1", "v1")
	theirs := draftShellIn(t, "tenant-2", "scope-1", "credit-1", "v1")
	mustSubmitDraft(t, transactor, ctx, drafts, pendingDraft(t, mine, 500_000, "op-1"))
	if outcome := mustSubmitDraft(t, transactor, ctx, drafts, pendingDraft(t, theirs, 1, "op-2")); outcome != ports.PublicationDraftSaved {
		t.Fatalf("他租户的同号版本应是另一行：%s", outcome)
	}

	if _, found := loadDraft(t, ctx, drafts, "tenant-2", mine); !found {
		t.Fatal("tenant-2 自己的载体读不到")
	}
	stored, _ := loadDraft(t, ctx, drafts, "tenant-2", mine)
	if minor, _ := stored.Content().CreditPolicy.Limit.AmountMinor(); minor != 1 {
		t.Fatalf("tenant-2 读到了 tenant-1 的正文：%d", minor)
	}
	if _, found := loadDraft(t, ctx, drafts, "tenant-3", mine); found {
		t.Fatal("没有载体的租户读到了别人的")
	}
}

// Covers: AT-PC-068——列出租户名下还没发布的载体（待批准与已批准），录入时刻由新到旧；已发布的、别的租户的不在其中；每一份都经重建门读回；
// 没有就交空切片；limit 非正拒。
func TestOpenDraftsListPendingAndApprovedNewestFirstWithinTheTenant(t *testing.T) {
	drafts, _, transactor, _ := newDraftRegistry(t)
	ctx := t.Context()
	at := func(minutes int) time.Time { return draftSubmittedAt.Add(time.Duration(minutes) * time.Minute) }
	submit := func(tenant, objectID string, minor int64, submittedAt time.Time) domain.PublicationDraft {
		shell := draftShellIn(t, tenant, "scope-1", objectID, "v1")
		draft, err := domain.SubmitPublicationDraft(shell, creditDraftContent(t, minor),
			pcValue(t, domain.NewOperatorSubjectReference, "op-submitter"), submittedAt)
		if err != nil {
			t.Fatalf("录入载体：%v", err)
		}
		mustSubmitDraft(t, transactor, ctx, drafts, draft)
		return draft
	}

	oldest := submit("tenant-1", "credit-old", 100, at(0))
	middle := submit("tenant-1", "credit-mid", 200, at(1))
	newest := submit("tenant-1", "credit-new", 300, at(2))
	published := submit("tenant-1", "credit-done", 400, at(3))
	submit("tenant-2", "credit-foreign", 500, at(4))

	approvedMiddle := approveDraft(t, middle, "op-approver")
	mustAdvanceDraft(t, transactor, ctx, drafts, approvedMiddle)
	approvedDone := approveDraft(t, published, "op-approver")
	mustAdvanceDraft(t, transactor, ctx, drafts, approvedDone)
	done, err := approvedDone.MarkPublished(draftPublishedAt)
	if err != nil {
		t.Fatalf("发布：%v", err)
	}
	mustAdvanceDraft(t, transactor, ctx, drafts, done)

	openListed, err := rowsOf(drafts.ListOpenDrafts(ctx, pcTenant(t, "tenant-1"), 10, firstPage(t, ports.OpenPublicationDraftPages)))
	if err != nil {
		t.Fatalf("列出未发布载体：%v", err)
	}
	listed := readableDraftsOf(t, openListed)
	names := make([]string, 0, len(listed))
	for _, draft := range listed {
		names = append(names, draft.ObjectID().String()+"/"+draft.Status().String())
	}
	want := []string{"credit-new/PENDING_APPROVAL", "credit-mid/APPROVED", "credit-old/PENDING_APPROVAL"}
	if len(names) != len(want) || names[0] != want[0] || names[1] != want[1] || names[2] != want[2] {
		t.Fatalf("列表 = %v，want %v（已发布与别家租户的不在其中，新的在前）", names, want)
	}
	if listed[0].Canonical().Digest() != newest.Canonical().Digest() || listed[2].Canonical().Digest() != oldest.Canonical().Digest() {
		t.Fatal("读回的载体摘要对不上录入时的")
	}
	if approver, approved := listed[1].Approver(); !approved || approver.String() != "op-approver" {
		t.Fatalf("已批准的一份没带批准者：%q %v", approver, approved)
	}

	limited, err := rowsOf(drafts.ListOpenDrafts(ctx, pcTenant(t, "tenant-1"), 2, firstPage(t, ports.OpenPublicationDraftPages)))
	if err != nil || len(limited) != 2 || readableDraftsOf(t, limited)[0].ObjectID().String() != "credit-new" {
		t.Fatalf("limit=2：%d 份, err = %v", len(limited), err)
	}
	none, err := rowsOf(drafts.ListOpenDrafts(ctx, pcTenant(t, "tenant-3"), 10, firstPage(t, ports.OpenPublicationDraftPages)))
	if err != nil || none == nil || len(none) != 0 {
		t.Fatalf("没有载体的租户 = (%v, %v)，应是空切片", none, err)
	}
	if _, err := rowsOf(drafts.ListOpenDrafts(ctx, pcTenant(t, "tenant-1"), 0, firstPage(t, ports.OpenPublicationDraftPages))); err == nil {
		t.Fatal("limit=0 未拒")
	}
}

// Covers: 库上 CHECK 是重建门不变量的镜像——`待批准`带批准痕迹、摘要串不以规范化版本为前缀、状态集外都进不来。
// 领域构造门拦经它进来的，CHECK 拦绕开它的那条路。
func TestDraftTableRejectsRowsTheRehydrationGateWouldRefuse(t *testing.T) {
	pool := pgtest.Pool(t)
	ctx := t.Context()

	insert := func(status string, approver string, digest string) error {
		_, err := pool.Exec(ctx,
			`INSERT INTO party_commercial.publication_draft
				(tenant_id, object_kind, object_id, version_label, scope_ref, effective_starts_at,
				 content_canonicalization, content_digest, content_document,
				 submitter_ref, submitted_at, status, approver_ref, approved_at)
			 VALUES ('tenant-1', 8, 'credit-x', 'v1', 'scope-1', now(),
			         'PCC-1', `+digest+`, '{}'::jsonb,
			         'op-1', now(), `+status+`, `+approver+`, CASE WHEN `+approver+` IS NULL THEN NULL ELSE now() END)`)
		return err
	}
	if err := insert("1", "'op-2'", "'PCC-1:abc'"); err == nil {
		t.Fatal("待批准的行带着批准者进了表")
	}
	if err := insert("2", "NULL", "'PCC-1:abc'"); err == nil {
		t.Fatal("已批准的行没有批准者进了表")
	}
	if err := insert("1", "NULL", "'sha256:abc'"); err == nil {
		t.Fatal("摘要串不带规范化版本前缀进了表")
	}
	if err := insert("4", "'op-2'", "'PCC-1:abc'"); err == nil {
		t.Fatal("状态集外的行进了表")
	}
	if err := insert("1", "NULL", "'PCC-1:abc'"); err != nil {
		t.Fatalf("一行合法的待批准载体被拒：%v", err)
	}
}

// Covers: PAR-COM-18 / ADR-0126 Decision 三 — 规则一租户一条：登记后读回逐格相同；缺行即未登记（found=false，
// 不是 error）；同内容重放、异内容冲突且原行不动；他租户读不到。
func TestApprovalDutyRuleIsRegisteredOncePerTenant(t *testing.T) {
	_, rules, transactor, db := newDraftRegistry(t)
	ctx := t.Context()
	tenant := pcTenant(t, "tenant-1")

	if _, found, err := rules.LoadApprovalDutyRule(ctx, tenant, time.Now()); err != nil || found {
		t.Fatalf("未登记应答 found=false：found=%v err=%v", found, err)
	}

	strict, err := domain.NewApprovalDutyRule(tenant, true, pcValue(t, domain.NewAuthorityLevel, "level-approver"))
	if err != nil {
		t.Fatalf("规则：%v", err)
	}
	save := func(rule domain.ApprovalDutyRule) ports.ApprovalDutyRuleSaveOutcome {
		var outcome ports.ApprovalDutyRuleSaveOutcome
		mustWithinPublicationTransaction(t, transactor, ctx, func(txCtx context.Context) error {
			var err error
			outcome, err = rules.SaveApprovalDutyRule(txCtx, rule)
			return err
		})
		return outcome
	}
	if outcome := save(strict); outcome != ports.ApprovalDutyRuleSaved {
		t.Fatalf("save outcome = %s", outcome)
	}
	loaded, found, err := rules.LoadApprovalDutyRule(ctx, tenant, time.Now())
	if err != nil || !found {
		t.Fatalf("读回：found=%v err=%v", found, err)
	}
	level, required := loaded.RequiredApproverLevel()
	if !loaded.RequiresDistinctSubjects() || !required || level.String() != "level-approver" {
		t.Fatalf("读回的规则变了：%#v", loaded)
	}

	// 已撤回的新版本不能把当前生效的旧登记重放误判为冲突。
	mustWithinPublicationTransaction(t, transactor, ctx, func(txCtx context.Context) error {
		executor, err := db.RequireExecutor(txCtx)
		if err != nil {
			return err
		}
		_, err = executor.Exec(txCtx, `INSERT INTO party_commercial.publication_approval_duty_rule
    (tenant_id,revision,state,requires_distinct_subjects) VALUES($1,2,'CANCELLED',false)`, tenant.String())
		return err
	})
	if outcome := save(strict); outcome != ports.ApprovalDutyRuleAlreadyRegistered {
		t.Fatalf("replay outcome = %s", outcome)
	}
	loose, err := domain.NewApprovalDutyRule(tenant, false, domain.AuthorityLevel{})
	if err != nil {
		t.Fatalf("规则：%v", err)
	}
	if outcome := save(loose); outcome != ports.ApprovalDutyRuleContentConflict {
		t.Fatalf("conflict outcome = %s", outcome)
	}
	if loaded, _, _ := rules.LoadApprovalDutyRule(ctx, tenant, time.Now()); !loaded.RequiresDistinctSubjects() {
		t.Fatal("冲突写入改动了原行")
	}

	if _, found, err := rules.LoadApprovalDutyRule(ctx, pcTenant(t, "tenant-2"), time.Now()); err != nil || found {
		t.Fatalf("他租户读到了本租户的规则：found=%v err=%v", found, err)
	}

	// 两格都不要求的规则是一条合法声明，读回时 required=false 而不是空串等级。
	other := pcTenant(t, "tenant-2")
	permissive, err := domain.NewApprovalDutyRule(other, false, domain.AuthorityLevel{})
	if err != nil {
		t.Fatalf("规则：%v", err)
	}
	if outcome := save(permissive); outcome != ports.ApprovalDutyRuleSaved {
		t.Fatalf("permissive save = %s", outcome)
	}
	loaded, found, err = rules.LoadApprovalDutyRule(ctx, other, time.Now())
	if err != nil || !found || loaded.RequiresDistinctSubjects() {
		t.Fatalf("permissive 读回：%#v %v %v", loaded, found, err)
	}
	if _, required := loaded.RequiredApproverLevel(); required {
		t.Fatal("没要求等级的规则读回来带了等级")
	}
}

// Covers: AT-PC-069——壳摘要经载体册一个来回不变：录入答复里算出的串（内存里的载体）与之后读回算出的串必须相等，否则五步流程拿录入答复里的壳摘要
// 去批会永远答已变更。时刻带微秒以下的尾巴，是载体册存时刻的精度会截掉的那一种。
func TestShellDigestSurvivesTheRegisterRoundTrip(t *testing.T) {
	drafts, _, transactor, _ := newDraftRegistry(t)
	ctx := t.Context()
	shell := draftShellIn(t, "tenant-1", "scope-1", "credit-roundtrip", "v1")
	interval, err := domain.NewEffectiveInterval(
		effectiveAtRow.Add(600*time.Nanosecond), effectiveAtRow.Add(90*24*time.Hour+700*time.Nanosecond))
	if err != nil {
		t.Fatalf("有效区间：%v", err)
	}
	shell.Effective = interval
	draft, err := domain.SubmitPublicationDraft(shell, creditDraftContent(t, 100),
		pcValue(t, domain.NewOperatorSubjectReference, "op-submitter"), draftSubmittedAt)
	if err != nil {
		t.Fatalf("录入载体：%v", err)
	}
	mustSubmitDraft(t, transactor, ctx, drafts, draft)
	stored, found := loadDraft(t, ctx, drafts, "tenant-1", shell)
	if !found {
		t.Fatal("读不回刚录入的载体")
	}
	if stored.ShellDigest() != draft.ShellDigest() {
		t.Fatalf("壳摘要经载体册一个来回变了：录入时 %s，读回 %s", draft.ShellDigest(), stored.ShellDigest())
	}
}

// Covers: 管理台登记面——带登记人登记后，读回的登记事实里有登记人与登记时刻；同一条规则由另一个人再登是重放，册上记着的
// 仍是头一个人；没给登记人的登记被拒；受控命令登的行读回来登记人为空，不读成任何人。
func TestApprovalDutyRuleKeepsWhoRegisteredIt(t *testing.T) {
	_, rules, transactor, _ := newDraftRegistry(t)
	ctx := t.Context()
	tenant := pcTenant(t, "tenant-1")

	if _, found, err := rules.ReadApprovalDutyRuleRecord(ctx, tenant); err != nil || found {
		t.Fatalf("未登记应答 found=false：found=%v err=%v", found, err)
	}
	rule, err := domain.NewApprovalDutyRule(tenant, true, domain.AuthorityLevel{})
	if err != nil {
		t.Fatalf("规则：%v", err)
	}
	first := pcValue(t, domain.NewOperatorSubjectReference, "issuer#admin-1")
	second := pcValue(t, domain.NewOperatorSubjectReference, "issuer#admin-2")
	register := func(registrant domain.OperatorSubjectReference) ports.ApprovalDutyRuleSaveOutcome {
		var outcome ports.ApprovalDutyRuleSaveOutcome
		mustWithinPublicationTransaction(t, transactor, ctx, func(txCtx context.Context) error {
			var err error
			outcome, err = rules.RegisterApprovalDutyRule(txCtx, rule, registrant)
			return err
		})
		return outcome
	}
	if outcome := register(first); outcome != ports.ApprovalDutyRuleSaved {
		t.Fatalf("register outcome = %s", outcome)
	}
	record, found, err := rules.ReadApprovalDutyRuleRecord(ctx, tenant)
	if err != nil || !found {
		t.Fatalf("读回：found=%v err=%v", found, err)
	}
	if record.Registrant != first || record.RegisteredAt.IsZero() || !record.Rule.RequiresDistinctSubjects() {
		t.Fatalf("读回的登记事实不对：%+v", record)
	}

	if outcome := register(second); outcome != ports.ApprovalDutyRuleAlreadyRegistered {
		t.Fatalf("replay outcome = %s", outcome)
	}
	if record, _, _ := rules.ReadApprovalDutyRuleRecord(ctx, tenant); record.Registrant != first {
		t.Fatalf("重放换掉了登记人：%v", record.Registrant)
	}

	err = transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		_, err := rules.RegisterApprovalDutyRule(txCtx, rule, domain.OperatorSubjectReference{})
		return err
	})
	if err == nil {
		t.Fatal("没给登记人的登记没有被拒")
	}

	other := pcTenant(t, "tenant-2")
	commanded, err := domain.NewApprovalDutyRule(other, false, domain.AuthorityLevel{})
	if err != nil {
		t.Fatalf("规则：%v", err)
	}
	mustWithinPublicationTransaction(t, transactor, ctx, func(txCtx context.Context) error {
		_, err := rules.SaveApprovalDutyRule(txCtx, commanded)
		return err
	})
	record, found, err = rules.ReadApprovalDutyRuleRecord(ctx, other)
	if err != nil || !found || record.Registrant.String() != "" {
		t.Fatalf("受控命令登的行：%+v found=%v err=%v", record, found, err)
	}
}
