package postgres_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	bentoapp "go.idp.xyz/idp-bento-go/application"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	adapter "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// 本文件对真实 PostgreSQL 16 证「受理没有跑起来」：只列`已提交`、任务上没有等待态或只停在内部续办、版本任务建立得够久的委托；
// 重新受理请求按版本一行；派发拍子要的到期读，运营请求过的立即到期，其余要委托与处理尝试都静默满 quiet。

type stalledFixture struct {
	views      *adapter.ShipmentRequestViews
	repository *adapter.ShipmentRequests
	judgments  *adapter.AcceptanceJudgments
	reruns     *adapter.AcceptanceReruns
	transactor bentoapp.Transactor
	pool       *pgxpool.Pool
}

func newStalledFixture(t *testing.T) stalledFixture {
	t.Helper()
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	views, err := adapter.NewShipmentRequestViews(db)
	if err != nil {
		t.Fatalf("构造查阅读面：%v", err)
	}
	repository, err := adapter.NewShipmentRequests(db)
	if err != nil {
		t.Fatalf("构造委托仓储：%v", err)
	}
	judgments, err := adapter.NewAcceptanceJudgments(db)
	if err != nil {
		t.Fatalf("构造判断登记册：%v", err)
	}
	reruns, err := adapter.NewAcceptanceReruns(db)
	if err != nil {
		t.Fatalf("构造重新受理请求册：%v", err)
	}
	return stalledFixture{views: views, repository: repository, judgments: judgments, reruns: reruns, transactor: db.Transactor(), pool: pool}
}

func (fixture stalledFixture) requestRerun(t *testing.T, tenant, customer, key, by, reason string) {
	t.Helper()
	request, found, err := fixture.repository.FindBySourceIdentity(t.Context(), requestScopedIdentity(t, tenant, customer, key))
	if err != nil || !found {
		t.Fatalf("读回 %s：found=%v err=%v", key, found, err)
	}
	mustWithinTransaction(t, fixture.transactor, t.Context(), func(txCtx context.Context) error {
		return fixture.reruns.RequestAcceptanceRerun(txCtx, ports.AcceptanceRerunRequest{
			Tenant:            mustBuild(t, domain.NewTenantID, tenant),
			ShipmentRequestID: request.ShipmentRequestID(),
			SubmissionVersion: request.CurrentSubmissionVersion().VersionID(),
			RequestedBy:       by,
			Reason:            reason,
		})
	})
}

func (fixture stalledFixture) recordAttemptAt(t *testing.T, tenant, customer, key, continuation string, at time.Time) {
	t.Helper()
	attempt, err := domain.NewProcessingAttempt(domain.ProcessingAttemptSpec{
		Reason:       mustBuild(t, domain.NewProcessingAttemptReason, "REACHABILITY_DEPENDENCY_UNAVAILABLE"),
		ResumePath:   domain.ResumeByInternalRetry,
		Continuation: mustBuild(t, domain.NewOwnershipContinuationReference, continuation),
		AttemptedAt:  at,
	})
	if err != nil {
		t.Fatalf("处理尝试：%v", err)
	}
	recordAttemptOnCurrentVersion(t, fixture.repository, fixture.judgments, fixture.transactor,
		requestScopedIdentity(t, tenant, customer, key), attempt)
}

func (fixture stalledFixture) ageSavedAt(t *testing.T, key string) {
	t.Helper()
	if _, err := fixture.pool.Exec(t.Context(),
		`UPDATE parcel_shipment.shipment_request SET saved_at = now() - interval '1 hour' WHERE source_request_key = $1`, key); err != nil {
		t.Fatalf("把落库时刻推早：%v", err)
	}
}

