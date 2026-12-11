package dispatch_test

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"go.idp.xyz/idp-bento-go/eventing"
	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	"go.idp.xyz/idp-parcel/internal/platform/dispatch"
	"go.idp.xyz/idp-parcel/internal/platform/dispatch/dispatchpg"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// 本文件对真实 PostgreSQL 证停放：派发预算耗尽的信封在落 ABANDONED 的同一笔里停放；未决的按退避自动重投，旧预算早就
// 烧完之后依赖到位照样送到；硬失败照旧在 MaxAttempts 落下、等人请求重新投递；未决到期限改等人；认领次数到顶的停放等人。

const (
	parkMaxAttempts = 3
	parkRetryAfter  = 10 * time.Second
)

type parkFixture struct {
	dispatcher *dispatch.Dispatcher
	redriver   *dispatch.Redriver
	store      *outbox.Store
	parked     *dispatchpg.ParkedDeliveries
	book       dispatch.ParkedDeliveryBook
	publisher  *publisherDouble
	clock      *movableClock
	db         *bentopg.DB
}

func newParkFixture(t *testing.T, horizon time.Duration) parkFixture {
	t.Helper()
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	store, err := outbox.NewStore(db)
	if err != nil {
		t.Fatalf("构造 Outbox Store：%v", err)
	}
	parked, err := dispatchpg.NewParkedDeliveries(db)
	if err != nil {
		t.Fatalf("构造停放表：%v", err)
	}
	policy := dispatch.RedrivePolicy{RetryAfter: parkRetryAfter, BackoffCeiling: time.Minute, Horizon: horizon, MaxHardFailures: parkMaxAttempts}
	publisher := &publisherDouble{}
	clock := &movableClock{at: time.Date(2026, 8, 14, 15, 0, 0, 0, time.UTC)}
	dispatcher, err := dispatch.NewDispatcher(store, store, publisher, clock, dispatch.Config{
		Limit: 10, LeaseFor: time.Minute, MaxAttempts: parkMaxAttempts, RetryAfter: parkRetryAfter,
	}, dispatch.WithAbandonmentLedger(parked, db.Transactor(), policy))
	if err != nil {
		t.Fatalf("构造派发器：%v", err)
	}
	redriver, err := dispatch.NewRedriver(parked, db.Transactor(), publisher, clock, policy, 10, time.Minute)
	if err != nil {
		t.Fatalf("构造重投一拍：%v", err)
	}
	book, err := dispatch.TransactionalBook(parked, db.Transactor())
	if err != nil {
		t.Fatalf("构造运维那一半：%v", err)
	}
	return parkFixture{dispatcher: dispatcher, redriver: redriver, store: store, parked: parked, book: book, publisher: publisher, clock: clock, db: db}
}

var errWaitingOnPolicy = fmt.Errorf("%w: %w", dispatch.ErrConsumerUndecided, errors.New("SYN 结算政策还没采用"))

func (fixture parkFixture) dispatchAt(t *testing.T, offset time.Duration, start time.Time) {
	t.Helper()
	fixture.clock.at = start.Add(offset)
	if _, err := fixture.dispatcher.DispatchOnce(t.Context()); err != nil {
		t.Fatalf("派发一拍 @%s：%v", offset, err)
	}
}

func (fixture parkFixture) redriveAt(t *testing.T, offset time.Duration, start time.Time) int {
	t.Helper()
	fixture.clock.at = start.Add(offset)
	delivered, err := fixture.redriver.RedriveOnce(t.Context())
	if err != nil {
		t.Fatalf("重投一拍 @%s：%v", offset, err)
	}
	return delivered
}

type outboxRow struct {
	status   string
	failures int64
	code     string
}

func (fixture parkFixture) outboxRow(t *testing.T, id string) outboxRow {
	t.Helper()
	var row outboxRow
	var code *string
	if err := fixture.db.Transactor().WithinTransaction(t.Context(), func(txCtx context.Context) error {
		executor, err := fixture.db.RequireExecutor(txCtx)
		if err != nil {
			return err
		}
		return executor.QueryRow(txCtx, `SELECT status, failures, failure_code FROM bento.outbox WHERE event_id = $1`, id).
			Scan(&row.status, &row.failures, &code)
	}); err != nil {
		t.Fatalf("读 outbox 行 %s：%v", id, err)
	}
	if code != nil {
		row.code = *code
	}
	return row
}

