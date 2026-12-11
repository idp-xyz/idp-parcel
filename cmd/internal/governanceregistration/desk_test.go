package governanceregistration

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	aipg "go.idp.xyz/idp-parcel/internal/accessidentity/adapters/postgres"
	governancehttp "go.idp.xyz/idp-parcel/internal/pilotgovernance/adapters/http"
	"go.idp.xyz/idp-parcel/internal/pilotgovernance/domain"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// 本文件对真实 PostgreSQL 证「试点治理」页的登记台（隔离合成 S）：开通把对照与区间成对登上、停在半路照实说、重跑不另登；
// 暂停一人即成；提议要另一个人确认，自己确认被拒，二次确认答已确认，提议人可撤回。

const deskSelfAuthority = "SYN-AUTHORITY-SELF"

var (
	alice = governancehttp.Requester{Tenant: "SYN-TENANT-01", Operator: "OPERATOR/https://id.syn.example/dex#SYN-OPERATOR-ALICE"}
	bob   = governancehttp.Requester{Tenant: "SYN-TENANT-01", Operator: "OPERATOR/https://id.syn.example/dex#SYN-OPERATOR-BOB"}
	carol = governancehttp.Requester{Tenant: "SYN-TENANT-01", Operator: "OPERATOR/https://id.syn.example/dex#SYN-OPERATOR-CAROL"}
)

type deskFixture struct {
	db   *bentopg.DB
	desk *Desk
	regs Registrars
}

func newDeskFixture(t *testing.T, selfAuthority string) *deskFixture {
	t.Helper()
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	desk, err := BuildDesk(db, selfAuthority)
	if err != nil {
		t.Fatalf("装配登记台：%v", err)
	}
	return &deskFixture{db: db, desk: desk, regs: desk.regs}
}

func (fixture *deskFixture) count(t *testing.T, query string, args ...any) int {
	t.Helper()
	querier, err := fixture.db.ReadExecutor(t.Context())
	if err != nil {
		t.Fatalf("取读执行器：%v", err)
	}
	var count int
	if err := querier.QueryRow(t.Context(), query, args...).Scan(&count); err != nil {
		t.Fatalf("数行：%v", err)
	}
	return count
}

func decisionRequirement(kind accessidentity.DecisionKind) governancehttp.AdmissionItem {
	return governancehttp.AdmissionItem{Capability: accessidentity.CapabilityOperationDecision.String(), FactKind: kind.String()}
}

func opening(scope string, at time.Time, items ...governancehttp.AdmissionItem) governancehttp.OpeningRequest {
	return governancehttp.OpeningRequest{Requester: alice, ObjectScope: scope, StartsAt: at, Basis: "SYN-BASIS/opening", Items: items}
}