func TestStalledAcceptancesListOnlySubmittedRequestsNobodyIsWaitingOn(t *testing.T) {
	fixture := newStalledFixture(t)
	seed := func(tenant, customer, key, requestID string, offset time.Duration, advance func(domain.ShipmentRequest) domain.ShipmentRequest) {
		seedAdvanced(t, fixture.repository, fixture.transactor, tenant, customer, key, requestID, submittedAtFixture.Add(offset), advance)
	}
	// 在列的两份：消费门回滚之后什么都没留下的，与只停在内部续办、记过一次处理的。
	seed("tenant-1", "customer-1", "stall-a", "REQ-STALL-A", 0, nil)
	seed("tenant-1", "customer-2", "stall-b", "REQ-STALL-B", time.Hour, func(request domain.ShipmentRequest) domain.ShipmentRequest {
		return awaitInternalRetry(t, request, "retry-b")
	})
	fixture.recordAttemptAt(t, "tenant-1", "customer-2", "stall-b", "CONT-B", submittedAtFixture.Add(90*time.Minute))
	// 复核已录完成、链却没有接着走的：起点是复核完成的时刻。
	seed("tenant-1", "customer-1", "stall-h", "REQ-STALL-H", 30*time.Minute, func(request domain.ShipmentRequest) domain.ShipmentRequest {
		reviewed, err := awaitReview(t, request, "review-h").CompleteManualReview(completedReview(t))
		if err != nil {
			t.Fatalf("录复核完成：%v", err)
		}
		return reviewed
	})
	// 反例：等人工复核还没复核的、已接受的、宽限之内的、他租户的、作用域外客户的。
	seed("tenant-1", "customer-1", "stall-c", "REQ-STALL-C", 0, func(request domain.ShipmentRequest) domain.ShipmentRequest {
		return awaitReview(t, request, "review-c")
	})
	seed("tenant-1", "customer-1", "stall-d", "REQ-STALL-D", 0, nil)
	markRequestState(t, fixture.pool, "stall-d", domain.ShipmentRequestAccepted)
	seed("tenant-1", "customer-1", "stall-e", "REQ-STALL-E", 5*time.Hour, nil)
	seed("tenant-2", "customer-1", "stall-f", "REQ-STALL-F", 0, nil)
	seed("tenant-1", "customer-3", "stall-g", "REQ-STALL-G", 0, nil)

	fixture.requestRerun(t, "tenant-1", "customer-1", "stall-a", "SYN-ISSUER/SYN-OPERATOR-01", "第一次")
	fixture.requestRerun(t, "tenant-1", "customer-1", "stall-a", "SYN-ISSUER/SYN-OPERATOR-02", "网络定义已补登")

	stalledBefore := submittedAtFixture.Add(4 * time.Hour)
	page, err := fixture.views.ListStalledAcceptances(t.Context(),
		viewScope(t, "tenant-1", "customer-1", "customer-2"), stalledBefore, 10, firstPage(t, ports.StalledAcceptanceQueuePages))
	if err != nil {
		t.Fatalf("列停住的委托：%v", err)
	}
	rows := page.Rows
	if len(rows) != 3 || rows[0].ShipmentRequestID.String() != "REQ-STALL-A" || rows[1].ShipmentRequestID.String() != "REQ-STALL-H" ||
		rows[2].ShipmentRequestID.String() != "REQ-STALL-B" {
		t.Fatalf("rows = %+v, want [REQ-STALL-A REQ-STALL-H REQ-STALL-B]", rows)
	}
	if total := page.Page(10).Total; total == nil || *total != 3 {
		t.Fatalf("总数 = %v, want 3", total)
	}
	if reviewed := rows[1]; !reviewed.WaitingSince.Equal(submittedAtFixture.Add(3 * time.Hour)) {
		t.Fatalf("复核已录完成的那份从复核完成那一刻起算：%+v", reviewed)
	}
	if early, err := fixture.views.ListStalledAcceptances(t.Context(), viewScope(t, "tenant-1", "customer-1", "customer-2"),
		submittedAtFixture.Add(2*time.Hour), 10, firstPage(t, ports.StalledAcceptanceQueuePages)); err != nil || len(early.Rows) != 2 {
		t.Fatalf("复核完成才一会儿的那份还不算停住：%+v / %v", early.Rows, err)
	}
	first, second := rows[0], rows[2]
	if first.HasAttempt || !first.WaitingSince.Equal(submittedAtFixture) {
		t.Fatalf("回滚之后什么都没留下的那份不该带处理记录，等待起点是版本任务建立的时刻：%+v", first)
	}
	if !first.RerunRequested || first.RerunRequestedBy != "SYN-ISSUER/SYN-OPERATOR-02" || first.RerunReason != "网络定义已补登" ||
		first.RerunRequestedAt.IsZero() {
		t.Fatalf("同一版再请求一次只刷新请求人与理由：%+v", first)
	}
	if !second.HasAttempt || second.LastAttemptReason != "REACHABILITY_DEPENDENCY_UNAVAILABLE" ||
		!second.LastAttemptedAt.Equal(submittedAtFixture.Add(90*time.Minute)) || second.RerunRequested {
		t.Fatalf("停在内部续办的那份要带最近一次处理：%+v", second)
	}

	if err := fixture.reruns.RequestAcceptanceRerun(t.Context(), ports.AcceptanceRerunRequest{
		Tenant:            mustBuild(t, domain.NewTenantID, "tenant-1"),
		ShipmentRequestID: mustBuild(t, domain.NewShipmentRequestID, "REQ-STALL-A"),
		SubmissionVersion: mustBuild(t, domain.NewSubmissionVersionID, "version-1"),
		RequestedBy:       "SYN-ISSUER/SYN-OPERATOR-01",
		Reason:            "无事务",
	}); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatalf("无事务写重新受理请求应答 ErrTransactionRequired，实得：%v", err)
	}
}