func (fixture parkFixture) parkedEntry(t *testing.T, id string, statuses ...dispatch.ParkedStatus) (dispatch.ParkedEntry, bool) {
	t.Helper()
	if len(statuses) == 0 {
		statuses = []dispatch.ParkedStatus{dispatch.ParkedWaiting, dispatch.ParkedAbandoned, dispatch.ParkedDelivered}
	}
	page, err := fixture.parked.ListParked(t.Context(), dispatch.ParkedQuery{Scope: "tenant-a", Statuses: statuses, Limit: 50})
	if err != nil {
		t.Fatalf("查停放：%v", err)
	}
	for _, entry := range page.Entries {
		if entry.EventID == id {
			return entry, true
		}
	}
	return dispatch.ParkedEntry{}, false
}

// TestAnUndecidedDeliveryIsDeliveredAfterTheOldBudgetRanOut 证这次要修的那件事：消费方未决的信封，在旧预算
// （MaxAttempts × RetryAfter）早已烧完、outbox 已落 ABANDONED 之后，依赖到位时照样送到。
func TestAnUndecidedDeliveryIsDeliveredAfterTheOldBudgetRanOut(t *testing.T) {
	fixture := newParkFixture(t, time.Hour)
	start := fixture.clock.at
	enqueueEnvelope(t, fixture.db, fixture.store, "event-undecided", start)

	fixture.publisher.err = errWaitingOnPolicy
	fixture.dispatchAt(t, 0, start)
	fixture.dispatchAt(t, 11*time.Second, start)
	if row := fixture.outboxRow(t, "event-undecided"); row.status != "PENDING" || row.failures != 2 {
		t.Fatalf("预算没耗尽之前就停放了：%+v", row)
	}
	if _, found := fixture.parkedEntry(t, "event-undecided"); found {
		t.Fatal("预算没耗尽之前就停放了")
	}
	fixture.dispatchAt(t, 22*time.Second, start)

	row := fixture.outboxRow(t, "event-undecided")
	if row.status != "ABANDONED" || row.failures != parkMaxAttempts || row.code != "dispatch.consumer_undecided" {
		t.Fatalf("预算耗尽后 outbox 行 = %+v，want ABANDONED / %d / dispatch.consumer_undecided", row, parkMaxAttempts)
	}
	entry, found := fixture.parkedEntry(t, "event-undecided")
	if !found || entry.Status != dispatch.ParkedWaiting || entry.LastCode != "dispatch.consumer_undecided" {
		t.Fatalf("停放行 = %+v (found %v)，want WAITING / dispatch.consumer_undecided", entry, found)
	}
	if entry.LastError == "" || entry.EventType != "dispatch.test.event" || entry.Subject != "subject-1" {
		t.Fatalf("停放行没带上原因、事件类型或主体：%+v", entry)
	}
	if want := start.Add(22*time.Second + 2*parkRetryAfter); !entry.NextAttemptAt.Equal(want) {
		t.Fatalf("第一次自动重投在 %s，want %s（起步间隔的两倍）", entry.NextAttemptAt, want)
	}

	// 旧预算早已烧完：outbox 不再认领它。
	fixture.publisher.err = nil
	fixture.dispatchAt(t, time.Minute, start)
	if len(fixture.publisher.published) != 0 {
		t.Fatalf("已落 ABANDONED 的信封又被 outbox 派了：%d", len(fixture.publisher.published))
	}

	// 还没到点不重投；到点仍未决就按退避往后排。
	fixture.publisher.err = errWaitingOnPolicy
	if delivered := fixture.redriveAt(t, 40*time.Second, start); delivered != 0 {
		t.Fatalf("没到点就重投送到了：%d", delivered)
	}
	if delivered := fixture.redriveAt(t, 43*time.Second, start); delivered != 0 {
		t.Fatalf("仍未决却答送到：%d", delivered)
	}
	entry, _ = fixture.parkedEntry(t, "event-undecided")
	if entry.Status != dispatch.ParkedWaiting || entry.RedriveAttempts != 1 || !entry.NextAttemptAt.Equal(start.Add(43*time.Second+4*parkRetryAfter)) {
		t.Fatalf("仍未决之后 = %+v，want WAITING、重投 1 次、按 4 倍间隔往后排", entry)
	}

	// 依赖到位：下一次重投送到同一份信封。
	fixture.publisher.err = nil
	if delivered := fixture.redriveAt(t, 84*time.Second, start); delivered != 1 {
		t.Fatalf("依赖到位后重投 = %d，want 1", delivered)
	}
	if len(fixture.publisher.published) != 1 || fixture.publisher.published[0].ID != "event-undecided" {
		t.Fatalf("送到的不是那一份信封：%+v", fixture.publisher.published)
	}
	entry, _ = fixture.parkedEntry(t, "event-undecided")
	if entry.Status != dispatch.ParkedDelivered || entry.DeliveredAt.IsZero() {
		t.Fatalf("送到之后 = %+v，want DELIVERED", entry)
	}
	if delivered := fixture.redriveAt(t, time.Hour, start); delivered != 0 || len(fixture.publisher.published) != 1 {
		t.Fatal("送到之后又重投了一次")
	}
}

