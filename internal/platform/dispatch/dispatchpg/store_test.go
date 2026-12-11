package dispatchpg_test

import (
	"context"
	"encoding/json"
	"errors"
	"reflect"
	"strings"
	"testing"
	"time"

	"go.idp.xyz/idp-bento-go/eventing"
	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	"go.idp.xyz/idp-parcel/internal/platform/dispatch"
	"go.idp.xyz/idp-parcel/internal/platform/dispatch/dispatchpg"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
	"go.idp.xyz/idp-parcel/migrations"
)

func newStore(t *testing.T) (*dispatchpg.ParkedDeliveries, *bentopg.DB) {
	t.Helper()
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	store, err := dispatchpg.NewParkedDeliveries(db)
	if err != nil {
		t.Fatalf("构造停放表：%v", err)
	}
	return store, db
}

func abandonment(id string, at, redriveAt time.Time) dispatch.Abandonment {
	return dispatch.Abandonment{
		Delivery: eventing.Delivery{Envelope: eventing.Envelope{
			SpecVersion: eventing.SpecVersion, ID: eventing.EventID(id), Source: "idp-parcel/dispatch-test",
			Type: "dispatch.test.event", Version: 1, Scope: "SYN-TENANT-01", Subject: "SYN-SUBJECT-1",
			PartitionKey: "SYN-TENANT-01/" + id, OccurredAt: at, RecordedAt: at,
			ContentType: eventing.JSONContentType, Payload: []byte(`{"ok":true}`),
		}},
		Code: "dispatch.consumer_undecided", Cause: errors.New("SYN 等结算政策"), At: at, RedriveAt: redriveAt,
	}
}

// claimDue 与 recordRedrive 照重投一拍的样子各开一笔事务：停放表的写口只在调用方的事务里写。
func claimDue(t *testing.T, db *bentopg.DB, store *dispatchpg.ParkedDeliveries, now, leaseUntil time.Time) ([]dispatch.ParkedDelivery, error) {
	t.Helper()
	var claimed []dispatch.ParkedDelivery
	err := db.Transactor().WithinTransaction(t.Context(), func(txCtx context.Context) error {
		var claimErr error
		claimed, claimErr = store.ClaimDue(txCtx, now, leaseUntil, 10)
		return claimErr
	})
	return claimed, err
}

func recordRedrive(t *testing.T, db *bentopg.DB, store *dispatchpg.ParkedDeliveries, outcome dispatch.RedriveOutcome) error {
	t.Helper()
	return db.Transactor().WithinTransaction(t.Context(), func(txCtx context.Context) error {
		return store.RecordRedrive(txCtx, outcome)
	})
}

func transactionalBook(t *testing.T, db *bentopg.DB, store *dispatchpg.ParkedDeliveries) dispatch.ParkedDeliveryBook {
	t.Helper()
	book, err := dispatch.TransactionalBook(store, db.Transactor())
	if err != nil {
		t.Fatal(err)
	}
	return book
}

// 各写口都只在调用方的事务里写，没有事务即拒：停放不留下一行与 outbox 对不上的记录，认领、写回与重新投递各由开事务的
// 那一层（重投一拍、运维那一半）定一笔的边界。
func TestEveryParkedDeliveryWriteRefusesToRunOutsideATransaction(t *testing.T) {
	store, _ := newStore(t)
	at := time.Date(2026, 8, 14, 15, 0, 0, 0, time.UTC)
	if err := store.Park(t.Context(), abandonment("SYN-EVENT-1", at, at.Add(time.Minute))); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatalf("事务外停放 err = %v，want ErrTransactionRequired", err)
	}
	if _, err := store.ClaimDue(t.Context(), at, at.Add(time.Minute), 10); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatalf("事务外认领 err = %v，want ErrTransactionRequired", err)
	}
	if err := store.RecordRedrive(t.Context(), dispatch.RedriveOutcome{
		Source: "idp-parcel/dispatch-test", EventID: "SYN-EVENT-1", LeaseUntil: at.Add(time.Minute), At: at, Delivered: true,
	}); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatalf("事务外写回 err = %v，want ErrTransactionRequired", err)
	}
	if _, err := store.RequestRedelivery(t.Context(), dispatch.RedeliveryRequest{
		Scope: "SYN-TENANT-01", Source: "idp-parcel/dispatch-test", EventID: "SYN-EVENT-1",
		RequestedBy: "OPERATOR/SYN-ISSUER#syn-ops-1", Reason: "SYN", At: at,
	}); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatalf("事务外请求重新投递 err = %v，want ErrTransactionRequired", err)
	}
}