func TestOpeningPairsTheMappingWithTheIntervalAndRerunsLandNothingNew(t *testing.T) {
	fixture := newDeskFixture(t, deskSelfAuthority)
	ctx := t.Context()
	at := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	kinds := accessidentity.DecisionKinds()
	fresh, mapped, contested := decisionRequirement(kinds[0]), decisionRequirement(kinds[1]), decisionRequirement(kinds[2])

	// 只有对照在册的那一对：开通只补区间。
	mappings, err := aipg.NewAdmissionScopeMappings(fixture.db)
	if err != nil {
		t.Fatal(err)
	}
	interval, err := accessidentity.NewEffectiveInterval(at.Add(-time.Hour), time.Time{})
	if err != nil {
		t.Fatal(err)
	}
	existing, err := accessidentity.NewAdmissionScopeMapping("SYN-TENANT-01", "SYN-MAP-EXISTING",
		accessidentity.AdmissionRequirement{Capability: mapped.Capability, FactKind: mapped.FactKind}, "SYN-SCOPE-A", interval, "SYN-BASIS/cli")
	if err != nil {
		t.Fatal(err)
	}
	if err := fixture.db.Transactor().WithinTransaction(ctx, func(txCtx context.Context) error {
		_, err := mappings.RegisterAdmissionScopeMapping(txCtx, existing)
		return err
	}); err != nil {
		t.Fatalf("预登对照：%v", err)
	}
	// 区间撞别的权威的那一对：对照落了、区间被拒并逐对列出冲突。
	other, _ := json.Marshal(authorityIntervalDocument{ObjectScope: "SYN-SCOPE-A", Capability: contested.Capability,
		FactKind: contested.FactKind, Authority: "SYN-AUTHORITY-OTHER", FromAt: at.Add(-time.Hour)})
	if answer := Execute(ctx, domain.ChannelCommandAuthorityInterval, other, CommandLineChannel("SYN-OS-USER", "SYN-HOST"), fixture.regs); !answer.Landed {
		t.Fatalf("预登别的权威的区间：%s", answer.Message)
	}

	items, err := fixture.desk.OpenAdmission(ctx, opening("SYN-SCOPE-A", at, fresh, mapped, contested))
	if err != nil {
		t.Fatal(err)
	}
	want := [][2]string{{stepLanded, stepLanded}, {stepAlreadyInPlace, stepLanded}, {stepLanded, stepRefused}}
	for index, item := range items {
		if item.Mapping.State != want[index][0] || item.Interval.State != want[index][1] {
			t.Errorf("第 %s 对 = 对照 %+v / 区间 %+v，want %v", item.FactKind, item.Mapping, item.Interval, want[index])
		}
	}
	if len(items[2].Interval.Conflicts) != 1 || !strings.Contains(items[2].Interval.Conflicts[0], "SYN-AUTHORITY-OTHER") {
		t.Errorf("冲突对 = %v", items[2].Interval.Conflicts)
	}
	if got := fixture.count(t, `SELECT count(*) FROM pilot_governance.channel_execution WHERE operator = $1 AND command = 'authority-interval'`, alice.Operator); got != 2 {
		t.Errorf("区间留痕记操作者 %d 行，want 2", got)
	}

	// 重跑同一份：已在册的对照、已覆盖的区间都答已在位，册上不多一行；撞了的那一对照旧被拒。
	again, err := fixture.desk.OpenAdmission(ctx, opening("SYN-SCOPE-A", at, fresh, mapped, contested))
	if err != nil {
		t.Fatal(err)
	}
	want = [][2]string{{stepAlreadyInPlace, stepAlreadyInPlace}, {stepAlreadyInPlace, stepAlreadyInPlace}, {stepAlreadyInPlace, stepRefused}}
	for index, item := range again {
		if item.Mapping.State != want[index][0] || item.Interval.State != want[index][1] {
			t.Errorf("重跑第 %s 对 = 对照 %+v / 区间 %+v，want %v", item.FactKind, item.Mapping, item.Interval, want[index])
		}
	}
	if got := fixture.count(t, `SELECT count(*) FROM access_identity.admission_scope_mapping WHERE tenant_id = 'SYN-TENANT-01'`); got != 3 {
		t.Errorf("对照 %d 行，want 3", got)
	}
	if got := fixture.count(t, `SELECT count(*) FROM pilot_governance.authority_interval WHERE authority = $1`, deskSelfAuthority); got != 2 {
		t.Errorf("本产品区间 %d 行，want 2", got)
	}

	// 已对照到别的对象范围的那一对不改道：对照被拒，区间没走。
	elsewhere, err := fixture.desk.OpenAdmission(ctx, opening("SYN-SCOPE-B", at, fresh))
	if err != nil {
		t.Fatal(err)
	}
	if elsewhere[0].Mapping.Outcome != "MAPPED_TO_ANOTHER_SCOPE" || elsewhere[0].Interval.State != stepNotReached {
		t.Errorf("换对象范围 = %+v", elsewhere[0])
	}
}

func TestOpeningWithoutTheSelfAuthoritySaysTheIntervalIsNotConfigured(t *testing.T) {
	fixture := newDeskFixture(t, "")
	items, err := fixture.desk.OpenAdmission(t.Context(), opening("SYN-SCOPE-A", time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC),
		decisionRequirement(accessidentity.DecisionKinds()[0])))
	if err != nil {
		t.Fatal(err)
	}
	if items[0].Mapping.State != stepLanded || items[0].Interval.Outcome != "SELF_AUTHORITY_NOT_CONFIGURED" {
		t.Errorf("权威串未配置 = %+v", items[0])
	}
}

func TestSuspensionIsOnePersonAndTracesTheOperator(t *testing.T) {
	fixture := newDeskFixture(t, deskSelfAuthority)
	answer, err := fixture.desk.Suspend(t.Context(), alice, suspendInput())
	if err != nil || !answer.Landed || answer.Verdict != "REGISTERED" {
		t.Fatalf("暂停 = %+v, %v", answer, err)
	}
	if got := fixture.count(t, `SELECT count(*) FROM pilot_governance.channel_execution
		WHERE command = 'suspend' AND operator = $1 AND os_user IS NULL AND hostname IS NULL`, alice.Operator); got != 1 {
		t.Errorf("暂停留痕 %d 行，want 1", got)
	}
	missing := strings.Replace(string(suspendInput()), `"executedBy": "declared-duty-officer",`, ``, 1)
	rejected, err := fixture.desk.Suspend(t.Context(), alice, []byte(missing))
	if err != nil || rejected.Landed || rejected.Verdict != "INPUT_REJECTED" {
		t.Fatalf("缺执行人 = %+v, %v", rejected, err)
	}
}

