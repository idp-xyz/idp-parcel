package main

import (
	"context"
	"regexp"
	"slices"
	"sort"
	"strings"
	"testing"
	"time"

	"go.idp.xyz/idp-bento-go/eventing"
	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	nrdomain "go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	"go.idp.xyz/idp-parcel/internal/platform/dispatch"
	"go.idp.xyz/idp-parcel/internal/platform/dispatch/dispatchpg"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
	veinbox "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/inbox"
	"go.idp.xyz/idp-parcel/migrations"
)

// terminalTestSettings 是本文件几条用例共用的部署形态。maxAttempts 为 1 时第一次失败就耗尽预算：停放在同一拍里发生，
// 不必等重投间隔。
func terminalTestSettings(t *testing.T, warehouseFulfillment bool, maxAttempts uint32) dispatchSettings {
	t.Helper()
	purpose, err := nrdomain.NewServicePurpose("NETWORK_SERVICE")
	if err != nil {
		t.Fatalf("服务目的：%v", err)
	}
	return dispatchSettings{
		purpose:                 purpose,
		deliveryTimeout:         5 * time.Second,
		config:                  dispatch.Config{Limit: 10, LeaseFor: time.Minute, MaxAttempts: maxAttempts, RetryAfter: 30 * time.Second},
		undecidedBackoffCeiling: time.Hour,
		undecidedHorizon:        7 * 24 * time.Hour,
		warehouseFulfillment:    warehouseFulfillment,
	}
}

func terminalTestDB(t *testing.T) (*bentopg.DB, *outbox.Store) {
	t.Helper()
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	store, err := outbox.NewStore(db)
	if err != nil {
		t.Fatalf("构造 Outbox Store：%v", err)
	}
	return db, store
}

func routedEventTypes(t *testing.T, db *bentopg.DB, settings dispatchSettings) map[eventing.EventType]bool {
	t.Helper()
	sources, err := dispatchSourcesFor(db, settings)
	if err != nil {
		t.Fatalf("开装配件：%v", err)
	}
	routes, err := assembleRoutes(sources)
	if err != nil {
		t.Fatalf("展开路由表：%v", err)
	}
	routed := make(map[eventing.EventType]bool, len(routes))
	for eventType := range routes {
		routed[eventType] = true
	}
	return routed
}

func parkedCodes(t *testing.T, db *bentopg.DB) map[string]string {
	t.Helper()
	querier, err := db.ReadExecutor(t.Context())
	if err != nil {
		t.Fatalf("取读执行器：%v", err)
	}
	rows, err := querier.Query(t.Context(), `SELECT event_id, parked_code || '/' || status FROM `+migrate.SchemaEventDispatch+`.parked_delivery`)
	if err != nil {
		t.Fatalf("读停放表：%v", err)
	}
	defer rows.Close()
	parked := map[string]string{}
	for rows.Next() {
		var id, code string
		if err := rows.Scan(&id, &code); err != nil {
			t.Fatalf("读停放行：%v", err)
		}
		parked[id] = code
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("读停放表：%v", err)
	}
	return parked
}

func sortedTypes(set map[eventing.EventType]bool) []string {
	list := make([]string, 0, len(set))
	for eventType := range set {
		list = append(list, string(eventType))
	}
	sort.Strings(list)
	return list
}

// Covers: 终局事实的登记本身站得住——每一行都指名一类真的有人发出的事件、写了为什么没有消费方；恒登的与只在仓配关着时
// 才算的不重叠；源码里每一处装信封都解得出类型。不连库，构建时就跑。
func TestTerminalDeclarationsNameEmittedTypesWithAReason(t *testing.T) {
	emitted, unresolved := scanEventCatalogue(t).emitted()
	if len(unresolved) > 0 {
		t.Fatalf("这些文件装的信封解不出事件类型，覆盖用例看不见它们：%v", unresolved)
	}
	if len(emitted) == 0 {
		t.Fatal("一类发出的事件也没扫到：扫描坏了，下面的断言都会假绿")
	}
	for name, declared := range map[string]map[eventing.EventType]string{
		"terminalEvents": terminalEvents, "warehouseFulfillmentOnlyEvents": warehouseFulfillmentOnlyEvents,
	} {
		for eventType, reason := range declared {
			if _, ok := emitted[eventType]; !ok {
				t.Errorf("%s 登了 %s，可源码里没有谁发出它：删掉那一行，或核对拼写", name, eventType)
			}
			if strings.TrimSpace(reason) == "" {
				t.Errorf("%s 登的 %s 没写为什么没有消费方", name, eventType)
			}
		}
	}
	for eventType := range warehouseFulfillmentOnlyEvents {
		if _, both := terminalEvents[eventType]; both {
			t.Errorf("%s 同时登在恒为终局与只有仓配消费两处", eventType)
		}
	}
}

