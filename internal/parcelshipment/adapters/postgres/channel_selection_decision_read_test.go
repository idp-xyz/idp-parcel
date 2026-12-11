package postgres_test

import (
	"context"
	"reflect"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	adapter "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
)

// 本文件对真实 PostgreSQL 16 证「渠道择优决定」登记册的伴生运营查阅读口（票 label-channel/23）：
// 并列冲突列表只列 TIED、按决定时刻倒序、可按对象收窄、租户隔离在 SQL 条件上、从未择优过答空；
// 按标识取一条带回逐候选四格与出局因由，别的租户拿同一个标识取不到；limit 非正拒。

// tiedDecisionsFixture 往库里落四条记录：同一租户同一对象两条并列（先后一小时）、同一租户另一对象
// 一条并列、同一租户一条选出唯一者（不该出现在冲突列表里）、另一租户一条并列（不该跨租户可见）。
func tiedDecisionsFixture(t *testing.T) (registry decisionReadRegistry, tenant domain.TenantID, subject domain.ChannelSelectionSubject) {
	t.Helper()
	adapterRegistry, transactor, _ := newChannelSelectionDecisions(t)
	ctx := t.Context()
	subject = selectionSubjectFixture(t, "scope-a", "mapping-1")
	otherSubject := selectionSubjectFixture(t, "scope-a", "mapping-2")

	earlierTie := decisionFixture(t, "tie-earlier", "tenant-1", subject, selectionDecidedAt,
		pricedCandidateFixture(t, "cand-a", "10.00", "eval-a1"),
		pricedCandidateFixture(t, "cand-b", "10.00", "eval-b1"),
		unpriceableCandidateFixture(t, "cand-c", domain.ChannelCostPendingEvidence),
	)
	laterTie := decisionFixture(t, "tie-later", "tenant-1", subject, selectionDecidedAt.Add(time.Hour),
		pricedCandidateFixture(t, "cand-a", "9.00", ""),
		pricedCandidateFixture(t, "cand-b", "9.00", ""),
	)
	otherSubjectTie := decisionFixture(t, "tie-other-subject", "tenant-1", otherSubject, selectionDecidedAt.Add(30*time.Minute),
		pricedCandidateFixture(t, "cand-x", "5.00", ""),
		pricedCandidateFixture(t, "cand-y", "5.00", ""),
	)
	resolved := decisionFixture(t, "resolved", "tenant-1", subject, selectionDecidedAt.Add(2*time.Hour),
		pricedCandidateFixture(t, "cand-a", "8.00", ""),
		pricedCandidateFixture(t, "cand-b", "9.00", ""),
	)
	otherTenantTie := decisionFixture(t, "tie-other-tenant", "tenant-2", subject, selectionDecidedAt.Add(3*time.Hour),
		pricedCandidateFixture(t, "cand-a", "7.00", ""),
		pricedCandidateFixture(t, "cand-b", "7.00", ""),
	)
	// 刻意打乱写入次序：列表顺序要来自决定时刻，不来自写入先后。
	for _, decision := range []domain.ChannelSelectionDecision{resolved, laterTie, otherTenantTie, earlierTie, otherSubjectTie} {
		mustAppendDecision(t, transactor, ctx, adapterRegistry, decision)
	}
	return adapterRegistry, earlierTie.Tenant(), subject
}

// decisionReadRegistry 是本文件消费的读口形状：与端口一致，同一只适配器同时是写侧登记册与读侧读口。
type decisionReadRegistry interface {
	ports.ChannelSelectionDecisionRegistry
	ports.ChannelSelectionDecisionRead
}

