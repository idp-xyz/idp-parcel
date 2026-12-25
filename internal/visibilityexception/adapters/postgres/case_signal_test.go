package postgres_test

import (
	"context"
	"errors"
	"maps"
	"net/url"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
	adapter "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
	"go.idp.xyz/idp-parcel/migrations"
)

// Covers: 迁移 0047 补先前立的案件是为哪条信号立的——同一件包裹、分诊时刻就是建立时刻的那一对补上；同一刻两条信号对着一件案件、
// 或时刻对不上的留空，不猜；别的租户同名的不串。
func TestMigration0047PairsOldCasesWithTheSignalTheyWereEstablishedFor(t *testing.T) {
	ctx := t.Context()
	conn, err := pgx.Connect(ctx, pgtest.FreshDatabase(t))
	if err != nil {
		t.Fatalf("连空库：%v", err)
	}
	defer conn.Close(context.WithoutCancel(ctx))
	if _, err := conn.Exec(ctx, `CREATE SCHEMA visibility_exception`); err != nil {
		t.Fatal(err)
	}
	assets, err := migrations.VisibilityException()
	if err != nil {
		t.Fatal(err)
	}
	const target = "0047_case_signals_and_evidence"
	applied := false
	for _, asset := range assets {
		if asset.Name == target {
			applied = true
			for _, seed := range []struct{ tenant, episode, parcel, triaged, caseID, established string }{
				{"SYN-T1", "EP-PAIRED", "SYN-P1", "2026-11-01T01:00:00Z", "CASE-PAIRED", "2026-11-01T01:00:00Z"},
				{"SYN-T1", "EP-TWIN-A", "SYN-P2", "2026-11-01T02:00:00Z", "CASE-TWIN", "2026-11-01T02:00:00Z"},
				{"SYN-T1", "EP-TWIN-B", "SYN-P2", "2026-11-01T02:00:00Z", "", ""},
				{"SYN-T1", "EP-LATE", "SYN-P3", "2026-11-01T03:00:00Z", "CASE-LATE", "2026-11-01T03:00:01Z"},
				{"SYN-T2", "EP-OTHER", "SYN-P1", "2026-11-01T01:00:00Z", "", ""},
			} {
				if _, err := conn.Exec(ctx, `INSERT INTO visibility_exception.signal_episode
						(episode_id, tenant_id, parcel_ref, kind_ref, rule_ref, confidence_ref, hits, started_at, last_hit_at, causal_condition, fact_basis)
					VALUES ($1, $2, $3, 'DELIVERY_FAILED', 'SYN-R/v1', 'SOURCE_CONFIRMED', 1, $4, $4, 'RECORDED_BEFORE_CAUSAL_CONDITION', '[]')`,
					seed.episode, seed.tenant, seed.parcel, seed.triaged); err != nil {
					t.Fatalf("落旧信号 %s：%v", seed.episode, err)
				}
				if _, err := conn.Exec(ctx, `INSERT INTO visibility_exception.triage_conclusion (episode_id, tenant_id, outcome, rule_ref, triaged_at)
					VALUES ($1, $2, 'AUTO_ESTABLISH', 'SYN-TRIAGE/v1', $3)`, seed.episode, seed.tenant, seed.triaged); err != nil {
					t.Fatalf("落旧结论 %s：%v", seed.episode, err)
				}
				if seed.caseID == "" {
					continue
				}
				if _, err := conn.Exec(ctx, `INSERT INTO visibility_exception.exception_case
						(tenant_id, case_id, root_parcel, impact_scope, responsible_team, phase, established_at)
					VALUES ($1, $2, $3, $3, 'SYN-TEAM', 'AWAITING_RESPONSE', $4)`, seed.tenant, seed.caseID, seed.parcel, seed.established); err != nil {
					t.Fatalf("落旧案件 %s：%v", seed.caseID, err)
				}
			}
		}
		if _, err := conn.Exec(ctx, asset.SQL); err != nil {
			t.Fatalf("施加 %s：%v", asset.Name, err)
		}
	}
	if !applied {
		t.Fatalf("没有找到迁移 %s", target)
	}
	rows, err := conn.Query(ctx, `SELECT episode_id, case_id || ' ' || linkage FROM visibility_exception.case_signal`)
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]string{}
	var episode, link string
	if _, err := pgx.ForEachRow(rows, []any{&episode, &link}, func() error { got[episode] = link; return nil }); err != nil {
		t.Fatal(err)
	}
	if want := map[string]string{"EP-PAIRED": "CASE-PAIRED AUTO_ESTABLISHED"}; !maps.Equal(got, want) {
		t.Fatalf("补上的对应 = %v, want %v", got, want)
	}
}