// Covers: 本产品发出的每一类事件，在完整的产品形态（仓配开着）里要么有路、要么登为终局事实；仓配关着时，别的上下文发出的
// 类型要么有路、要么登为终局、要么登为只有仓配消费，而只有仓配消费的那几类确实是开着才有路。新发出一类事件而两处都
// 没登，这里红——它在生产上会撞 dispatch.no_subscriber、停成装配缺口。
func TestEveryEmittedEventTypeIsRoutedOrDeclaredTerminal(t *testing.T) {
	emitted, _ := scanEventCatalogue(t).emitted()
	db, _ := terminalTestDB(t)
	on := routedEventTypes(t, db, terminalTestSettings(t, true, 5))
	off := routedEventTypes(t, db, terminalTestSettings(t, false, 5))

	unwired := map[eventing.EventType]bool{}
	for eventType := range emitted {
		if _, terminal := terminalEvents[eventType]; !on[eventType] && !terminal {
			unwired[eventType] = true
		}
	}
	if len(unwired) > 0 {
		t.Errorf("这些类型有人发出，却既没有路也没登为终局事实（routes_terminal.go）：%v", sortedTypes(unwired))
	}

	routedAndTerminal := map[eventing.EventType]bool{}
	for eventType := range terminalEvents {
		if on[eventType] || off[eventType] {
			routedAndTerminal[eventType] = true
		}
	}
	if len(routedAndTerminal) > 0 {
		t.Errorf("这些类型既有路又登为终局事实：删掉终局那一行 %v", sortedTypes(routedAndTerminal))
	}

	unwiredWhenOff := map[eventing.EventType]bool{}
	for eventType, files := range emitted {
		_, terminal := terminalEvents[eventType]
		_, warehouseOnly := warehouseFulfillmentOnlyEvents[eventType]
		if off[eventType] || terminal || warehouseOnly || emittedOnlyByWarehouseFulfillment(files) {
			continue
		}
		unwiredWhenOff[eventType] = true
	}
	if len(unwiredWhenOff) > 0 {
		t.Errorf("仓配关着时这些类型照常发出却没有路：只有仓配消费的登进 warehouseFulfillmentOnlyEvents %v", sortedTypes(unwiredWhenOff))
	}
	for eventType := range warehouseFulfillmentOnlyEvents {
		if !on[eventType] || off[eventType] {
			t.Errorf("%s 登为只有仓配消费，可仓配开着时有路 = %v、关着时有路 = %v", eventType, on[eventType], off[eventType])
		}
	}
}

func emittedOnlyByWarehouseFulfillment(files []string) bool {
	for _, file := range files {
		if !strings.HasPrefix(file, "internal/warehousefulfillment/") {
			return false
		}
	}
	return len(files) > 0
}

// Covers: 登为终局事实的信封送到零个订阅者算送到——一拍落 PUBLISHED、不记失败码、停放表里没有它。仓配关着时只有仓配消费
// 的类型同此。
func TestADeclaredTerminalEnvelopeEndsPublishedWithNothingParked(t *testing.T) {
	for name, eventType := range map[string]eventing.EventType{
		"客户视图已发布":    "visibility-exception.customer-view.published",
		"分诊结论":       "visibility-exception.signal-triage.concluded",
		"仓配关着时的资料版本": "parcel-shipment.source-data-version.formed",
	} {
		t.Run(name, func(t *testing.T) {
			db, store := terminalTestDB(t)
			beat, err := wireDispatcher(db, terminalTestSettings(t, false, 1))
			if err != nil {
				t.Fatalf("装配派发器：%v", err)
			}
			enqueueForBeat(t, db, store, "terminal-1", eventType, `{"ok":true}`)

			published, err := beat.DispatchOnce(t.Context())
			if err != nil {
				t.Fatalf("一拍：%v", err)
			}
			if published != 1 {
				t.Fatalf("published = %d, want 1", published)
			}
			if got := outboxStatus(t, db, "terminal-1"); got != "PUBLISHED" {
				t.Fatalf("status = %q, want PUBLISHED", got)
			}
			if got := recordedFailureCode(t, db, "terminal-1"); got != "" {
				t.Fatalf("failure_code = %q, want 空", got)
			}
			if parked := parkedCodes(t, db); len(parked) != 0 {
				t.Fatalf("终局事实被停放了：%v", parked)
			}
		})
	}
}