// Covers: 并列冲突列表只列结论为 TIED 的记录，按决定时刻倒序；选出唯一者的记录与别的租户的记录不混进来；
// 每条带回逐候选结果（并列各一条、出局带因由、评价引用有则带无则缺席）。
func TestTiedDecisionsAreListedNewestFirstWithinTheTenant(t *testing.T) {
	registry, tenant, _ := tiedDecisionsFixture(t)

	listed, err := rowsOf(registry.ListTiedChannelSelectionDecisions(t.Context(), wholeTenantScope(tenant), ports.EveryTiedChannelSelection(), 10, firstPage(t, ports.TiedChannelSelectionPages)))
	if err != nil {
		t.Fatalf("列并列冲突：%v", err)
	}
	if len(listed) != 3 {
		t.Fatalf("并列冲突 %d 条，want 3（两条同对象 + 一条另一对象；选出者与另一租户不列）", len(listed))
	}
	if listed[0].ID().String() != "tie-later" || listed[1].ID().String() != "tie-other-subject" || listed[2].ID().String() != "tie-earlier" {
		t.Fatalf("顺序应是最近的冲突在最上面，实得 %s / %s / %s", listed[0].ID(), listed[1].ID(), listed[2].ID())
	}
	for _, decision := range listed {
		if decision.Conclusion() != domain.ChannelSelectionConcludedTied {
			t.Fatalf("%s 的结论 = %s，冲突列表里不该有非 TIED 的记录", decision.ID(), decision.Conclusion())
		}
		if decision.Tenant() != tenant {
			t.Fatalf("%s 属租户 %s，跨租户可见", decision.ID(), decision.Tenant())
		}
	}

	earlier := listed[2]
	results := earlier.Results()
	if len(results) != 3 {
		t.Fatalf("tie-earlier 逐候选 %d 条，want 3", len(results))
	}
	if results[0].Outcome() != domain.ChannelCandidateTied || results[1].Outcome() != domain.ChannelCandidateTied {
		t.Fatalf("并列的两家应各记 TIED，实得 %s / %s", results[0].Outcome(), results[1].Outcome())
	}
	if evaluation, present := results[0].Evaluation(); !present || evaluation.String() != "eval-a1" {
		t.Fatalf("cand-a 的评价引用应带回：%v/%v", evaluation, present)
	}
	grade, excluded := results[2].Exclusion()
	if results[2].Outcome() != domain.ChannelCandidateExcluded || !excluded || grade != domain.ChannelCostPendingEvidence {
		t.Fatalf("cand-c 应是带 PENDING_EVIDENCE 因由的出局，实得 %s/%v/%v", results[2].Outcome(), grade, excluded)
	}
}

// Covers: 按对象收窄只剩该（范围 + 映射）下的冲突，仍倒序；limit 截页取最近的那几条。
func TestTiedDecisionsCanBeNarrowedToASubjectAndPaged(t *testing.T) {
	registry, tenant, subject := tiedDecisionsFixture(t)

	narrowed, err := rowsOf(registry.ListTiedChannelSelectionDecisions(t.Context(), wholeTenantScope(tenant), ports.TiedChannelSelectionsOf(subject), 10, firstPage(t, ports.TiedChannelSelectionPages)))
	if err != nil {
		t.Fatalf("按对象收窄：%v", err)
	}
	if len(narrowed) != 2 || narrowed[0].ID().String() != "tie-later" || narrowed[1].ID().String() != "tie-earlier" {
		t.Fatalf("收窄后应只剩该对象的两条并按倒序，实得 %+v", ids(narrowed))
	}

	paged, err := rowsOf(registry.ListTiedChannelSelectionDecisions(t.Context(), wholeTenantScope(tenant), ports.EveryTiedChannelSelection(), 1, firstPage(t, ports.TiedChannelSelectionPages)))
	if err != nil {
		t.Fatalf("截页：%v", err)
	}
	if len(paged) != 1 || paged[0].ID().String() != "tie-later" {
		t.Fatalf("limit=1 应只回最近的那条，实得 %+v", ids(paged))
	}
}