func TestDueStalledAcceptancesWaitForQuietOrARerunRequest(t *testing.T) {
	fixture := newStalledFixture(t)
	seedAdvanced(t, fixture.repository, fixture.transactor, "tenant-1", "customer-1", "due-a", "REQ-DUE-A", submittedAtFixture, nil)
	seedAdvanced(t, fixture.repository, fixture.transactor, "tenant-2", "customer-1", "due-b", "REQ-DUE-B", submittedAtFixture,
		func(request domain.ShipmentRequest) domain.ShipmentRequest {
			return awaitInternalRetry(t, request, "retry-due-b")
		})
	stalledBefore := submittedAtFixture.Add(time.Hour)
	quiet := 10 * time.Minute
	due := func() []ports.StalledAcceptanceDue {
		t.Helper()
		listed, err := fixture.reruns.DueStalledAcceptances(t.Context(), stalledBefore, quiet, 10)
		if err != nil {
			t.Fatalf("取到期：%v", err)
		}
		return listed
	}
	ids := func(listed []ports.StalledAcceptanceDue) []string {
		out := make([]string, len(listed))
		for index, item := range listed {
			out[index] = item.ShipmentRequestID.String()
		}
		return out
	}

	if listed := due(); len(listed) != 0 {
		t.Fatalf("刚落库的委托不该到期（消费门可能还在重投）：%v", ids(listed))
	}
	fixture.ageSavedAt(t, "due-a")
	fixture.ageSavedAt(t, "due-b")
	listed := due()
	if len(listed) != 2 {
		t.Fatalf("静默满 quiet 的两份跨租户都到期：%v", ids(listed))
	}
	var first ports.StalledAcceptanceDue
	for _, item := range listed {
		if item.ShipmentRequestID.String() == "REQ-DUE-A" {
			first = item
		}
	}
	if first.Identity.TenantID().String() != "tenant-1" || first.Identity.RequestKey().String() != "due-a" ||
		first.SubmissionVersion.String() != "version-1" || len(first.DeclaredParcelIDs) != 2 || first.RerunRequested {
		t.Fatalf("到期项要带齐链的命令：%+v", first)
	}

	// 再驱过一次、留下一条处理尝试的那份，要再静默满 quiet 才再到期。
	fixture.recordAttemptAt(t, "tenant-2", "customer-1", "due-b", "CONT-DUE-B-1", submittedAtFixture.Add(2*time.Hour))
	if listed := due(); len(listed) != 1 || listed[0].ShipmentRequestID.String() != "REQ-DUE-A" {
		t.Fatalf("刚处理过的不该到期：%v", ids(listed))
	}
	// 运营请求重新受理：请求之后还没处理过，立即到期并排在前面。
	fixture.requestRerun(t, "tenant-2", "customer-1", "due-b", "SYN-ISSUER/SYN-OPERATOR-01", "结算账户已登记")
	listed = due()
	if len(listed) != 2 || listed[0].ShipmentRequestID.String() != "REQ-DUE-B" || !listed[0].RerunRequested ||
		listed[0].RerunRequestedAt.IsZero() || listed[1].RerunRequested || !listed[1].RerunRequestedAt.IsZero() {
		t.Fatalf("运营请求过的要立即到期且排在前面：%+v", listed)
	}
	// 请求之后处理过一次：请求已办，回到按 quiet 到期。
	fixture.recordAttemptAt(t, "tenant-2", "customer-1", "due-b", "CONT-DUE-B-2", submittedAtFixture.Add(3*time.Hour))
	if listed := due(); len(listed) != 1 || listed[0].ShipmentRequestID.String() != "REQ-DUE-A" {
		t.Fatalf("请求之后处理过就不再立即到期：%v", ids(listed))
	}
	// 离开停住的状态（已接受）即不再到期，无论有没有请求。
	markRequestState(t, fixture.pool, "due-a", domain.ShipmentRequestAccepted)
	if listed := due(); len(listed) != 0 {
		t.Fatalf("已接受的不该到期：%v", ids(listed))
	}
	if _, err := fixture.reruns.DueStalledAcceptances(t.Context(), stalledBefore, 0, 10); err == nil {
		t.Fatal("quiet 非正是编程错误")
	}
}