// Covers: 没登为终局、也没有路的类型仍撞 dispatch.no_subscriber，预算耗尽时停进停放表、等人——运维页面把这种行归成装配
// 缺口。
func TestAnUndeclaredUnroutedEnvelopeIsParkedAsAnAssemblyGap(t *testing.T) {
	db, store := terminalTestDB(t)
	beat, err := wireDispatcher(db, terminalTestSettings(t, false, 1))
	if err != nil {
		t.Fatalf("装配派发器：%v", err)
	}
	enqueueForBeat(t, db, store, "unwired-1", "some-context.unwired-thing.happened", `{"ok":true}`)

	published, err := beat.DispatchOnce(t.Context())
	if err != nil {
		t.Fatalf("一拍：%v", err)
	}
	if published != 0 {
		t.Fatalf("没登记的类型被当成送到了：published = %d", published)
	}
	if got := recordedFailureCode(t, db, "unwired-1"); got != "dispatch.no_subscriber" {
		t.Fatalf("failure_code = %q, want dispatch.no_subscriber", got)
	}
	parked := parkedCodes(t, db)
	if parked["unwired-1"] != "dispatch.no_subscriber/ABANDONED" {
		t.Fatalf("停放表 = %v, want unwired-1 停成 dispatch.no_subscriber/ABANDONED", parked)
	}
	if len(parked) != 1 {
		t.Fatalf("停放表多出了别的行：%v", parked)
	}
}

const retiredRecoveryChain = "追偿的应收、认可与赔付调整没有过登记入口，哪个租户的发件箱里都不会有它；应追偿金额改由 recovery-amount.decided 交出，认可由追偿那一侧的答复记下"

// retiredEventTypes 是回填名单里有、产品已不再发出的类型，值写它为什么不留历史放弃。迁移施加过就不回头改，而终局登记只收有人发出的
// 类型，两头都登不了，所以记在这里。
var retiredEventTypes = map[eventing.EventType]string{
	"settlement-accounting.claim-amount.formed":             "赔付金额没有过登记入口，哪个租户的发件箱里都不会有它；赔付改由核定赔付发 claim-compensation.decided",
	"settlement-accounting.claim-adjustment.formed":         retiredRecoveryChain,
	"settlement-accounting.recovery-receivable.formed":      retiredRecoveryChain,
	"settlement-accounting.recovery-acknowledgement.formed": retiredRecoveryChain,
}

// backfillSkipPattern 从迁移的回填里取出不抄的类型名单。
var backfillSkipPattern = regexp.MustCompile(`(?s)o\.event_type IN \((.*?)\)`)

func backfillStatement(t *testing.T) (string, []eventing.EventType) {
	t.Helper()
	assets, err := migrations.EventDispatch()
	if err != nil || len(assets) == 0 {
		t.Fatalf("取停放表迁移：%v", err)
	}
	sql := assets[0].SQL
	start := strings.Index(sql, "INSERT INTO event_dispatch.parked_delivery")
	if start < 0 {
		t.Fatal("停放表迁移里没有回填那一句")
	}
	match := backfillSkipPattern.FindStringSubmatch(sql[start:])
	if match == nil {
		t.Fatal("回填里没有不抄的类型名单")
	}
	var skipped []eventing.EventType
	for _, quoted := range regexp.MustCompile(`'([^']+)'`).FindAllStringSubmatch(match[1], -1) {
		skipped = append(skipped, eventing.EventType(quoted[1]))
	}
	return sql[start:], skipped
}