// Covers: 从未择优过的租户答空切片而不是错误（ADR-0077 Decision 四：空册本身就是内容）；limit 非正是
// 调用方编程错误，判据同本包其余列表读口。
func TestTiedDecisionsAnswerEmptyForATenantThatNeverSelected(t *testing.T) {
	registry, _, _ := tiedDecisionsFixture(t)

	empty, err := rowsOf(registry.ListTiedChannelSelectionDecisions(t.Context(), wholeTenantScope(mustBuild(t, domain.NewTenantID, "tenant-never")), ports.EveryTiedChannelSelection(), 10, firstPage(t, ports.TiedChannelSelectionPages)))
	if err != nil {
		t.Fatalf("从未择优过的租户：%v", err)
	}
	if empty == nil || len(empty) != 0 {
		t.Fatalf("应得空切片（非 nil），实得 %#v", empty)
	}

	if _, err := registry.ListTiedChannelSelectionDecisions(t.Context(), wholeTenantScope(mustBuild(t, domain.NewTenantID, "tenant-1")), ports.EveryTiedChannelSelection(), 0, firstPage(t, ports.TiedChannelSelectionPages)); err == nil {
		t.Fatal("limit=0 应被拒")
	}
}

// Covers: 按（租户 + 决定标识）取一条带回整条记录连逐候选四格与出局因由；同一个标识在别的租户下取不到，
// 答「没有」而不是错误。
func TestADecisionIsFoundByIdentityOnlyWithinItsTenant(t *testing.T) {
	registry, tenant, subject := tiedDecisionsFixture(t)

	found, present, err := registry.FindChannelSelectionDecision(t.Context(), wholeTenantScope(tenant), mustBuild(t, domain.NewChannelSelectionDecisionID, "tie-earlier"))
	if err != nil || !present {
		t.Fatalf("按标识取：present=%v err=%v", present, err)
	}
	if found.Subject() != subject || found.Conclusion() != domain.ChannelSelectionConcludedTied ||
		!found.DecidedAt().Equal(selectionDecidedAt) || found.Rule() != domain.ChannelSelectionByCostOnly {
		t.Fatalf("头部不对：%+v", found)
	}
	results := found.Results()
	if len(results) != 3 || results[2].Candidate().String() != "cand-c" {
		t.Fatalf("逐候选结果应按形成时次序带回三条：%+v", results)
	}

	resolved, present, err := registry.FindChannelSelectionDecision(t.Context(), wholeTenantScope(tenant), mustBuild(t, domain.NewChannelSelectionDecisionID, "resolved"))
	if err != nil || !present || resolved.Conclusion() != domain.ChannelSelectionConcludedSelected {
		t.Fatalf("选出唯一者的记录按标识也取得到：present=%v err=%v conclusion=%s", present, err, resolved.Conclusion())
	}
	if selected, chosen := resolved.Selected(); !chosen || selected.String() != "cand-a" {
		t.Fatalf("选中者应是 cand-a：%v/%v", selected, chosen)
	}

	_, present, err = registry.FindChannelSelectionDecision(t.Context(), wholeTenantScope(mustBuild(t, domain.NewTenantID, "tenant-2")), mustBuild(t, domain.NewChannelSelectionDecisionID, "tie-earlier"))
	if err != nil || present {
		t.Fatalf("别的租户拿同一个标识应取不到：present=%v err=%v", present, err)
	}
	_, present, err = registry.FindChannelSelectionDecision(t.Context(), wholeTenantScope(tenant), mustBuild(t, domain.NewChannelSelectionDecisionID, "never-decided"))
	if err != nil || present {
		t.Fatalf("不存在的标识应答没有：present=%v err=%v", present, err)
	}
}

func ids(decisions []domain.ChannelSelectionDecision) []string {
	out := make([]string, 0, len(decisions))
	for _, decision := range decisions {
		out = append(out, decision.ID().String())
	}
	return out
}