func TestAStageReviewProposalTakesASecondOperator(t *testing.T) {
	fixture := newDeskFixture(t, deskSelfAuthority)
	ctx := t.Context()
	review := stageReviewJSON("SYN-CANDIDATE-SET-1", "params/intake-v1", "objective/intake-lp", "GO", "", `[]`)

	proposed, err := fixture.desk.Propose(ctx, alice, "stage-review", review)
	if err != nil || proposed.Outcome != outcomeProposed || proposed.Proposal == nil {
		t.Fatalf("提议 = %+v, %v", proposed, err)
	}
	id := proposed.Proposal.ProposalID
	again, err := fixture.desk.Propose(ctx, alice, "stage-review", review)
	if err != nil || again.Outcome != outcomeAlreadyProposed || again.Proposal.ProposalID != id {
		t.Fatalf("同内容再提 = %+v, %v", again, err)
	}
	if got := fixture.count(t, `SELECT count(*) FROM pilot_governance.stage_review`); got != 0 {
		t.Fatalf("提议就落了评审：%d 行", got)
	}

	if _, err := fixture.desk.Confirm(ctx, alice, id); !errors.Is(err, domain.ErrSelfConfirmation) {
		t.Fatalf("自己确认 err = %v", err)
	}
	confirmed, err := fixture.desk.Confirm(ctx, bob, id)
	if err != nil || confirmed.Outcome != outcomeConfirmed || !confirmed.Registration.Landed ||
		confirmed.Proposal.State != string(domain.ProposalConfirmed) || confirmed.Proposal.ClosedBy != bob.Operator {
		t.Fatalf("别人确认 = %+v, %v", confirmed, err)
	}
	if got := fixture.count(t, `SELECT count(*) FROM pilot_governance.stage_review`); got != 1 {
		t.Errorf("评审 %d 行，want 1", got)
	}
	if got := fixture.count(t, `SELECT count(*) FROM pilot_governance.channel_execution WHERE command = 'stage-review' AND operator = $1`, bob.Operator); got != 1 {
		t.Errorf("评审留痕记确认人 %d 行，want 1", got)
	}
	if got := fixture.count(t, `SELECT count(*) FROM pilot_governance.registration_proposal
		WHERE proposal_id = $1 AND proposed_by = $2 AND closed_by = $3 AND state = 'CONFIRMED'`, id, alice.Operator, bob.Operator); got != 1 {
		t.Errorf("提议册没记下提议人与确认人")
	}
	for _, who := range []governancehttp.Requester{bob, carol, alice} {
		replay, err := fixture.desk.Confirm(ctx, who, id)
		if err != nil || replay.Outcome != outcomeAlreadyConfirmed {
			t.Errorf("%s 二次确认 = %+v, %v", who.Operator, replay, err)
		}
	}
	if got := fixture.count(t, `SELECT count(*) FROM pilot_governance.stage_review`); got != 1 {
		t.Errorf("二次确认之后评审 %d 行，want 1", got)
	}
}

func TestAProposalTheRegisterWillNotTakeIsRefusedAtPreviewOrAtConfirmation(t *testing.T) {
	fixture := newDeskFixture(t, deskSelfAuthority)
	ctx := t.Context()

	// 恢复一条没登过的暂停：预演就落不了，不立提议。
	preview, err := fixture.desk.Propose(ctx, alice, "resume", resumeInput("suspension-9"))
	if err != nil || preview.Outcome != outcomePreviewRefused || preview.Proposal != nil || preview.Registration.Landed {
		t.Fatalf("预演被拒 = %+v, %v", preview, err)
	}
	if got := fixture.count(t, `SELECT count(*) FROM pilot_governance.registration_proposal`); got != 0 {
		t.Fatalf("预演被拒却立了提议：%d 行", got)
	}

	// 提议时落得了、确认时撞上后来登的区间：记被拒，冲突原样留下。
	review := grantingInterval(t, stageReviewJSON("SYN-CANDIDATE-SET-2", "params/intake-v2", "objective/intake-lp-2", "GO", "", `[]`))
	proposed, err := fixture.desk.Propose(ctx, alice, "stage-review", review)
	if err != nil || proposed.Outcome != outcomeProposed {
		t.Fatalf("提议 = %+v, %v", proposed, err)
	}
	blocking, _ := json.Marshal(authorityIntervalDocument{ObjectScope: "SYN-SCOPE-GRANTED", Capability: "SYN-CAPABILITY",
		FactKind: "SYN-FACT", Authority: "SYN-AUTHORITY-OTHER", FromAt: time.Date(2026, 8, 1, 0, 0, 0, 0, time.UTC)})
	if answer := Execute(ctx, domain.ChannelCommandAuthorityInterval, blocking, CommandLineChannel("SYN-OS-USER", "SYN-HOST"), fixture.regs); !answer.Landed {
		t.Fatalf("登挡路的区间：%s", answer.Message)
	}
	refused, err := fixture.desk.Confirm(ctx, bob, proposed.Proposal.ProposalID)
	if err != nil || refused.Outcome != outcomeRefused || refused.Proposal.State != string(domain.ProposalRefused) ||
		len(refused.Registration.Conflicts) == 0 {
		t.Fatalf("确认时被拒 = %+v, %v", refused, err)
	}
	if got := fixture.count(t, `SELECT count(*) FROM pilot_governance.stage_review`); got != 0 {
		t.Errorf("被拒的评审落了 %d 行", got)
	}
	if _, err := fixture.desk.Confirm(ctx, carol, proposed.Proposal.ProposalID); !errors.Is(err, domain.ErrProposalClosed) {
		t.Errorf("被拒之后再确认 err = %v", err)
	}
}

