package postgres_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	bentoapp "go.idp.xyz/idp-bento-go/application"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
	adapter "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/application"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// 本文件对真实 PostgreSQL 证自动关段（迁移 TF 0068）：规则册只追加、最近一版生效；「安静」那条谓词逐格；按规则关的段往返带着版次；
// 关段与进段撞在一起时，关了的段上不会多出在场的货。夹具全为合成登记（S 级）。

const autoClosingOperator = "https://id.syn.example/dex#SYN-OPERATOR-AUTO-CLOSE-01"

type autoClosureClock struct{ at time.Time }

func (clock *autoClosureClock) Now() time.Time { return clock.at }

type autoClosureRig struct {
	segments   *adapter.FulfillmentSegments
	closures   *adapter.SegmentAutoClosures
	transactor bentoapp.Transactor
	pool       *pgxpool.Pool
	clock      *autoClosureClock
	closer     *application.AutoCloseFulfillmentSegmentsHandler
	registrar  *application.RegisterSegmentAutoClosureRuleHandler
}

func newAutoClosureRig(t *testing.T) autoClosureRig {
	t.Helper()
	pool := pgtest.Pool(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatal(err)
	}
	segments, err := adapter.NewFulfillmentSegments(db)
	if err != nil {
		t.Fatal(err)
	}
	closures, err := adapter.NewSegmentAutoClosures(db)
	if err != nil {
		t.Fatal(err)
	}
	clock := &autoClosureClock{at: segmentEnteredAtFixture}
	return autoClosureRig{
		segments: segments, closures: closures, transactor: db.Transactor(), pool: pool, clock: clock,
		closer: application.NewAutoCloseFulfillmentSegmentsHandler(application.AutoCloseFulfillmentSegmentsDeps{
			Rules: closures, Quiet: closures, Segments: segments, Clock: clock,
		}),
		registrar: application.NewRegisterSegmentAutoClosureRuleHandler(application.RegisterSegmentAutoClosureRuleDeps{
			Rules: closures, Clock: clock,
		}),
	}
}

func (rig autoClosureRig) register(t *testing.T, tenant string, enabled bool, hours, after int) application.RegisterSegmentAutoClosureRuleResult {
	t.Helper()
	var result application.RegisterSegmentAutoClosureRuleResult
	mustWithinSegmentTransaction(t, rig.transactor, t.Context(), func(txCtx context.Context) error {
		var err error
		result, err = rig.registrar.Register(txCtx, application.RegisterSegmentAutoClosureRuleCommand{
			TenantID: segmentRef(t, domain.NewTenantID, tenant), Enabled: enabled, QuietHours: hours, AfterVersion: after,
			Operator: autoClosingOperator,
		})
		return err
	})
	return result
}