// Covers: 回填不抄当年没有订阅方而落 ABANDONED 的终局事实，它们留在发件箱里不动；没登为终局的 no_subscriber 照抄、等人；
// 回填名单里每一类都确实登为终局事实（名单是施加那一刻的，之后再登的不回头改迁移，所以只核这一个方向）。
func TestTheBackfillLeavesTerminalNoSubscriberRowsInTheOutbox(t *testing.T) {
	statement, skipped := backfillStatement(t)
	if len(skipped) == 0 {
		t.Fatal("回填的不抄名单是空的")
	}
	emitted, _ := scanEventCatalogue(t).emitted()
	for eventType := range retiredEventTypes {
		if _, still := emitted[eventType]; still || !slices.Contains(skipped, eventType) {
			t.Errorf("%s 登为已停用，可它还有人发出或不在回填名单里：删掉那一行", eventType)
		}
	}
	for _, eventType := range skipped {
		if _, retired := retiredEventTypes[eventType]; retired {
			continue
		}
		if _, ok := terminalEvents[eventType]; !ok {
			t.Errorf("回填不抄 %s，可它没登为终局事实：它的历史放弃会从页面上消失", eventType)
		}
	}

	db, store := terminalTestDB(t)
	at := time.Date(2026, 8, 14, 15, 0, 0, 0, time.UTC)
	abandon := func(id string, eventType eventing.EventType, code eventing.FailureCode) {
		t.Helper()
		envelope := eventing.Envelope{
			SpecVersion: eventing.SpecVersion, ID: eventing.EventID(id), Source: "idp-parcel/backfill-test", Type: eventType, Version: 1,
			Scope: "SYN-TENANT-01", Subject: "SYN-SUBJECT-1", PartitionKey: "SYN-TENANT-01/" + id,
			OccurredAt: at, RecordedAt: at, ContentType: eventing.JSONContentType, Payload: []byte(`{"ok":true}`),
		}
		if err := db.Transactor().WithinTransaction(t.Context(), func(txCtx context.Context) error {
			return store.Enqueue(txCtx, envelope)
		}); err != nil {
			t.Fatalf("入队 %s：%v", id, err)
		}
		claimed, err := store.Claim(t.Context(), eventing.OutboxClaim{Now: at, Limit: 1, LeaseFor: time.Minute, MaxAttempts: 3})
		if err != nil || len(claimed) != 1 {
			t.Fatalf("认领 %s：%d / %v", id, len(claimed), err)
		}
		if err := store.Abandon(t.Context(), claimed[0].Ref, at.Add(time.Second), code); err != nil {
			t.Fatalf("弃单 %s：%v", id, err)
		}
	}
	abandon("SYN-TERMINAL", "visibility-exception.customer-view.published", "dispatch.no_subscriber")
	abandon("SYN-GAP", "some-context.unwired-thing.happened", "dispatch.no_subscriber")
	abandon("SYN-UNDECIDED", "visibility-exception.customer-view.published", "dispatch.consumer_undecided")

	if err := db.Transactor().WithinTransaction(t.Context(), func(txCtx context.Context) error {
		executor, err := db.RequireExecutor(txCtx)
		if err != nil {
			return err
		}
		_, err = executor.Exec(txCtx, statement)
		return err
	}); err != nil {
		t.Fatalf("回填：%v", err)
	}

	parked := parkedCodes(t, db)
	want := map[string]string{
		"SYN-GAP":       "dispatch.no_subscriber/ABANDONED",
		"SYN-UNDECIDED": "dispatch.consumer_undecided/ABANDONED",
	}
	if len(parked) != len(want) || parked["SYN-GAP"] != want["SYN-GAP"] || parked["SYN-UNDECIDED"] != want["SYN-UNDECIDED"] {
		t.Fatalf("回填之后停放表 = %v, want %v", parked, want)
	}
	if got := outboxStatus(t, db, "SYN-TERMINAL"); got != "ABANDONED" {
		t.Fatalf("发件箱里的终局事实被改了：status = %q", got)
	}
}

// dispatchRouted 跑一拍，交回这一拍定稿的信封里有消费方的那几封。链上的派生会铸出登为终局事实的信封（客户视图发布意图
// 之类），它们在下一拍按终局定稿、也算进 published；这些用例数的是链上一步接一步的消费，不数它们。
func (fixture *synVerticalFixture) dispatchRouted(ctx context.Context) (int, error) {
	before, err := settledTerminalEnvelopes(ctx, fixture.db)
	if err != nil {
		return 0, err
	}
	published, err := fixture.beat.DispatchOnce(ctx)
	if err != nil {
		return published, err
	}
	after, err := settledTerminalEnvelopes(ctx, fixture.db)
	if err != nil {
		return 0, err
	}
	return published - (after - before), nil
}

func settledTerminalEnvelopes(ctx context.Context, db *bentopg.DB) (int, error) {
	types := make([]string, 0, len(terminalEvents))
	for eventType := range terminalEvents {
		types = append(types, string(eventType))
	}
	querier, err := db.ReadExecutor(ctx)
	if err != nil {
		return 0, err
	}
	var settled int
	err = querier.QueryRow(ctx,
		`SELECT count(*) FROM `+migrate.SchemaBento+`.outbox WHERE status = 'PUBLISHED' AND event_type = ANY($1)`, types,
	).Scan(&settled)
	return settled, err
}