// Covers: dox/contexts/parcel-shipment.md「渠道并列裁决」读面——按一批决定标识读回它们上面的裁决：裁过的原样读回（点名的
// 候选、依据、裁的人与时刻），没裁过的不在交回里；别的租户拿同样的标识读不到；一条标识都不给不去读库。
func TestChannelTieRulingsAreReadBackForTheDecisionsAsked(t *testing.T) {
	registry, transactor, pool := newChannelSelectionDecisions(t)
	ctx := t.Context()
	subject := selectionSubjectFixture(t, "scope-a", "mapping-1")
	ruledAt := selectionDecidedAt.Add(5 * time.Minute)
	var ruled []domain.ChannelTieRuling
	for _, id := range []string{"tie-ruled", "tie-waiting", "tie-ruled-too"} {
		decision := decisionFixture(t, id, "tenant-1", subject, selectionDecidedAt,
			pricedCandidateFixture(t, "cand-a", "10.00", ""), pricedCandidateFixture(t, "cand-b", "10.00", ""))
		mustAppendDecision(t, transactor, ctx, registry, decision)
		if id == "tie-waiting" {
			continue
		}
		ruling, err := domain.RuleChannelTie(decision, mustBuild(t, domain.NewChannelCandidateID, "cand-b"), "SYN-BASIS-"+id, "OPERATOR/SYN-RULER", ruledAt)
		if err != nil {
			t.Fatalf("形成裁决：%v", err)
		}
		ruled = append(ruled, ruling)
	}
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	rulings, err := adapter.NewChannelTieRulings(db)
	if err != nil {
		t.Fatal(err)
	}
	mustWithinTransaction(t, db.Transactor(), ctx, func(txCtx context.Context) error {
		for _, ruling := range ruled {
			if err := rulings.Append(txCtx, ruling); err != nil {
				return err
			}
		}
		return nil
	})

	tenant := mustBuild(t, domain.NewTenantID, "tenant-1")
	asked := []domain.ChannelSelectionDecisionID{
		mustBuild(t, domain.NewChannelSelectionDecisionID, "tie-ruled"),
		mustBuild(t, domain.NewChannelSelectionDecisionID, "tie-waiting"),
		mustBuild(t, domain.NewChannelSelectionDecisionID, "never-decided"),
	}
	read, err := registry.ListChannelTieRulings(ctx, tenant, asked)
	if err != nil {
		t.Fatalf("读裁决：%v", err)
	}
	if len(read) != 1 || read[0] != ruled[0] {
		t.Fatalf("只该读回问到的、裁过的那一条，原样：%+v", read)
	}
	if read[0].Decision().String() != "tie-ruled" || read[0].Candidate().String() != "cand-b" || read[0].Basis() != "SYN-BASIS-tie-ruled" ||
		read[0].RuledBy() != "OPERATOR/SYN-RULER" || !read[0].RuledAt().Equal(ruledAt) {
		t.Fatalf("裁决各格读回不对：%+v", read[0])
	}

	if other, err := registry.ListChannelTieRulings(ctx, mustBuild(t, domain.NewTenantID, "tenant-2"), asked); err != nil || len(other) != 0 {
		t.Fatalf("别的租户拿同样的标识应读不到：%+v %v", other, err)
	}
	if none, err := registry.ListChannelTieRulings(ctx, tenant, nil); err != nil || none != nil {
		t.Fatalf("一条标识都不给应答空：%+v %v", none, err)
	}
}