func (rig autoClosureRig) dueAt(t *testing.T, at time.Time) []string {
	t.Helper()
	rig.clock.at = at
	rules, err := rig.closer.Rules(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	due := []string{}
	for _, rule := range rules {
		segments, err := rig.closer.Due(t.Context(), rule)
		if err != nil {
			t.Fatal(err)
		}
		for _, segment := range segments {
			due = append(due, rule.TenantID().String()+"/"+segment.String())
		}
	}
	return due
}

func (rig autoClosureRig) onlyRule(t *testing.T) domain.SegmentAutoClosureRule {
	t.Helper()
	rules, err := rig.closer.Rules(t.Context())
	if err != nil || len(rules) != 1 {
		t.Fatalf("开着的规则 %d 版：%v", len(rules), err)
	}
	return rules[0]
}

func sameStrings(left, right []string) bool {
	if len(left) != len(right) {
		return false
	}
	for index := range left {
		if left[index] != right[index] {
			return false
		}
	}
	return true
}

// Covers: dox/contexts/transport-fulfillment.md「生命周期」——自动关段规则一版接一版：版次由系统编；停用之后派发进程读不到规则，
// 停用之前那一版不会被当成还在用；照着旧的那一版改，答已被改过、交回在册那一版。
func TestAutoClosureRulesAppendAndTheLatestOneCounts(t *testing.T) {
	rig := newAutoClosureRig(t)

	if refused := rig.register(t, "tenant-1", false, 0, 0); refused.Outcome() != application.SegmentAutoClosureRuleNotAccepted ||
		refused.NotAcceptedCause() == "" {
		t.Fatalf("从没开过就停用：%s %q", refused.Outcome(), refused.NotAcceptedCause())
	}
	if first := rig.register(t, "tenant-1", true, 24, 0); first.Outcome() != application.SegmentAutoClosureRuleRegistered {
		t.Fatalf("第一版：%s", first.Outcome())
	}
	if again := rig.register(t, "tenant-1", true, 24, 1); again.Outcome() != application.SegmentAutoClosureRuleUnchanged {
		t.Fatalf("内容没变：%s", again.Outcome())
	}
	stale := rig.register(t, "tenant-1", true, 48, 0)
	if rule, present := stale.Rule(); stale.Outcome() != application.SegmentAutoClosureRuleChangedMeanwhile || !present || rule.Version() != 1 {
		t.Fatalf("照着没有规则时的页面改：%s %+v", stale.Outcome(), rule)
	}
	rules, err := rig.closures.EnabledRules(t.Context())
	if err != nil || len(rules) != 1 || rules[0].QuietHours() != 24 || rules[0].RegisteredBy().String() != autoClosingOperator {
		t.Fatalf("开着的规则：%+v %v", rules, err)
	}
	stopped := rig.register(t, "tenant-1", false, 0, 1)
	if rule, _ := stopped.Rule(); stopped.Outcome() != application.SegmentAutoClosureRuleRegistered || rule.Version() != 2 || rule.Enabled() {
		t.Fatalf("停用：%s %+v", stopped.Outcome(), rule)
	}
	if rules, err = rig.closures.EnabledRules(t.Context()); err != nil || len(rules) != 0 {
		t.Fatalf("停用之后还读得到规则：%+v %v", rules, err)
	}
}

// Covers: dox/contexts/transport-fulfillment.md「生命周期」——段上的货全部离段、又满了规则的时长没有新的进段离段登记才关；
// 还有货在段上、货全部被改判失效、别的租户没登记规则的段都不关。按规则关的段记版次不记操作者。
func TestOnlyQuietSegmentsAreClosedByTheRule(t *testing.T) {
	rig := newAutoClosureRig(t)
	ctx := t.Context()
	leftAt := segmentEnteredAtFixture.Add(8 * time.Hour)

	mustSaveSegment(t, rig.transactor, ctx, rig.segments, segmentRecord(t, "SEG-LEFT", deliveredMember(t, "parcel-1"), deliveredMember(t, "parcel-2")))
	mustSaveSegment(t, rig.transactor, ctx, rig.segments, segmentRecord(t, "SEG-HELD", deliveredMember(t, "parcel-3"), activeMember(t, "parcel-4")))
	entered := deliveredMember(t, "parcel-5")
	entered.EntryKind = domain.EnteredByTransportHandover
	voided := entered
	voided.EntryBasis = segmentRef(t, domain.NewParticipationBasisReference, "HANDOVER/parcel-5/v2")
	voided.Supersedes = entered.EntryBasis
	voided.Voided = true
	mustSaveSegment(t, rig.transactor, ctx, rig.segments, segmentRecord(t, "SEG-VOIDED", entered, voided))
	other := segmentRecord(t, "SEG-LEFT", deliveredMember(t, "parcel-1"))
	other.Key = segmentKeyFixture(t, "tenant-2", "SEG-LEFT")
	rehydrated, err := domain.RehydrateActualFulfillmentSegment(domain.RehydrateActualFulfillmentSegmentSpec{
		TenantID: other.Key.TenantID, Segment: other.Key.Segment,
		Participations: []domain.RehydrateParticipationSpec{deliveredMember(t, "parcel-1")},
	})
	if err != nil {
		t.Fatal(err)
	}
	other.Segment = rehydrated
	mustSaveSegment(t, rig.transactor, ctx, rig.segments, other)

	if due := rig.dueAt(t, leftAt.Add(1000*time.Hour)); len(due) != 0 {
		t.Fatalf("没登记规则就关段：%v", due)
	}
	rig.register(t, "tenant-1", true, 24, 0)
	if due := rig.dueAt(t, leftAt.Add(24*time.Hour-time.Second)); len(due) != 0 {
		t.Fatalf("没满时长就关段：%v", due)
	}
	if due := rig.dueAt(t, leftAt.Add(24*time.Hour)); !sameStrings(due, []string{"tenant-1/SEG-LEFT"}) {
		t.Fatalf("满了时长该关的：%v", due)
	}

	rule := rig.onlyRule(t)
	left := segmentRef(t, domain.NewFulfillmentSegmentReference, "SEG-LEFT")
	var closed, again, held bool
	mustWithinSegmentTransaction(t, rig.transactor, ctx, func(txCtx context.Context) error {
		var err error
		if closed, err = rig.closer.Close(txCtx, rule, left); err != nil {
			return err
		}
		if again, err = rig.closer.Close(txCtx, rule, left); err != nil {
			return err
		}
		held, err = rig.closer.Close(txCtx, rule, segmentRef(t, domain.NewFulfillmentSegmentReference, "SEG-HELD"))
		return err
	})
	if !closed || again || held {
		t.Fatalf("关段：第一次 %v，再来 %v，有货在段上的 %v", closed, again, held)
	}
	found, _, err := rig.segments.FindByKey(ctx, segmentKeyFixture(t, "tenant-1", "SEG-LEFT"))
	if err != nil {
		t.Fatal(err)
	}
	version, byRule := found.Segment.ClosedByRule()
	_, byOperator := found.Segment.ClosedBy()
	closedAt, _ := found.Segment.ClosedAt()
	if !found.Segment.Closed() || !byRule || version != 1 || byOperator || !closedAt.Equal(leftAt.Add(24*time.Hour)) {
		t.Fatalf("按规则关的段往返：版次 %d/%v 操作者 %v 时刻 %s", version, byRule, byOperator, closedAt)
	}
	if due := rig.dueAt(t, leftAt.Add(1000*time.Hour)); len(due) != 0 {
		t.Fatalf("关过的、有货的、货全失效的不该再列出：%v", due)
	}
}

// Covers: 补录的离段按登记时刻算安静。离段的业务时刻是几个月前，登记却是此刻：补录的人可能正要登同一段的下一件，刚登完就关会把
// 后面那件挡在段外。
func TestALateRegisteredDepartureRestartsTheQuietPeriod(t *testing.T) {
	rig := newAutoClosureRig(t)
	ctx := t.Context()
	record := segmentRecord(t, "SEG-BACKFILLED", activeMember(t, "parcel-1"))
	mustSaveSegment(t, rig.transactor, ctx, rig.segments, record)
	rig.register(t, "tenant-1", true, 24, 0)
	ended, _ := segmentRecord(t, "SEG-BACKFILLED", deliveredMember(t, "parcel-1")).Segment.
		ParticipationFor(segmentRef(t, domain.NewCarriedObjectReference, "parcel-1"))
	mustWithinSegmentTransaction(t, rig.transactor, ctx, func(txCtx context.Context) error {
		_, err := rig.segments.EndParticipation(txCtx, record.Key, ended)
		return err
	})
	if due := rig.dueAt(t, time.Now().Add(23*time.Hour)); len(due) != 0 {
		t.Fatalf("补录的离段刚登记就要关：%v", due)
	}
	if due := rig.dueAt(t, time.Now().Add(25*time.Hour)); !sameStrings(due, []string{"tenant-1/SEG-BACKFILLED"}) {
		t.Fatalf("登记之后满了时长该关：%v", due)
	}
}

// Covers: 列册到关段之间有货进了段——那一笔还没提交时，关段等它；等到之后再判，段上有货就不关。反过来关段先落，正要进来的那件被
// 挡住，不会落成关了的段上一件在场的货。
func TestClosingByRuleAndJoiningAreOrdered(t *testing.T) {
	rig := newAutoClosureRig(t)
	ctx := t.Context()
	late := func(segment, object string) (ports.FulfillmentSegmentKey, domain.FulfillmentParticipation) {
		participation, _ := segmentRecord(t, segment, activeMember(t, object)).Segment.
			ParticipationFor(segmentRef(t, domain.NewCarriedObjectReference, object))
		return segmentKeyFixture(t, "tenant-1", segment), participation
	}
	for _, segment := range []string{"SEG-JOIN-FIRST", "SEG-CLOSE-FIRST"} {
		mustSaveSegment(t, rig.transactor, ctx, rig.segments, segmentRecord(t, segment, deliveredMember(t, "parcel-1")))
	}
	rig.register(t, "tenant-1", true, 24, 0)
	rig.clock.at = segmentEnteredAtFixture.Add(1000 * time.Hour)
	observer, err := pgx.ConnectConfig(ctx, rig.pool.Config().ConnConfig.Copy())
	if err != nil {
		t.Fatalf("另开一条连接看锁：%v", err)
	}
	t.Cleanup(func() { _ = observer.Close(context.Background()) })

	rule := rig.onlyRule(t)
	joinFirst, arriving := late("SEG-JOIN-FIRST", "parcel-2")
	closeFirst, refused := late("SEG-CLOSE-FIRST", "parcel-2")

	type answer struct {
		closed bool
		err    error
	}
	closing := make(chan answer, 1)
	mustWithinSegmentTransaction(t, rig.transactor, ctx, func(txCtx context.Context) error {
		if _, err := rig.segments.Join(txCtx, joinFirst, arriving, segmentEnteredAtFixture); err != nil {
			return err
		}
		go func() {
			var got answer
			got.err = rig.transactor.WithinTransaction(ctx, func(closeCtx context.Context) error {
				var err error
				got.closed, err = rig.closer.Close(closeCtx, rule, joinFirst.Segment)
				return err
			})
			closing <- got
		}()
		awaitLockWaiter(t, observer)
		return nil
	})
	if got := <-closing; got.err != nil || got.closed {
		t.Fatalf("有货正在进段时关段：closed=%v err=%v", got.closed, got.err)
	}

	joining := make(chan error, 1)
	mustWithinSegmentTransaction(t, rig.transactor, ctx, func(txCtx context.Context) error {
		if closed, err := rig.closer.Close(txCtx, rule, closeFirst.Segment); err != nil || !closed {
			t.Fatalf("关段：closed=%v err=%v", closed, err)
		}
		go func() {
			joining <- rig.transactor.WithinTransaction(ctx, func(joinCtx context.Context) error {
				_, err := rig.segments.Join(joinCtx, closeFirst, refused, segmentEnteredAtFixture)
				return err
			})
		}()
		awaitLockWaiter(t, observer)
		return nil
	})
	if err := <-joining; err == nil {
		t.Fatal("段已关，正要进来的那件却落进了段")
	}
}

// awaitLockWaiter 等到库里确实有一个会话在等行锁：靠睡一段时间判「它应该已经在等了」，慢机器上会放过没等锁的写法。observer 是池外
// 另开的一条连接：测试池只有两条，两笔事务已经占满。
func awaitLockWaiter(t *testing.T, observer *pgx.Conn) {
	t.Helper()
	for deadline := time.Now().Add(10 * time.Second); time.Now().Before(deadline); time.Sleep(20 * time.Millisecond) {
		var waiting int
		if err := observer.QueryRow(t.Context(),
			`SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`,
		).Scan(&waiting); err != nil {
			t.Fatalf("看锁等待：%v", err)
		}
		if waiting > 0 {
			return
		}
	}
	t.Fatal("没有会话在等锁：两笔没有排出先后")
}

// Covers: PBC-08——规则册与关段的写口、连同锁段那一口，在事务之外一律拒：锁在事务外取到即放，等于没锁。
func TestAutoClosureWritesRefuseToRunOutsideATransaction(t *testing.T) {
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatal(err)
	}
	closures, err := adapter.NewSegmentAutoClosures(db)
	if err != nil {
		t.Fatal(err)
	}
	key := segmentKeyFixture(t, "tenant-1", "SEG-0001")
	rule, err := domain.NewSegmentAutoClosureRule(key.TenantID, 1, 24, segmentRef(t, domain.NewRegistrantReference, autoClosingOperator), segmentEnteredAtFixture)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := closures.Append(t.Context(), rule); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务落规则：%v", err)
	}
	if _, err := closures.LockQuietSegment(t.Context(), key, segmentEnteredAtFixture); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务锁段：%v", err)
	}
	if _, err := closures.CloseSegmentByRule(t.Context(), key, segmentEnteredAtFixture, 1); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务关段：%v", err)
	}
}