func TestOnlyTheProposerWithdraws(t *testing.T) {
	fixture := newDeskFixture(t, deskSelfAuthority)
	ctx := t.Context()
	if answer, err := fixture.desk.Suspend(ctx, alice, suspendInput()); err != nil || !answer.Landed {
		t.Fatalf("暂停 = %+v, %v", answer, err)
	}
	proposed, err := fixture.desk.Propose(ctx, alice, "resume", resumeInput("suspension-9"))
	if err != nil || proposed.Outcome != outcomeProposed {
		t.Fatalf("提议恢复 = %+v, %v", proposed, err)
	}
	id := proposed.Proposal.ProposalID
	if _, err := fixture.desk.Withdraw(ctx, bob, id); !errors.Is(err, domain.ErrNotTheProposer) {
		t.Fatalf("别人撤回 err = %v", err)
	}
	withdrawn, err := fixture.desk.Withdraw(ctx, alice, id)
	if err != nil || withdrawn.Outcome != outcomeWithdrawn || withdrawn.Proposal.State != string(domain.ProposalWithdrawn) {
		t.Fatalf("提议人撤回 = %+v, %v", withdrawn, err)
	}
	if _, err := fixture.desk.Confirm(ctx, bob, id); !errors.Is(err, domain.ErrProposalClosed) {
		t.Fatalf("撤回之后确认 err = %v", err)
	}
	if _, err := fixture.desk.Confirm(ctx, bob, "SYN-PROPOSAL-MISSING"); !errors.Is(err, governancehttp.ErrProposalNotFound) {
		t.Fatalf("确认不存在的提议 err = %v", err)
	}
	if got := fixture.count(t, `SELECT count(*) FROM pilot_governance.resumption_decision`); got != 0 {
		t.Errorf("撤回的恢复落了 %d 行", got)
	}
	listed, err := fixture.desk.ListProposals(ctx)
	if err != nil || len(listed) != 1 || listed[0].State != string(domain.ProposalWithdrawn) {
		t.Errorf("提议列表 = %+v, %v", listed, err)
	}
	if _, err := fixture.desk.Propose(ctx, alice, "suspend", suspendInput()); !errors.Is(err, domain.ErrProposalCommandNotTwoPerson) {
		t.Errorf("暂停进了提议册：%v", err)
	}
}

func resumeInput(suspensionID string) []byte {
	return []byte(`{
		"suspensionId": "` + suspensionID + `",
		"releaseEvidence": "evidence-pack/release-9",
		"consistencyCheck": "consistency/check-9",
		"inventory": {
			"takenAt": "2026-08-25T00:00:00Z",
			"entries": [{
				"objectIdentity": "SYN-OBJECT-1",
				"currentFacts": "facts/syn-1",
				"currentAuthority": "SYN-AUTHORITY-SELF",
				"responsibleParty": "SYN-PARTY",
				"nextAction": "continue",
				"reviewBy": "2026-09-01T00:00:00Z"
			}]
		},
		"decidedBy": "declared-business-owner",
		"decidedAt": "2026-08-25T01:00:00Z",
		"effectiveAt": "2026-08-25T02:00:00Z"
	}`)
}

func grantingInterval(t *testing.T, review []byte) []byte {
	t.Helper()
	var document map[string]any
	if err := json.Unmarshal(review, &document); err != nil {
		t.Fatal(err)
	}
	document["grantedInterval"] = map[string]any{
		"objectScope": "SYN-SCOPE-GRANTED", "capability": "SYN-CAPABILITY", "factKind": "SYN-FACT",
		"authority": deskSelfAuthority, "fromAt": "2026-08-23T00:00:00Z",
	}
	raw, err := json.Marshal(document)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}