// Covers: dox/contexts/parcel-shipment.md「渠道并列裁决」并列的去向在真库上——只列还等人裁的那一问留下：这件包裹在
// 这个对象下最新的一条、此后又没建成覆盖它的面单交易的，加上没记包裹判不出的。被取代的（此后又比过，不论并列还是选出，
// 同刻按标识分先后）、此后建成交易的（裁决建立的与手工指名建立的，交易覆盖多件也算）不留；决定之前建的交易、别的对象下
// 的决定、别的租户的决定与交易都不算数。裁了而交易没建成的仍留。逐条带出的两样事实与清单的筛选是同一个口径：按事实判出
// 的去向说还等人裁的，恰是清单留下的那几条。
func TestAwaitingTiedDecisionsAreThoseNothingHasHappenedToSince(t *testing.T) {
	registry, transactor, pool := newChannelSelectionDecisions(t)
	ctx := t.Context()
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	transactions, err := adapter.NewLabelTransactions(db)
	if err != nil {
		t.Fatal(err)
	}
	rulings, err := adapter.NewChannelTieRulings(db)
	if err != nil {
		t.Fatal(err)
	}
	subject := selectionSubjectFixture(t, "scope-a", "mapping-1")
	otherSubject := selectionSubjectFixture(t, "scope-a", "mapping-2")
	at := func(after time.Duration) time.Time { return selectionDecidedAt.Add(after) }
	tie := func(id, tenant string, of domain.ChannelSelectionSubject, parcel string, when time.Time) domain.ChannelSelectionDecision {
		return decisionFixtureFor(t, id, tenant, of, parcel, when,
			pricedCandidateFixture(t, "cand-a", "10.00", ""), pricedCandidateFixture(t, "cand-b", "10.00", ""))
	}
	ruled := tie("tie-ruled", "tenant-1", subject, "DPCL-1", at(10*time.Minute))
	ruledNotEstablished := tie("tie-ruled-not-established", "tenant-1", subject, "DPCL-5", at(200*time.Minute))
	decisions := []domain.ChannelSelectionDecision{
		tie("tie-before-ruling", "tenant-1", subject, "DPCL-1", at(0)),
		ruled,
		tie("tie-first-try", "tenant-1", subject, "DPCL-2", at(time.Hour)),
		tie("tie-retried", "tenant-1", subject, "DPCL-2", at(2*time.Hour)),
		tie("tie-other-tenant", "tenant-2", subject, "DPCL-2", at(150*time.Minute)),
		tie("tie-manually-established", "tenant-1", subject, "DPCL-3", at(3*time.Hour)),
		tie("tie-after-earlier-transaction", "tenant-1", subject, "DPCL-4", at(190*time.Minute)),
		ruledNotEstablished,
		tie("tie-unrecorded", "tenant-1", subject, "", at(220*time.Minute)),
		tie("tie-first-subject", "tenant-1", subject, "DPCL-6", at(4*time.Hour)),
		tie("tie-other-subject", "tenant-1", otherSubject, "DPCL-6", at(5*time.Hour)),
		tie("tie-then-selected", "tenant-1", subject, "DPCL-7", at(6*time.Hour)),
		decisionFixtureFor(t, "selected-later", "tenant-1", subject, "DPCL-7", at(7*time.Hour),
			pricedCandidateFixture(t, "cand-a", "8.00", ""), pricedCandidateFixture(t, "cand-b", "9.00", "")),
		tie("tie-same-a", "tenant-1", subject, "DPCL-8", at(8*time.Hour)),
		tie("tie-same-b", "tenant-1", subject, "DPCL-8", at(8*time.Hour)),
	}
	for _, decision := range decisions {
		mustAppendDecision(t, transactor, ctx, registry, decision)
	}
	for _, transaction := range []domain.LabelTransaction{
		establishedLabelTransactionFixtureAt(t, "tenant-1", "LT-1", at(11*time.Minute), "DPCL-1"),
		establishedLabelTransactionFixtureAt(t, "tenant-1", "LT-1-RETRY", at(20*time.Minute), "DPCL-1"),
		establishedLabelTransactionFixtureAt(t, "tenant-2", "LT-OTHER-TENANT", at(160*time.Minute), "DPCL-2"),
		establishedLabelTransactionFixtureAt(t, "tenant-1", "LT-3", at(210*time.Minute), "DPCL-9", "DPCL-3"),
		establishedLabelTransactionFixtureAt(t, "tenant-1", "LT-4", at(180*time.Minute), "DPCL-4"),
	} {
		mustInsertLabelTransaction(t, db.Transactor(), ctx, transactions, transaction)
	}
	var appended []domain.ChannelTieRuling
	for _, decision := range []domain.ChannelSelectionDecision{ruled, ruledNotEstablished} {
		ruling, err := domain.RuleChannelTie(decision, mustBuild(t, domain.NewChannelCandidateID, "cand-b"), "SYN-BASIS", "OPERATOR/SYN-RULER", decision.DecidedAt().Add(time.Second))
		if err != nil {
			t.Fatalf("形成裁决：%v", err)
		}
		appended = append(appended, ruling)
	}
	mustWithinTransaction(t, db.Transactor(), ctx, func(txCtx context.Context) error {
		for _, ruling := range appended {
			if err := rulings.Append(txCtx, ruling); err != nil {
				return err
			}
		}
		return nil
	})

	tenant := mustBuild(t, domain.NewTenantID, "tenant-1")
	awaitingPage, err := registry.ListTiedChannelSelectionDecisions(ctx, wholeTenantScope(tenant), ports.EveryTiedChannelSelection().AwaitingOnly(), 50, firstPage(t, ports.TiedChannelSelectionPages))
	if err != nil {
		t.Fatalf("列还等人裁的：%v", err)
	}
	wantAwaiting := []string{
		"tie-same-b", "tie-other-subject", "tie-first-subject", "tie-unrecorded",
		"tie-ruled-not-established", "tie-after-earlier-transaction", "tie-retried",
	}
	if got := ids(awaitingPage.Rows); !reflect.DeepEqual(got, wantAwaiting) || awaitingPage.Total != int64(len(wantAwaiting)) {
		t.Fatalf("还等人裁的 = %v（共 %d），want %v", got, awaitingPage.Total, wantAwaiting)
	}
	narrowed, err := rowsOf(registry.ListTiedChannelSelectionDecisions(ctx, wholeTenantScope(tenant), ports.TiedChannelSelectionsOf(otherSubject).AwaitingOnly(), 50, firstPage(t, ports.TiedChannelSelectionPages)))
	if err != nil || !reflect.DeepEqual(ids(narrowed), []string{"tie-other-subject"}) {
		t.Fatalf("按对象收窄后还等人裁的 = %v %v", ids(narrowed), err)
	}
	firstTwo, err := registry.ListTiedChannelSelectionDecisions(ctx, wholeTenantScope(tenant), ports.EveryTiedChannelSelection().AwaitingOnly(), 2, firstPage(t, ports.TiedChannelSelectionPages))
	if err != nil || !reflect.DeepEqual(ids(firstTwo.Rows), wantAwaiting[:2]) || firstTwo.Total != int64(len(wantAwaiting)) || firstTwo.Next == "" {
		t.Fatalf("截页 = %v（共 %d，下一页 %q）%v", ids(firstTwo.Rows), firstTwo.Total, firstTwo.Next, err)
	}

	everyTie, err := rowsOf(registry.ListTiedChannelSelectionDecisions(ctx, wholeTenantScope(tenant), ports.EveryTiedChannelSelection(), 50, firstPage(t, ports.TiedChannelSelectionPages)))
	if err != nil || len(everyTie) != 13 {
		t.Fatalf("全部并列应有 13 条（处理过的也在）：%v %v", ids(everyTie), err)
	}
	asked := make([]domain.ChannelSelectionDecisionID, 0, len(everyTie)+1)
	for _, decision := range everyTie {
		asked = append(asked, decision.ID())
	}
	asked = append(asked, mustBuild(t, domain.NewChannelSelectionDecisionID, "never-decided"))
	followUps, err := registry.ListChannelTieFollowUps(ctx, tenant, asked)
	if err != nil {
		t.Fatalf("取之后的事实：%v", err)
	}
	type facts struct {
		superseded, established bool
		transaction             string
	}
	got := map[string]facts{}
	for _, followUp := range followUps {
		got[followUp.Decision.String()] = facts{followUp.Superseded, followUp.Established, followUp.Transaction.String()}
	}
	want := map[string]facts{
		"tie-before-ruling":             {true, true, "LT-1"},
		"tie-ruled":                     {false, true, "LT-1"},
		"tie-first-try":                 {true, false, ""},
		"tie-retried":                   {false, false, ""},
		"tie-manually-established":      {false, true, "LT-3"},
		"tie-after-earlier-transaction": {false, false, ""},
		"tie-ruled-not-established":     {false, false, ""},
		"tie-first-subject":             {false, false, ""},
		"tie-other-subject":             {false, false, ""},
		"tie-then-selected":             {true, false, ""},
		"tie-same-a":                    {true, false, ""},
		"tie-same-b":                    {false, false, ""},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("之后的事实（没记包裹的那条不该在）=\n%+v\nwant\n%+v", got, want)
	}

	awaited := map[string]bool{}
	for _, id := range wantAwaiting {
		awaited[id] = true
	}
	for _, decision := range everyTie {
		fact := got[decision.ID().String()]
		standing, err := domain.JudgeChannelTieStanding(decision, fact.superseded, fact.established)
		if err != nil || standing.StillAwaited() != awaited[decision.ID().String()] {
			t.Fatalf("%s 按事实判成 %s（%v），清单留没留它 = %v：两处口径不一", decision.ID(), standing, err, awaited[decision.ID().String()])
		}
	}
	for _, decision := range everyTie {
		parcel, recorded := decision.Parcel()
		switch decision.ID().String() {
		case "tie-retried":
			if !recorded || parcel.String() != "DPCL-2" {
				t.Fatalf("包裹没从库里带回：%v/%v", parcel, recorded)
			}
		case "tie-unrecorded":
			if recorded {
				t.Fatalf("没记包裹的决定读回却带了：%v", parcel)
			}
		}
	}
	found, present, err := registry.FindChannelSelectionDecision(ctx, wholeTenantScope(tenant), mustBuild(t, domain.NewChannelSelectionDecisionID, "tie-manually-established"))
	if parcel, recorded := found.Parcel(); err != nil || !present || !recorded || parcel.String() != "DPCL-3" {
		t.Fatalf("按标识取回的决定应带包裹：%v/%v %v %v", parcel, recorded, present, err)
	}

	if other, err := registry.ListChannelTieFollowUps(ctx, mustBuild(t, domain.NewTenantID, "tenant-3"), asked); err != nil || len(other) != 0 {
		t.Fatalf("别的租户拿同样的标识应取不到：%+v %v", other, err)
	}
	if none, err := registry.ListChannelTieFollowUps(ctx, tenant, nil); err != nil || none != nil {
		t.Fatalf("一条标识都不给应答空：%+v %v", none, err)
	}
}