// Covers: 装配改好、部署之后，生产的派发一拍自己了结停着的装配缺口——有路的那一类经同一条重投路送到（DELIVERED、记
// ROUTE_WIRED，重投一拍写下了尝试时刻），登为终局的那一类了结成 DELIVERED、记 DECLARED_TERMINAL，仍没有路也没登的那一类
// 原样等着；再跑一拍什么也不变。停着的三份按旧部署的样子直接停进表里：那时这三类都没有接收方。
func TestTheBeatSettlesAssemblyGapsOnceTheAssemblyIsFixed(t *testing.T) {
	db, _ := terminalTestDB(t)
	beat, err := wireDispatcher(db, terminalTestSettings(t, false, 5))
	if err != nil {
		t.Fatalf("装配派发器：%v", err)
	}
	parked, err := dispatchpg.NewParkedDeliveries(db)
	if err != nil {
		t.Fatalf("构造停放表：%v", err)
	}
	parkedAt := beatInstant().Add(-time.Hour)
	for id, eventType := range map[string]eventing.EventType{
		"gap-now-routed":    veinbox.ExternalCarrierTrackingJudgedEventType,
		"gap-now-terminal":  "visibility-exception.customer-view.published",
		"gap-still-unwired": "some-context.unwired-thing.happened",
	} {
		abandonment := dispatch.Abandonment{
			Delivery: eventing.Delivery{Envelope: eventing.Envelope{
				SpecVersion: eventing.SpecVersion, ID: eventing.EventID(id), Source: "idp-parcel/assemble-test", Type: eventType,
				Version: 1, Scope: "tenant-a", Subject: "subject-1", PartitionKey: "tenant-a/" + id,
				OccurredAt: parkedAt, RecordedAt: parkedAt, ContentType: eventing.JSONContentType, Payload: []byte(`{}`),
			}},
			Code: "dispatch.no_subscriber", At: parkedAt,
		}
		if err := db.Transactor().WithinTransaction(t.Context(), func(txCtx context.Context) error {
			return parked.Park(txCtx, abandonment)
		}); err != nil {
			t.Fatalf("停放 %s：%v", id, err)
		}
	}

	if _, err := beat.DispatchOnce(t.Context()); err != nil {
		t.Fatalf("一拍：%v", err)
	}
	first := parkedRowsByID(t, db)
	want := map[string]string{
		"gap-now-routed":    "DELIVERED/ROUTE_WIRED/attempted",
		"gap-now-terminal":  "DELIVERED/DECLARED_TERMINAL/-",
		"gap-still-unwired": "ABANDONED//-",
	}
	for id, row := range want {
		if first[id] != row {
			t.Fatalf("一拍之后停放表 = %v, want %v", first, want)
		}
	}

	if _, err := beat.DispatchOnce(t.Context()); err != nil {
		t.Fatalf("第二拍：%v", err)
	}
	if second := parkedRowsByID(t, db); len(second) != len(first) || second["gap-now-routed"] != first["gap-now-routed"] ||
		second["gap-now-terminal"] != first["gap-now-terminal"] || second["gap-still-unwired"] != first["gap-still-unwired"] {
		t.Fatalf("第二拍动了停放表：%v → %v", first, second)
	}
}

// parkedRowsByID 把每一行读成「状态/自动理由/有没有重投尝试」。
func parkedRowsByID(t *testing.T, db *bentopg.DB) map[string]string {
	t.Helper()
	querier, err := db.ReadExecutor(t.Context())
	if err != nil {
		t.Fatalf("取读执行器：%v", err)
	}
	rows, err := querier.Query(t.Context(), `SELECT event_id,
       status || '/' || coalesce(automatic_cause, '') || '/' || CASE WHEN last_attempted_at > parked_at THEN 'attempted' ELSE '-' END
FROM `+migrate.SchemaEventDispatch+`.parked_delivery`)
	if err != nil {
		t.Fatalf("读停放表：%v", err)
	}
	defer rows.Close()
	result := map[string]string{}
	for rows.Next() {
		var id, row string
		if err := rows.Scan(&id, &row); err != nil {
			t.Fatalf("读停放行：%v", err)
		}
		result[id] = row
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("读停放表：%v", err)
	}
	return result
}