// TestAHardFailureIsStillAbandonedAtMaxAttemptsAndWaitsForAnOperator 证硬失败的预算不变：第 MaxAttempts 次落
// ABANDONED，停放后不自动重投；人请求重新投递才再送，送到之后再请求答已送到，别的租户请求答查无此投递。
func TestAHardFailureIsStillAbandonedAtMaxAttemptsAndWaitsForAnOperator(t *testing.T) {
	fixture := newParkFixture(t, time.Hour)
	start := fixture.clock.at
	enqueueEnvelope(t, fixture.db, fixture.store, "event-hard", start)

	fixture.publisher.err = errors.New("SYN 下游写库失败")
	fixture.dispatchAt(t, 0, start)
	fixture.dispatchAt(t, 11*time.Second, start)
	if row := fixture.outboxRow(t, "event-hard"); row.status != "PENDING" {
		t.Fatalf("硬失败第二次就落下了：%+v", row)
	}
	fixture.dispatchAt(t, 22*time.Second, start)
	row := fixture.outboxRow(t, "event-hard")
	if row.status != "ABANDONED" || row.failures != parkMaxAttempts || row.code != "dispatch.publish_failed" {
		t.Fatalf("硬失败到 MaxAttempts 后 = %+v，want ABANDONED / %d / dispatch.publish_failed", row, parkMaxAttempts)
	}
	entry, found := fixture.parkedEntry(t, "event-hard")
	if !found || entry.Status != dispatch.ParkedAbandoned || !entry.NextAttemptAt.IsZero() {
		t.Fatalf("硬失败停放行 = %+v (found %v)，want ABANDONED、不排下一次", entry, found)
	}

	fixture.publisher.err = nil
	if delivered := fixture.redriveAt(t, 24*time.Hour, start); delivered != 0 || len(fixture.publisher.published) != 0 {
		t.Fatal("硬失败的停放被自动重投了")
	}

	request := dispatch.RedeliveryRequest{
		Scope: "tenant-a", Source: "idp-parcel/dispatch-test", EventID: "event-hard",
		RequestedBy: "OPERATOR/SYN-ISSUER#syn-ops-1", Reason: "SYN 下游已修好", At: start.Add(25 * time.Hour),
	}
	if _, err := fixture.book.RequestRedelivery(t.Context(), dispatch.RedeliveryRequest{
		Scope: request.Scope, Source: request.Source, EventID: request.EventID, RequestedBy: request.RequestedBy, Reason: "  ", At: request.At,
	}); !errors.Is(err, dispatch.ErrRedeliveryReasonRequired) {
		t.Fatalf("没写原因 err = %v，want ErrRedeliveryReasonRequired", err)
	}
	other := request
	other.Scope = "tenant-b"
	if outcome, err := fixture.book.RequestRedelivery(t.Context(), other); err != nil || outcome != dispatch.RedeliveryNotFound {
		t.Fatalf("别的租户请求 = %s / %v，want DELIVERY_NOT_FOUND", outcome, err)
	}
	if outcome, err := fixture.book.RequestRedelivery(t.Context(), request); err != nil || outcome != dispatch.RedeliveryScheduled {
		t.Fatalf("请求重新投递 = %s / %v，want REDELIVERY_SCHEDULED", outcome, err)
	}
	entry, _ = fixture.parkedEntry(t, "event-hard")
	if entry.Status != dispatch.ParkedWaiting || entry.RedeliveryReason != "SYN 下游已修好" || entry.RedeliveryRequestedBy != request.RequestedBy {
		t.Fatalf("请求之后 = %+v，want WAITING 并留下请求人与原因", entry)
	}
	if delivered := fixture.redriveAt(t, 25*time.Hour, start); delivered != 1 {
		t.Fatalf("请求重新投递后重投 = %d，want 1", delivered)
	}
	if outcome, err := fixture.book.RequestRedelivery(t.Context(), request); err != nil || outcome != dispatch.RedeliveryAlreadyDelivered {
		t.Fatalf("送到之后再请求 = %s / %v，want ALREADY_DELIVERED", outcome, err)
	}
}

