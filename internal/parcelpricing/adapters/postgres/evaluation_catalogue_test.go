package postgres_test

import (
	"context"
	"encoding/json"
	"net/url"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	adapter "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// 本文件对真实 PostgreSQL 16 证评价登记册读面（票 admin-skeleton-closure-batch/03，
// 形状照 ADR-0077）：检索列面照登转写、快照列不透出、跨租户不可见、空租户答空列表、
// limit 生效且非正拒。
//
// 夹具以测试内 SQL 插行铺设（S 级合成行，SYN- 前缀）：评价是业务事实，写入方是渠道
// 墙后的评价编排，没有登记 CLI 可借用；经领域构造整份评价再 Save 属编排用例的测试
// 疆界，读面机制验证只需要「册上有行」这个事实本身。插行经过迁移钉住的全部 CHECK，
// 合规行不代表真实经营数据。
func newEvaluationCatalogue(t *testing.T) (*adapter.EvaluationCatalogue, *pgxpool.Pool) {
	t.Helper()
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	catalogue, err := adapter.NewEvaluationCatalogue(db)
	if err != nil {
		t.Fatalf("构造评价册读面：%v", err)
	}
	return catalogue, pool
}

// insertEvaluationRow 直插一行合规评价（见文件头：机制验证的夹具纪律；直用池 Exec
// 是 visibilityexception 读面测试的既有先例）。
func insertEvaluationRow(
	t *testing.T,
	pool *pgxpool.Pool,
	ctx context.Context,
	evaluationID, tenantID, status string,
	recordedAt time.Time,
) {
	t.Helper()
	insertEvaluationSnapshot(t, pool, ctx, evaluationID, tenantID, status, recordedAt, map[string]any{"synthetic": true})
}

func insertEvaluationSnapshot(
	t *testing.T,
	pool *pgxpool.Pool,
	ctx context.Context,
	evaluationID, tenantID, status string,
	recordedAt time.Time,
	snapshot map[string]any,
) {
	t.Helper()
	raw, err := json.Marshal(snapshot)
	if err != nil {
		t.Fatalf("折装快照：%v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO parcel_pricing.evaluation
			(evaluation_id, tenant_id, status, semantic_digest,
			 plan_content_digest, canonicalization, snapshot, recorded_at)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
		evaluationID, tenantID, status,
		"sha256:syn-semantic-"+evaluationID,
		"sha256:syn-plan-"+evaluationID,
		"c14n-v1",
		raw,
		recordedAt,
	); err != nil {
		t.Fatalf("插评价行 %s：%v", evaluationID, err)
	}
}

// Covers: 评价册照列转写——状态、双摘要与规范化版本照登透出，快照不透出；排序按
// 登记时间倒序稳定可重复；他租的评价不进本租户列表，空租户答空。
func TestEvaluationCatalogueTranscribesTheColumnFace(t *testing.T) {
	catalogue, pool := newEvaluationCatalogue(t)
	ctx := t.Context()
	tenant := evaluationValue(t, domain.NewTenantID, "tenant-a")

	base := time.Date(2026, 8, 1, 10, 0, 0, 0, time.UTC)
	insertEvaluationRow(t, pool, ctx, "SYN-EVAL-001", "tenant-a", "COMPLETED", base)
	insertEvaluationRow(t, pool, ctx, "SYN-EVAL-002", "tenant-a", "UNRATABLE", base.Add(time.Hour))
	insertEvaluationRow(t, pool, ctx, "SYN-EVAL-THEIRS", "tenant-b", "COMPLETED", base.Add(2*time.Hour))

	rows, err := rowsOf(catalogue.ListEvaluations(ctx, tenant, 10, firstPage(t, ports.EvaluationPages)))
	if err != nil {
		t.Fatalf("上列评价：%v", err)
	}
	if len(rows) != 2 {
		t.Fatalf("上列 %d 行，want 2（他租的评价不得进本租户列表）", len(rows))
	}
	// 登记时间倒序：后登的 UNRATABLE 在前。
	if rows[0].EvaluationID != "SYN-EVAL-002" || rows[1].EvaluationID != "SYN-EVAL-001" {
		t.Fatalf("排序变形：%q, %q", rows[0].EvaluationID, rows[1].EvaluationID)
	}

	completed := rows[1]
	if completed.Status != "COMPLETED" ||
		completed.SemanticDigest != "sha256:syn-semantic-SYN-EVAL-001" ||
		completed.PlanContentDigest != "sha256:syn-plan-SYN-EVAL-001" ||
		completed.Canonicalization != "c14n-v1" {
		t.Fatalf("检索列面变形：%+v", completed)
	}
	if !completed.RecordedAt.Equal(base) {
		t.Fatalf("登记时间变形：%v", completed.RecordedAt)
	}
	if unratable := rows[0]; unratable.Status != "UNRATABLE" {
		t.Fatalf("失败态没照登透出：%+v", unratable)
	}

	empty, err := rowsOf(catalogue.ListEvaluations(ctx, evaluationValue(t, domain.NewTenantID, "tenant-empty"), 10,
		firstPage(t, ports.EvaluationPages)))
	if err != nil {
		t.Fatalf("空租户上列：%v", err)
	}
	if len(empty) != 0 {
		t.Fatalf("空租户答了 %d 行，want 0", len(empty))
	}
}

// Covers: ADR-0077 Decision 五——limit 生效、非正拒，与主数据目录两口同判据。
func TestEvaluationCatalogueAppliesTheLimitAndRejectsNonPositive(t *testing.T) {
	catalogue, pool := newEvaluationCatalogue(t)
	ctx := t.Context()
	tenant := evaluationValue(t, domain.NewTenantID, "tenant-a")

	base := time.Date(2026, 8, 1, 10, 0, 0, 0, time.UTC)
	for i, id := range []string{"SYN-EVAL-A", "SYN-EVAL-B", "SYN-EVAL-C"} {
		insertEvaluationRow(t, pool, ctx, id, "tenant-a", "PENDING", base.Add(time.Duration(i)*time.Minute))
	}

	everything := firstPage(t, ports.EvaluationPages)
	rows, err := rowsOf(catalogue.ListEvaluations(ctx, tenant, 2, everything))
	if err != nil {
		t.Fatalf("带 limit 上列：%v", err)
	}
	if len(rows) != 2 {
		t.Fatalf("limit 2 交回 %d 行", len(rows))
	}

	if _, err := catalogue.ListEvaluations(ctx, tenant, 0, everything); err == nil {
		t.Fatal("评价册 limit 0 未被拒")
	}
	if _, err := catalogue.ListEvaluations(ctx, tenant, -1, everything); err == nil {
		t.Fatal("评价册 limit -1 未被拒")
	}
}

// Covers: 手里拿着包裹号或价卡编号就找得到评价，哪边的价可以筛；没算成的那一笔带着同一件、同一张价卡后来算成的头一份，算成了的不带；
// 对象与价卡由库从快照生成，写入方不必另写。
func TestEvaluationCatalogueFindsByParcelAndCard(t *testing.T) {
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	repository, err := adapter.NewEvaluations(db)
	if err != nil {
		t.Fatalf("构造评价仓储：%v", err)
	}
	catalogue, err := adapter.NewEvaluationCatalogue(db)
	if err != nil {
		t.Fatalf("构造评价册读面：%v", err)
	}
	saveEvaluations(t, repository, db.Transactor(),
		pendingSeriesEvaluation(t, "SYN-EVAL-1", "tenant-a"),
		evaluatedFixture(t, "SYN-EVAL-2", "tenant-a", "Z1"),
		evaluatedFixture(t, "SYN-EVAL-3", "tenant-a", "Z1"),
		evaluatedFixture(t, "SYN-EVAL-THEIRS", "tenant-b", "Z1"),
	)
	tenant := evaluationValue(t, domain.NewTenantID, "tenant-a")
	for query, want := range map[string]int{"q=package-1": 3, "q=PLAN-1": 3, "q=package-9": 0, "subject=package-1&subject=package-9": 3, "subject=package": 0, "direction=SELL": 3, "direction=BUY": 0, "open=true": 0, "open=false": 3} {
		values, err := url.ParseQuery(query)
		if err != nil {
			t.Fatal(err)
		}
		rows, err := rowsOf(catalogue.ListEvaluations(t.Context(), tenant, 10, pageQuery(t, ports.EvaluationPages, values)))
		if err != nil || len(rows) != want {
			t.Fatalf("%s 答 %d 行 %v，want %d", query, len(rows), err, want)
		}
		for _, row := range rows {
			if later := map[string]string{"SYN-EVAL-1": "SYN-EVAL-2"}[row.EvaluationID]; row.LaterCompletion != later {
				t.Fatalf("%s 的下文 = %q，want %q", row.EvaluationID, row.LaterCompletion, later)
			}
		}
	}
	// 晚于算成那一份的又一次没算成，没有下文，仍是没办完的。
	saveEvaluations(t, repository, db.Transactor(), pendingSeriesEvaluation(t, "SYN-EVAL-4", "tenant-a"))
	rows, err := rowsOf(catalogue.ListEvaluations(t.Context(), tenant, 10, pageQuery(t, ports.EvaluationPages, url.Values{"open": {"true"}})))
	if err != nil || len(rows) != 1 || rows[0].EvaluationID != "SYN-EVAL-4" {
		t.Fatalf("没办完的 = %v %v", rows, err)
	}
}

// Covers: 供应商的价，同一件货同一张价卡可以收两次（派送失败再派）：计价时间不同的是另一次收费，不算这一笔的下文；同一刻的重算才算，
// 复核时的回放不算。给客户的价换了时间重算仍是下文。
func TestLaterCompletionStaysWithTheSameCharge(t *testing.T) {
	catalogue, pool := newEvaluationCatalogue(t)
	base := time.Date(2026, 8, 1, 10, 0, 0, 0, time.UTC)
	const first, second = "2026-08-01T09:00:00Z", "2026-08-02T09:00:00Z"
	for i, row := range []struct{ id, status, subject, direction, at, replayOf string }{
		{"SYN-BUY-OPEN", "PENDING", "SYN-P1", "BUY", first, ""},
		{"SYN-BUY-NEXT", "COMPLETED", "SYN-P1", "BUY", second, ""},
		{"SYN-BUY-REPLAY", "COMPLETED", "SYN-P1", "BUY", first, "SYN-BUY-OPEN"},
		{"SYN-BUY-REDONE", "PENDING", "SYN-P2", "BUY", first, ""},
		{"SYN-BUY-DONE", "COMPLETED", "SYN-P2", "BUY", first, ""},
		{"SYN-SELL-OPEN", "PENDING", "SYN-P1", "SELL", first, ""},
		{"SYN-SELL-DONE", "COMPLETED", "SYN-P1", "SELL", second, ""},
	} {
		snapshot := map[string]any{
			"direction": row.direction, "planReference": map[string]any{"id": "SYN-PLAN", "version": "v1"},
			"input": map[string]any{"subject": map[string]any{"id": row.subject}, "businessAt": row.at},
		}
		if row.replayOf != "" {
			snapshot["replayOf"] = row.replayOf
		}
		insertEvaluationSnapshot(t, pool, t.Context(), row.id, "tenant-a", row.status, base.Add(time.Duration(i)*time.Minute), snapshot)
	}
	rows, err := rowsOf(catalogue.ListEvaluations(t.Context(), evaluationValue(t, domain.NewTenantID, "tenant-a"), 10, firstPage(t, ports.EvaluationPages)))
	if err != nil || len(rows) != 7 {
		t.Fatalf("上列 %d 行 %v", len(rows), err)
	}
	want := map[string]string{"SYN-BUY-REDONE": "SYN-BUY-DONE", "SYN-SELL-OPEN": "SYN-SELL-DONE"}
	for _, row := range rows {
		if row.LaterCompletion != want[row.EvaluationID] {
			t.Fatalf("%s 的下文 = %q，want %q", row.EvaluationID, row.LaterCompletion, want[row.EvaluationID])
		}
	}
}