// 认领之后有人请求了重新投递：这一次的结果不覆盖人的请求，下一次照人的时刻排。
func TestARedriveOutcomeDoesNotOverwriteARedeliveryRequestMadeDuringItsLease(t *testing.T) {
	store, db := newStore(t)
	at := time.Date(2026, 8, 14, 15, 0, 0, 0, time.UTC)
	if err := db.Transactor().WithinTransaction(t.Context(), func(txCtx context.Context) error {
		return store.Park(txCtx, abandonment("SYN-EVENT-2", at, at.Add(time.Second)))
	}); err != nil {
		t.Fatalf("停放：%v", err)
	}
	claimed, err := claimDue(t, db, store, at.Add(time.Second), at.Add(time.Minute))
	if err != nil || len(claimed) != 1 || claimed[0].Envelope.ID != "SYN-EVENT-2" {
		t.Fatalf("认领 = %+v / %v", claimed, err)
	}
	if again, err := claimDue(t, db, store, at.Add(2*time.Second), at.Add(time.Minute)); err != nil || len(again) != 0 {
		t.Fatalf("租约内又被认领：%d / %v", len(again), err)
	}
	requestedAt := at.Add(5 * time.Second)
	outcome, err := transactionalBook(t, db, store).RequestRedelivery(t.Context(), dispatch.RedeliveryRequest{
		Scope: "SYN-TENANT-01", Source: "idp-parcel/dispatch-test", EventID: "SYN-EVENT-2",
		RequestedBy: "OPERATOR/SYN-ISSUER#syn-ops-1", Reason: "SYN 依赖已登", At: requestedAt,
	})
	if err != nil || outcome != dispatch.RedeliveryScheduled {
		t.Fatalf("请求 = %s / %v", outcome, err)
	}
	if err := recordRedrive(t, db, store, dispatch.RedriveOutcome{
		Source: "idp-parcel/dispatch-test", EventID: "SYN-EVENT-2", LeaseUntil: claimed[0].LeaseUntil, At: at.Add(6 * time.Second),
		Code: "dispatch.publish_failed", Cause: "SYN 旧的那一次", HardFailures: 3,
	}); err != nil {
		t.Fatalf("写回：%v", err)
	}
	page, err := store.ListParked(t.Context(), dispatch.ParkedQuery{Scope: "SYN-TENANT-01", Limit: 10})
	if err != nil || page.Total != 1 || len(page.Entries) != 1 {
		t.Fatalf("查阅 = %+v / %v", page, err)
	}
	entry := page.Entries[0]
	if entry.Status != dispatch.ParkedWaiting || !entry.NextAttemptAt.Equal(requestedAt) || entry.HardFailures != 0 || entry.LastCode != "dispatch.consumer_undecided" {
		t.Fatalf("旧租约的结果覆盖了人的请求：%+v", entry)
	}
	if other, err := store.ListParked(t.Context(), dispatch.ParkedQuery{Scope: "SYN-TENANT-02", Limit: 10}); err != nil || other.Total != 0 {
		t.Fatalf("别的租户看见了这一份：%+v / %v", other, err)
	}
}