// TestAnUndecidedRedriveStopsAtItsHorizon 证未决不会无人看见地永远转：过了期限改记 ABANDONED 等人，码仍是未决。
func TestAnUndecidedRedriveStopsAtItsHorizon(t *testing.T) {
	fixture := newParkFixture(t, 90*time.Second)
	start := fixture.clock.at
	enqueueEnvelope(t, fixture.db, fixture.store, "event-horizon", start)
	fixture.publisher.err = errWaitingOnPolicy
	for _, offset := range []time.Duration{0, 11 * time.Second, 22 * time.Second} {
		fixture.dispatchAt(t, offset, start)
	}
	// 停放在 22s，期限 90s：42s、82s 两次仍未决照旧排下一次（82s 那次的退避已到 1 分钟封顶，排到 142s），142s 那一次已过期限。
	for _, offset := range []time.Duration{42 * time.Second, 82 * time.Second} {
		fixture.redriveAt(t, offset, start)
		if entry, _ := fixture.parkedEntry(t, "event-horizon"); entry.Status != dispatch.ParkedWaiting {
			t.Fatalf("期限内 @%s 就不排了：%+v", offset, entry)
		}
	}
	fixture.redriveAt(t, 2*time.Minute+22*time.Second, start)
	entry, _ := fixture.parkedEntry(t, "event-horizon")
	if entry.Status != dispatch.ParkedAbandoned || entry.LastCode != "dispatch.consumer_undecided" || !entry.NextAttemptAt.IsZero() {
		t.Fatalf("过了期限 = %+v，want ABANDONED / dispatch.consumer_undecided、不排下一次", entry)
	}
}

// TestALeaseThatNeverFinalizesIsParkedAtTheClaimLimit 证认领次数到顶、从没记上失败的那种信封：最后一次认领不发布，
// 由派发器弃单并停放等人——框架自己在认领处弃掉时，这一份不会出现在任何人看得见的地方。
func TestALeaseThatNeverFinalizesIsParkedAtTheClaimLimit(t *testing.T) {
	fixture := newParkFixture(t, time.Hour)
	start := fixture.clock.at
	enqueueEnvelope(t, fixture.db, fixture.store, "event-crash", start)
	at := start
	for range parkMaxAttempts {
		claimed, err := fixture.store.Claim(t.Context(), eventing.OutboxClaim{Now: at, Limit: 10, LeaseFor: time.Minute, MaxAttempts: 10})
		if err != nil || len(claimed) != 1 {
			t.Fatalf("模拟一次没定稿的认领：%d / %v", len(claimed), err)
		}
		at = at.Add(2 * time.Minute)
	}
	fixture.dispatchAt(t, at.Sub(start), start)
	if len(fixture.publisher.published) != 0 {
		t.Fatal("认领次数到顶的那一次还是发布了")
	}
	if row := fixture.outboxRow(t, "event-crash"); row.status != "ABANDONED" || row.code != "outbox.claim_limit_exceeded" {
		t.Fatalf("outbox 行 = %+v，want ABANDONED / outbox.claim_limit_exceeded", row)
	}
	entry, found := fixture.parkedEntry(t, "event-crash")
	if !found || entry.Status != dispatch.ParkedAbandoned || entry.ParkedCode != "outbox.claim_limit_exceeded" {
		t.Fatalf("停放行 = %+v (found %v)，want ABANDONED / outbox.claim_limit_exceeded", entry, found)
	}
}