// Covers: 信号册推出的两格——停在哪一步与对客户走到哪一步，连同各自的分面与多值筛选；同一条信号先待授权、再确认披露的，看最晚那份
// 决定；要告诉而还没告诉的带着照通知策略算出的时限；发送失败的单列；照要告诉的客户账户点名。案件册的 notices 随它的信号走，照并进来的那件货点名也找得到案件。
func TestTheSignalBookTellsWhereEachSignalStandsAndHowFarTheCustomerWasTold(t *testing.T) {
	fixture := newCaseReviewFixture(t)
	ctx := t.Context()
	tenant := reviewValue(t, domain.NewTenantID, "tenant-a")
	fixture.inTx(t, ctx, func(txCtx context.Context) error {
		for id, outcome := range map[string]domain.TriageOutcome{
			"ep-review": domain.ManualReviewRequired, "ep-attach": domain.AttachToExistingCase, "ep-watch": domain.NoCaseNeeded,
			"ep-case": domain.AutoEstablishCase, "ep-over": domain.ManualReviewRequired,
		} {
			if err := fixture.episodes.SaveRaised(txCtx, raisedRecord(t, openedEpisode(t, id, "parcel-"+id, "STALLED", factBaseAt), "tenant-a", "parcel-"+id, "STALLED", outcome)); err != nil {
				return err
			}
		}
		return nil
	})
	for _, statement := range []string{
		`UPDATE visibility_exception.signal_episode SET ended_at = last_hit_at + interval '1 hour', release_basis = 'SYN-RELEASE' WHERE episode_id = 'ep-over'`,
		`INSERT INTO visibility_exception.disclosure_decision (tenant_id, episode_id, customer_ref, decided_at, disclosure_policy_ref, conclusion, content_ref)
		 VALUES ('tenant-a', 'ep-review', 'customer-1', '2026-11-01T01:00:00Z', 'disclosure-policy/v1', 'AWAITING_AUTHORIZATION', NULL),
		        ('tenant-a', 'ep-case', 'customer-1', '2026-11-01T01:00:00Z', 'disclosure-policy/v1', 'DISCLOSE', 'content/v1'),
		        ('tenant-a', 'ep-attach', 'customer-1', '2026-11-01T01:00:00Z', 'disclosure-policy/v1', 'DISCLOSE', 'content/v1'),
		        ('tenant-a', 'ep-watch', 'customer-1', '2026-11-01T01:00:00Z', 'disclosure-policy/v1', 'NOT_YET_DISCLOSABLE', NULL)`,
		`INSERT INTO visibility_exception.disclosure_decision (tenant_id, episode_id, customer_ref, decided_at, disclosure_policy_ref, conclusion, content_ref, decided_by, authorizes_decided_at)
		 VALUES ('tenant-a', 'ep-review', 'customer-1', '2026-11-01T02:00:00Z', 'disclosure-policy/v1', 'DISCLOSE', 'content/v1', 'https://issuer#alice', '2026-11-01T01:00:00Z')`,
		`INSERT INTO visibility_exception.notification_policy (tenant_id, disclosure_policy_ref, channel_ref, deadline_after, obligation_ref, approved_by)
		 VALUES ('tenant-a', 'disclosure-policy/v1', 'EMAIL', interval '24 hours', 'SUBMITTED_TO_CHANNEL', 'SYN-甲')`,
	} {
		if _, err := fixture.pool.Exec(ctx, statement); err != nil {
			t.Fatalf("准备：%v", err)
		}
	}
	read := func(raw string) cataloguepage.Result[ports.SignalEpisodeCatalogueRow] {
		t.Helper()
		values, err := url.ParseQuery(raw)
		if err != nil {
			t.Fatal(err)
		}
		page, err := fixture.review.ListSignalEpisodes(ctx, tenant, customerscope.All(), 50, pageQuery(t, ports.SignalEpisodePages, values))
		if err != nil {
			t.Fatalf("读 %q：%v", raw, err)
		}
		return page
	}
	page := read("")
	standing := map[string]string{}
	for _, row := range page.Rows {
		standing[row.EpisodeID] = row.Step + " " + row.Notice.Stage
	}
	want := map[string]string{
		"ep-review": "REVIEW TO_SEND", "ep-attach": "ATTACH TO_SEND", "ep-watch": "WATCH WITHHELD", "ep-case": "ON_CASE TO_SEND", "ep-over": "OVER NOT_JUDGED",
	}
	if !maps.Equal(standing, want) {
		t.Fatalf("各停在 %v, want %v", standing, want)
	}
	counted := map[string]int64{}
	for _, facet := range page.Facets["step"] {
		counted[facet.Value] = facet.Count
	}
	if !maps.Equal(counted, map[string]int64{"REVIEW": 1, "ATTACH": 1, "WATCH": 1, "ON_CASE": 1, "OVER": 1}) {
		t.Fatalf("分面 = %v", counted)
	}
	if page := read("step=REVIEW&step=ATTACH"); page.Total != 2 {
		t.Fatalf("要复核的 = %d", page.Total)
	}
	if page := read("step=REVIEW"); len(page.Rows) != 1 || !page.Rows[0].Notice.Authorized || page.Rows[0].Notice.DecidedBy != "https://issuer#alice" {
		t.Fatalf("确认过的那一条 = %+v", page.Rows)
	} else if due := page.Rows[0].Notice.Deadline; due == nil || !due.Equal(time.Date(2026, 11, 2, 2, 0, 0, 0, time.UTC)) || page.Rows[0].Notice.Channel != "EMAIL" {
		t.Fatalf("还没告诉的，时限要从确认那一刻起算出来 = %+v", page.Rows[0].Notice)
	}
	if page := read("step=WATCH"); page.Rows[0].Notice.Deadline != nil {
		t.Fatalf("不告诉客户的没有时限 = %+v", page.Rows[0].Notice)
	}
	if page := read("customer=customer-1&notice=TO_SEND"); page.Total != 3 {
		t.Fatalf("要告诉这家的 = %d", page.Total)
	}
	if page := read("customer=customer-2"); page.Total != 0 {
		t.Fatalf("别家的 = %d", page.Total)
	}
	if page := read("case=case-ep-case"); len(page.Rows) != 1 || page.Rows[0].OnCase == nil || page.Rows[0].OnCase.DocumentNumber != "EX-case-ep-case" {
		t.Fatalf("案件上的信号 = %+v", page.Rows)
	}

	failed := reviewNotification(t, "notice-1", "customer-1", "ep-case", time.Date(2026, 11, 1, 1, 0, 0, 0, time.UTC))
	if err := failed.RecordMilestone(domain.NotificationFailed, time.Date(2026, 11, 1, 1, 5, 0, 0, time.UTC)); err != nil {
		t.Fatal(err)
	}
	fixture.inTx(t, ctx, func(txCtx context.Context) error {
		_, err := fixture.notifications.Save(txCtx, tenant, failed)
		return err
	})
	if page := read("notice=SEND_FAILED"); len(page.Rows) != 1 || page.Rows[0].EpisodeID != "ep-case" || len(page.Rows[0].Notice.Milestones) != 2 || page.Rows[0].Notice.Deadline == nil {
		t.Fatalf("没发成的 = %+v", page.Rows)
	}
	cases, err := fixture.review.ListExceptionCases(ctx, tenant, customerscope.All(), 50, firstPage(t, ports.ExceptionCasePages))
	if err != nil || len(cases.Rows) != 1 || len(cases.Rows[0].Notices) != 1 || cases.Rows[0].Notices[0] != "SEND_FAILED" {
		t.Fatalf("案件册 = %+v %v", cases.Rows, err)
	}

	if _, err := fixture.pool.Exec(ctx, `INSERT INTO visibility_exception.case_signal (tenant_id, episode_id, case_id, linkage, grounds, linked_by, linked_at)
		VALUES ('tenant-a', 'ep-review', 'case-ep-case', 'ATTACHED', '同一班车', 'https://issuer#alice', now())`); err != nil {
		t.Fatal(err)
	}
	for parcel, want := range map[string]int64{"parcel-ep-case": 1, "parcel-ep-review": 1, "parcel-ep-watch": 0} {
		page, err := fixture.review.ListExceptionCases(ctx, tenant, customerscope.All(), 50, pageQuery(t, ports.ExceptionCasePages, url.Values{"parcel": {parcel}}))
		var counted int64
		for _, facet := range page.Facets["phase"] {
			counted += facet.Count
		}
		if err != nil || page.Total != want || int64(len(page.Rows)) != want || counted != want {
			t.Fatalf("%s 所在的案件 = %d 件、%d 行、分面 %v（%v），want %d", parcel, page.Total, len(page.Rows), page.Facets["phase"], err, want)
		}
	}
}

// Covers: 归案三口与材料挂案件无事务即拒（ErrTransactionRequired），不改用连接池——锁只在事务里才锁得住，立了案而对应没落成会
// 留下一件不知道为哪条信号立的案件。
func TestCaseSignalWritesRefuseToRunOutsideATransaction(t *testing.T) {
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatal(err)
	}
	signals, err := adapter.NewCaseSignals(db)
	if err != nil {
		t.Fatal(err)
	}
	evidence, err := adapter.NewEvidenceItems(db)
	if err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()
	if err := signals.LockSignal(ctx, domain.TenantID{}, domain.EpisodeID{}); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务锁信号应返回 ErrTransactionRequired，实得：%v", err)
	}
	if err := signals.SaveEstablished(ctx, domain.TenantID{}, nil, domain.CaseSignal{}); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务立案应返回 ErrTransactionRequired，实得：%v", err)
	}
	if err := signals.SaveAttached(ctx, domain.TenantID{}, domain.CaseSignal{}); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务并案应返回 ErrTransactionRequired，实得：%v", err)
	}
	if err := evidence.CiteForCase(ctx, ports.CaseEvidenceCitation{}); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务挂材料应返回 ErrTransactionRequired，实得：%v", err)
	}
}