// 迁移里的回填把建表之前就落了 ABANDONED 的信封抄进来。它在干净库上施加时一行也抄不到，所以这里另造一份已弃的信封、把
// 迁移里那一句原样再跑一遍：抄进来的记 ABANDONED 等人，请求重新投递后认领出来的是框架解码得回、与原件一致的那份信封。
func TestTheBackfillCopiesAnAlreadyAbandonedEnvelopeThatDecodesBack(t *testing.T) {
	store, db := newStore(t)
	box, err := outbox.NewStore(db)
	if err != nil {
		t.Fatalf("构造 Outbox Store：%v", err)
	}
	at := time.Date(2026, 8, 14, 15, 0, 0, 123456000, time.UTC)
	original := abandonment("SYN-EVENT-OLD", at, time.Time{}).Delivery.Envelope
	original.CorrelationID = "SYN-CORRELATION-1"
	if err := db.Transactor().WithinTransaction(t.Context(), func(txCtx context.Context) error {
		return box.Enqueue(txCtx, original)
	}); err != nil {
		t.Fatalf("入队：%v", err)
	}
	claimed, err := box.Claim(t.Context(), eventing.OutboxClaim{Now: at, Limit: 1, LeaseFor: time.Minute, MaxAttempts: 3})
	if err != nil || len(claimed) != 1 {
		t.Fatalf("认领：%d / %v", len(claimed), err)
	}
	if err := box.Abandon(t.Context(), claimed[0].Ref, at.Add(time.Second), "dispatch.consumer_undecided"); err != nil {
		t.Fatalf("弃单：%v", err)
	}

	assets, err := migrations.EventDispatch()
	if err != nil || len(assets) == 0 {
		t.Fatalf("取停放表迁移：%v", err)
	}
	backfill := assets[0].SQL[strings.Index(assets[0].SQL, "INSERT INTO event_dispatch.parked_delivery"):]
	if err := db.Transactor().WithinTransaction(t.Context(), func(txCtx context.Context) error {
		executor, err := db.RequireExecutor(txCtx)
		if err != nil {
			return err
		}
		_, err = executor.Exec(txCtx, backfill)
		return err
	}); err != nil {
		t.Fatalf("回填：%v", err)
	}

	page, err := store.ListParked(t.Context(), dispatch.ParkedQuery{Scope: "SYN-TENANT-01", Limit: 10})
	if err != nil || len(page.Entries) != 1 || page.Entries[0].Status != dispatch.ParkedAbandoned || page.Entries[0].ParkedCode != "dispatch.consumer_undecided" {
		t.Fatalf("回填之后 = %+v / %v，want 一行 ABANDONED / dispatch.consumer_undecided", page, err)
	}
	if outcome, err := transactionalBook(t, db, store).RequestRedelivery(t.Context(), dispatch.RedeliveryRequest{
		Scope: "SYN-TENANT-01", Source: original.Source, EventID: string(original.ID),
		RequestedBy: "OPERATOR/SYN-ISSUER#syn-ops-1", Reason: "SYN 历史放弃的这一份要补送", At: at.Add(time.Hour),
	}); err != nil || outcome != dispatch.RedeliveryScheduled {
		t.Fatalf("请求重新投递 = %s / %v", outcome, err)
	}
	due, err := claimDue(t, db, store, at.Add(time.Hour), at.Add(time.Hour+time.Minute))
	if err != nil || len(due) != 1 {
		t.Fatalf("认领回填的那一份：%d / %v", len(due), err)
	}
	got := due[0].Envelope
	// 载荷按 JSON 语义比：outbox 的 payload 列本就是 jsonb，从框架认领出来的载荷同样是规范化过的那一形。
	var gotPayload, wantPayload any
	if err := json.Unmarshal(got.Payload, &gotPayload); err != nil {
		t.Fatalf("解回填载荷：%v", err)
	}
	_ = json.Unmarshal(original.Payload, &wantPayload)
	if got.ID != original.ID || got.Type != original.Type || got.PartitionKey != original.PartitionKey ||
		got.CorrelationID != original.CorrelationID || !got.OccurredAt.Equal(original.OccurredAt) || !reflect.DeepEqual(gotPayload, wantPayload) {
		t.Fatalf("回填抄出的信封与原件不一致：got %+v, want %+v", got, original)
	}
}