// Covers: dox/contexts/parcel-shipment.md「渠道择优决定」读面上的没选出——清单只列结论为没选出、此后既没再比过也没建成覆盖
// 那件包裹的面单交易的决定，不混进并列；之后的事实带出那件包裹所属的委托与运单号，包裹不在任何委托上即都空。
func TestUnselectedDecisionsAreThoseNoCardHasBeenFixedForSince(t *testing.T) {
	registry, transactor, pool := newChannelSelectionDecisions(t)
	ctx := t.Context()
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	requests, err := adapter.NewShipmentRequests(db)
	if err != nil {
		t.Fatal(err)
	}
	transactions, err := adapter.NewLabelTransactions(db)
	if err != nil {
		t.Fatal(err)
	}
	// 委托夹具声明 parcel-1 与 parcel-2，开立时没取到运单号；补一个号，看读面带不带得出来。
	mustInsert(t, db.Transactor(), ctx, requests, submittedShipmentRequest(t, "req-key-1", "request-1"))
	if _, err := pool.Exec(ctx, `UPDATE parcel_shipment.shipment_request SET document_number = 'SYN-WB-1', document_number_absence = NULL WHERE shipment_request_id = 'request-1'`); err != nil {
		t.Fatalf("补运单号：%v", err)
	}

	subject := selectionSubjectFixture(t, "scope-a", "mapping-1")
	at := func(after time.Duration) time.Time { return selectionDecidedAt.Add(after) }
	none := func(id, parcel string, when time.Time) domain.ChannelSelectionDecision {
		return decisionFixtureFor(t, id, "tenant-1", subject, parcel, when,
			unpriceableCandidateFixture(t, "cand-a", domain.ChannelCostPendingEvidence),
			unpriceableCandidateFixture(t, "cand-b", domain.ChannelCostConflict))
	}
	for _, decision := range []domain.ChannelSelectionDecision{
		none("none-open", "parcel-1", at(0)),
		none("none-fixed", "parcel-9", at(time.Hour)),
		none("none-retried-first", "parcel-3", at(2*time.Hour)),
		none("none-retried-again", "parcel-3", at(3*time.Hour)),
		decisionFixtureFor(t, "tie-not-listed", "tenant-1", subject, "parcel-4", at(4*time.Hour),
			pricedCandidateFixture(t, "cand-a", "10.00", ""), pricedCandidateFixture(t, "cand-b", "10.00", "")),
	} {
		mustAppendDecision(t, transactor, ctx, registry, decision)
	}
	mustInsertLabelTransaction(t, db.Transactor(), ctx, transactions,
		establishedLabelTransactionFixtureAt(t, "tenant-1", "LT-FIXED", at(90*time.Minute), "parcel-9"))

	tenant := mustBuild(t, domain.NewTenantID, "tenant-1")
	open, err := rowsOf(registry.ListTiedChannelSelectionDecisions(ctx, wholeTenantScope(tenant),
		ports.EveryTiedChannelSelection().Unselected().AwaitingOnly(), 50, firstPage(t, ports.TiedChannelSelectionPages)))
	if err != nil || !reflect.DeepEqual(ids(open), []string{"none-retried-again", "none-open"}) {
		t.Fatalf("还没处理的没选出 = %v %v", ids(open), err)
	}
	if exclusion, excluded := open[1].Results()[1].Exclusion(); !excluded || exclusion != domain.ChannelCostConflict {
		t.Fatalf("逐候选出局因由没读回：%v/%v", exclusion, excluded)
	}
	every, err := rowsOf(registry.ListTiedChannelSelectionDecisions(ctx, wholeTenantScope(tenant),
		ports.EveryTiedChannelSelection().Unselected(), 50, firstPage(t, ports.TiedChannelSelectionPages)))
	if err != nil || len(every) != 4 {
		t.Fatalf("全部没选出应有 4 条、不含并列：%v %v", ids(every), err)
	}

	followUps, err := registry.ListChannelTieFollowUps(ctx, tenant, []domain.ChannelSelectionDecisionID{
		mustBuild(t, domain.NewChannelSelectionDecisionID, "none-open"),
		mustBuild(t, domain.NewChannelSelectionDecisionID, "none-fixed"),
	})
	if err != nil || len(followUps) != 2 {
		t.Fatalf("取之后的事实：%+v %v", followUps, err)
	}
	byID := map[string]ports.ChannelTieFollowUp{}
	for _, followUp := range followUps {
		byID[followUp.Decision.String()] = followUp
	}
	if got := byID["none-open"]; got.ShipmentRequest != "request-1" || got.DocumentNumber != "SYN-WB-1" || got.Established {
		t.Fatalf("没选出的那件包裹应带出委托与运单号：%+v", got)
	}
	if got := byID["none-fixed"]; got.ShipmentRequest != "" || got.DocumentNumber != "" || !got.Established || got.Transaction.String() != "LT-FIXED" {
		t.Fatalf("不在委托上的包裹两格应空、补齐后建成的交易应带出：%+v", got)
	}
}