// 委托一类事件的信封作用域是「租户/客户账户」：这样的停放行归这一户，持查阅授予且数据可见范围里有那个客户账户的看得见、请求
// 得了重投；可见范围里没有它的列不出，请求重投答找不到，总数也不算它。租户作用域的行不看客户可见范围。别的租户、标识只是
// 前缀相同的租户都碰不到。
func TestACustomerScopedParkedDeliveryIsListedAndRedeliverableOnlyForPresentersWhoSeeThatCustomer(t *testing.T) {
	store, db := newStore(t)
	at := time.Date(2026, 12, 10, 9, 0, 0, 0, time.UTC)
	tenantScoped := abandonment("SYN-EVENT-TENANT", at, at.Add(time.Hour))
	customerScoped := abandonment("SYN-EVENT-CUSTOMER", at.Add(time.Second), at.Add(time.Hour))
	customerScoped.Delivery.Envelope.Scope = "SYN-TENANT-01/SYN-ACCOUNT-01"
	lookalike := abandonment("SYN-EVENT-LOOKALIKE", at.Add(2*time.Second), at.Add(time.Hour))
	lookalike.Delivery.Envelope.Scope = "SYN-TENANT-010/SYN-ACCOUNT-01"
	if err := db.Transactor().WithinTransaction(t.Context(), func(txCtx context.Context) error {
		for _, parked := range []dispatch.Abandonment{tenantScoped, customerScoped, lookalike} {
			if err := store.Park(txCtx, parked); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		t.Fatalf("停放：%v", err)
	}

	listed := func(visibility dispatch.CustomerVisibility) []string {
		t.Helper()
		page, err := store.ListParked(t.Context(), dispatch.ParkedQuery{Scope: "SYN-TENANT-01", Customers: visibility, Limit: 10})
		if err != nil {
			t.Fatalf("查阅：%v", err)
		}
		ids := make([]string, 0, len(page.Entries))
		for _, entry := range page.Entries {
			ids = append(ids, entry.EventID)
		}
		if page.Total != len(ids) {
			t.Fatalf("总数 %d 与列出的 %v 对不上", page.Total, ids)
		}
		return ids
	}
	if got := listed(dispatch.CustomerVisibility{Accounts: []string{"SYN-ACCOUNT-01"}}); !reflect.DeepEqual(got, []string{"SYN-EVENT-CUSTOMER", "SYN-EVENT-TENANT"}) {
		t.Fatalf("看得见这个客户的出示者列出 %v", got)
	}
	if got := listed(dispatch.CustomerVisibility{All: true}); !reflect.DeepEqual(got, []string{"SYN-EVENT-CUSTOMER", "SYN-EVENT-TENANT"}) {
		t.Fatalf("看得见全部客户的出示者列出 %v", got)
	}
	if got := listed(dispatch.CustomerVisibility{Accounts: []string{"SYN-ACCOUNT-02"}}); !reflect.DeepEqual(got, []string{"SYN-EVENT-TENANT"}) {
		t.Fatalf("看不见这个客户的出示者列出 %v", got)
	}
	if got := listed(dispatch.CustomerVisibility{}); !reflect.DeepEqual(got, []string{"SYN-EVENT-TENANT"}) {
		t.Fatalf("一个客户都看不见的出示者列出 %v", got)
	}

	book := transactionalBook(t, db, store)
	request := func(visibility dispatch.CustomerVisibility) dispatch.RedeliveryOutcome {
		t.Helper()
		outcome, err := book.RequestRedelivery(t.Context(), dispatch.RedeliveryRequest{
			Scope: "SYN-TENANT-01", Customers: visibility, Source: "idp-parcel/dispatch-test", EventID: "SYN-EVENT-CUSTOMER",
			RequestedBy: "OPERATOR/SYN-ISSUER#syn-ops-1", Reason: "SYN 依赖已登", At: at.Add(time.Minute),
		})
		if err != nil {
			t.Fatalf("请求重新投递：%v", err)
		}
		return outcome
	}
	if outcome := request(dispatch.CustomerVisibility{Accounts: []string{"SYN-ACCOUNT-02"}}); outcome != dispatch.RedeliveryNotFound {
		t.Fatalf("看不见这个客户的请求重投 = %s，want 找不到", outcome)
	}
	if outcome := request(dispatch.CustomerVisibility{Accounts: []string{"SYN-ACCOUNT-01"}}); outcome != dispatch.RedeliveryScheduled {
		t.Fatalf("看得见这个客户的请求重投 = %s，want 已排上", outcome)
	}
	page, err := store.ListParked(t.Context(), dispatch.ParkedQuery{Scope: "SYN-TENANT-01", Customers: dispatch.CustomerVisibility{All: true}, Limit: 10})
	if err != nil {
		t.Fatalf("查阅：%v", err)
	}
	for _, entry := range page.Entries {
		if entry.EventID == "SYN-EVENT-CUSTOMER" && (entry.RedeliveryRequestedBy == "" || !entry.NextAttemptAt.Equal(at.Add(time.Minute))) {
			t.Fatalf("重投请求没落到客户作用域那一行：%+v", entry)
		}
	}
	if other, err := store.ListParked(t.Context(), dispatch.ParkedQuery{Scope: "SYN-TENANT-01/SYN-ACCOUNT-01", Customers: dispatch.CustomerVisibility{All: true}, Limit: 10}); err != nil || other.Total != 0 {
		t.Fatalf("拿客户作用域当租户查到了 %+v / %v", other, err)
	}
}

// 作用域写法在 Go 这边的一份：拆段与可见判断。SQL 那一句的行为由上面的真库测试钉住。
func TestScopePartsAndCustomerVisibilityFollowTheEnvelopeScopeGrammar(t *testing.T) {
	if tenant, customer := dispatch.ScopeParts("SYN-TENANT-01/SYN-ACCOUNT-01"); tenant != "SYN-TENANT-01" || customer != "SYN-ACCOUNT-01" {
		t.Fatalf("拆成 %q / %q", tenant, customer)
	}
	if tenant, customer := dispatch.ScopeParts("SYN-TENANT-01"); tenant != "SYN-TENANT-01" || customer != "" {
		t.Fatalf("租户作用域拆成 %q / %q", tenant, customer)
	}
	sees := dispatch.CustomerVisibility{Accounts: []string{"SYN-ACCOUNT-01"}}
	if !sees.Sees("SYN-TENANT-01", "SYN-TENANT-01") || !sees.Sees("SYN-TENANT-01", "SYN-TENANT-01/SYN-ACCOUNT-01") ||
		sees.Sees("SYN-TENANT-01", "SYN-TENANT-01/SYN-ACCOUNT-02") || sees.Sees("SYN-TENANT-0", "SYN-TENANT-01/SYN-ACCOUNT-01") {
		t.Fatal("可见判断不合作用域写法")
	}
}
