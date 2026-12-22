package postgres_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	adapter "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// 认领与推进同样是写口：认领要持住那一行直到这一批提交，事务外认领等于没认领。
func TestDirectOperatingRederivesRefuseToRunOutsideATransaction(t *testing.T) {
	requests, err := adapter.NewDirectOperatingRederives(catalogueDB(t))
	if err != nil {
		t.Fatal(err)
	}
	tenant := registerTenant(t)
	if err := requests.RequestDirectOperatingRederive(t.Context(), tenant, time.Now()); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatalf("事务外 Request 应答 ErrTransactionRequired，实得：%v", err)
	}
	if _, _, err := requests.ClaimDirectOperatingRederive(t.Context()); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatalf("事务外 Claim 应答 ErrTransactionRequired，实得：%v", err)
	}
	claim := ports.DirectOperatingRederiveClaim{Tenant: tenant, RequestedAt: time.Now()}
	next := ports.DirectOperatingRederivePosition{Phase: ports.DirectOperatingRederiveParcels}
	if err := requests.AdvanceDirectOperatingRederive(t.Context(), claim, next, 0, false, time.Now()); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatalf("事务外 Advance 应答 ErrTransactionRequired，实得：%v", err)
	}
	if err := requests.RequestSegmentRederive(t.Context(), tenant, "SYN-SEG-TX", time.Now()); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatalf("事务外 RequestSegmentRederive 应答 ErrTransactionRequired，实得：%v", err)
	}
	if _, _, err := requests.ClaimSegmentRederive(t.Context()); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatalf("事务外 ClaimSegmentRederive 应答 ErrTransactionRequired，实得：%v", err)
	}
	segmentClaim := ports.SegmentRederiveClaim{Tenant: tenant, Segment: "SYN-SEG-TX"}
	if err := requests.FinishSegmentRederive(t.Context(), segmentClaim); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatalf("事务外 FinishSegmentRederive 应答 ErrTransactionRequired，实得：%v", err)
	}
}

type rederiveRow struct {
	requestedAt time.Time
	state       string
	phase       string
	afterParcel *string
	afterOcc    *string
	rederived   int
	finished    bool
}

func readRederiveRow(t *testing.T, pool *pgxpool.Pool, tenant string) (rederiveRow, bool) {
	t.Helper()
	var row rederiveRow
	err := pool.QueryRow(t.Context(),
		`SELECT requested_at, state, phase, after_parcel, after_occurrence, rederived, finished_at IS NOT NULL
		   FROM settlement_accounting.direct_operating_rederive_request WHERE tenant_id = $1`, tenant,
	).Scan(&row.requestedAt, &row.state, &row.phase, &row.afterParcel, &row.afterOcc, &row.rederived, &row.finished)
	if errors.Is(err, pgx.ErrNoRows) {
		return rederiveRow{}, false
	}
	if err != nil {
		t.Fatal(err)
	}
	return row, true
}

func text(value *string) string {
	if value == nil {
		return "<nil>"
	}
	return *value
}

func rederiveWorker(
	t *testing.T,
	db *bentopg.DB,
	handler *application.DeriveDirectOperatingResultsHandler,
	batch int,
) (*adapter.DirectOperatingRederives, *application.AdvanceDirectOperatingRederiveHandler) {
	t.Helper()
	requests, err := adapter.NewDirectOperatingRederives(db)
	if err != nil {
		t.Fatal(err)
	}
	source, err := adapter.NewParcelDirectFacts(db)
	if err != nil {
		t.Fatal(err)
	}
	advance, err := application.NewAdvanceDirectOperatingRederiveHandler(requests, source, handler, directStackClock{}, batch)
	if err != nil {
		t.Fatal(err)
	}
	return requests, advance
}

func advanceOnce(t *testing.T, db *bentopg.DB, advance *application.AdvanceDirectOperatingRederiveHandler) int {
	t.Helper()
	var count int
	saWithin(t, db.Transactor(), t.Context(), func(txCtx context.Context) error {
		var err error
		count, err = advance.AdvanceOnce(txCtx)
		return err
	})
	return count
}

func requestRederive(t *testing.T, db *bentopg.DB, requests *adapter.DirectOperatingRederives, tenant string, at time.Time) {
	t.Helper()
	saWithin(t, db.Transactor(), t.Context(), func(txCtx context.Context) error {
		return requests.RequestDirectOperatingRederive(txCtx, directTenantID(t, tenant), at)
	})
}

// rederiveInBatches 记一份请求，按 batch 一批一批推到走完，交回一共重算了几件。
func rederiveInBatches(t *testing.T, db *bentopg.DB, pool *pgxpool.Pool, handler *application.DeriveDirectOperatingResultsHandler, tenant string, batch int) int {
	t.Helper()
	requests, advance := rederiveWorker(t, db, handler, batch)
	requestRederive(t, db, requests, tenant, time.Now().UTC())
	for range 100 {
		advanceOnce(t, db, advance)
		if row, _ := readRederiveRow(t, pool, tenant); row.state == "DONE" {
			return row.rederived
		}
	}
	t.Fatal("一百拍还没走完")
	return 0
}

// Covers: dox/contexts/settlement-accounting.md「调整、分摊与经营结果」——登了本位币换算，登记口不同笔重算整户：同一事务里只记下
// 一份重算请求（读口答重算中、已重算 0 件），这一户的答案册一行未动；登记回滚，请求跟着没有。
func TestRegisteringAConversionLeavesARederiveRequestInsteadOfRederiving(t *testing.T) {
	ctx := t.Context()
	db, pool, _, catalogue := directOperatingStack(t)
	tenant, parcel := "SYN-RD-REGISTER", "SYN-RD-REGISTER-P1"
	seedServiceForm(t, pool, tenant, parcel, "SYN-PRODUCT-RD", "LABEL_CHANNEL_SERVICE")
	seedCustomerCharge(t, pool, tenant, parcel, "SYN-CHG-RD", "2026-11-20", true)
	adoptBoth(t, db, tenant)

	conversions, err := adapter.NewOperatingConversions(db)
	if err != nil {
		t.Fatal(err)
	}
	requests, err := adapter.NewDirectOperatingRederives(db)
	if err != nil {
		t.Fatal(err)
	}
	register, err := application.NewRegisterOperatingConversionHandler(conversions, requests, directStackClock{})
	if err != nil {
		t.Fatal(err)
	}
	conversion, err := domain.NewOperatingConversion("SGD", "CNY", "SYN-FX-SGD-CNY")
	if err != nil {
		t.Fatal(err)
	}
	saWithin(t, db.Transactor(), ctx, func(txCtx context.Context) error {
		_, err := register.Register(txCtx, directTenantID(t, tenant), conversion)
		return err
	})
	row, found := readRederiveRow(t, pool, tenant)
	if !found || row.state != "PENDING" || row.phase != "PARCELS" || row.rederived != 0 || !row.requestedAt.Equal(directStackClock{}.Now()) {
		t.Fatalf("登了换算应留下一份从头开始的请求：found=%v %+v", found, row)
	}
	dispositions, err := catalogue.ListDirectOperatingDispositions(ctx, directTenantID(t, tenant), everyCustomer, ports.DirectOperatingDispositionFilter{})
	if err != nil || len(dispositions) != 0 || len(listDirectResults(t, catalogue, directTenantID(t, tenant))) != 0 {
		t.Fatalf("登记口不应同笔重算：%+v err=%v", dispositions, err)
	}
	standing, pending, err := catalogue.PendingDirectOperatingRederive(ctx, directTenantID(t, tenant))
	if err != nil || !pending || standing.Rederived != 0 || !standing.RequestedAt.Equal(directStackClock{}.Now()) {
		t.Fatalf("读口应答重算中：pending=%v %+v err=%v", pending, standing, err)
	}

	rolledBack := "SYN-RD-ROLLED-BACK"
	errRollback := errors.New("登记之后整笔回滚")
	err = db.Transactor().WithinTransaction(ctx, func(txCtx context.Context) error {
		if _, err := register.Register(txCtx, directTenantID(t, rolledBack), conversion); err != nil {
			return err
		}
		return errRollback
	})
	if !errors.Is(err, errRollback) {
		t.Fatalf("err = %v", err)
	}
	if _, found := readRederiveRow(t, pool, rolledBack); found {
		t.Fatal("登记回滚了，请求不该留下")
	}
}

// Covers: 同上——请求按包裹标识分批推进，游标与件数随每一批提交：先走直接记在包裹上的金额，再走有预期成本的发生项载着的
// 包裹（直接金额那一段算过的不再算），两段走完记完成；之后的一拍认领不到、什么也不动。每一件都经过派生，答案册上都有它。
func TestRederiveBatchesAdvanceTheCursorAndFinish(t *testing.T) {
	ctx := t.Context()
	db, pool, handler, catalogue := directOperatingStack(t)
	tenant := "SYN-RD-BATCHES"
	for _, parcel := range []string{"SYN-RD-P1", "SYN-RD-P2", "SYN-RD-P3", "SYN-RD-P4", "SYN-RD-P5"} {
		seedCustomerCharge(t, pool, tenant, parcel, "CHG-"+parcel, "2026-11-20", true)
	}
	// 只有发生项载着的一件，与直接金额那一段已经有的一件。
	seedExpectedCost(t, pool, tenant, "SYN-RD-P6", "occ-a", "occ-v1", "cost-a", "", 100)
	seedExpectedCost(t, pool, tenant, "SYN-RD-P1", "occ-b", "occ-v1", "cost-b", "", 100)
	adoptBoth(t, db, tenant)

	requests, advance := rederiveWorker(t, db, handler, 2)
	requestRederive(t, db, requests, tenant, time.Date(2026, 12, 10, 8, 0, 0, 0, time.UTC))

	steps := []struct {
		count     int
		phase     string
		after     string
		occ       string
		rederived int
		state     string
	}{
		{2, "PARCELS", "SYN-RD-P2", "<nil>", 2, "PENDING"},
		{2, "PARCELS", "SYN-RD-P4", "<nil>", 4, "PENDING"},
		{1, "OCCURRENCES", "<nil>", "<nil>", 5, "PENDING"},
		{1, "OCCURRENCES", "<nil>", "occ-b", 6, "PENDING"},
		{0, "OCCURRENCES", "<nil>", "occ-b", 6, "DONE"},
		{0, "OCCURRENCES", "<nil>", "occ-b", 6, "DONE"},
	}
	for index, want := range steps {
		count := advanceOnce(t, db, advance)
		row, _ := readRederiveRow(t, pool, tenant)
		if count != want.count || row.phase != want.phase || text(row.afterParcel) != want.after || text(row.afterOcc) != want.occ ||
			row.rederived != want.rederived || row.state != want.state || row.finished != (want.state == "DONE") {
			t.Fatalf("拍 %d：count=%d %+v after=%s occ=%s，want %+v", index, count, row, text(row.afterParcel), text(row.afterOcc), want)
		}
	}
	if _, pending, err := catalogue.PendingDirectOperatingRederive(ctx, directTenantID(t, tenant)); err != nil || pending {
		t.Fatalf("走完之后读口不该再答重算中：pending=%v err=%v", pending, err)
	}
	dispositions, err := catalogue.ListDirectOperatingDispositions(ctx, directTenantID(t, tenant), everyCustomer, ports.DirectOperatingDispositionFilter{})
	if err != nil {
		t.Fatal(err)
	}
	touched := map[string]bool{}
	for _, row := range dispositions {
		touched[row.Scope] = true
	}
	for _, parcel := range []string{"SYN-RD-P1", "SYN-RD-P2", "SYN-RD-P3", "SYN-RD-P4", "SYN-RD-P5", "SYN-RD-P6"} {
		if !touched[parcel] {
			t.Fatalf("%s 没经过派生：%v", parcel, touched)
		}
	}
}

// Covers: 同上——走到一半又登了一次，同一行重置回起点、从头重来，不排第二份。派发进程正持着这一行算某一批时，新的请求等
// 那一批提交再改，于是那一批按旧口径推到的游标盖不过这次重置。
func TestASecondRequestMidRunRestartsFromTheStart(t *testing.T) {
	ctx := t.Context()
	db, pool, handler, _ := directOperatingStack(t)
	tenant := "SYN-RD-RESTART"
	for _, parcel := range []string{"SYN-RD-R1", "SYN-RD-R2", "SYN-RD-R3", "SYN-RD-R4", "SYN-RD-R5"} {
		seedCustomerCharge(t, pool, tenant, parcel, "CHG-"+parcel, "2026-11-20", true)
	}
	requests, advance := rederiveWorker(t, db, handler, 2)
	first := time.Date(2026, 12, 10, 8, 0, 0, 0, time.UTC)
	again := first.Add(time.Hour)
	requestRederive(t, db, requests, tenant, first)
	advanceOnce(t, db, advance)
	if row, _ := readRederiveRow(t, pool, tenant); text(row.afterParcel) != "SYN-RD-R2" || row.rederived != 2 {
		t.Fatalf("头一批之后 = %+v", row)
	}

	reset := make(chan error, 1)
	saWithin(t, db.Transactor(), ctx, func(txCtx context.Context) error {
		if count, err := advance.AdvanceOnce(txCtx); err != nil || count != 2 {
			t.Fatalf("第二批 count=%d err=%v", count, err)
		}
		go func() {
			reset <- db.Transactor().WithinTransaction(ctx, func(otherCtx context.Context) error {
				return requests.RequestDirectOperatingRederive(otherCtx, directTenantID(t, tenant), again)
			})
		}()
		// 让新的请求在这一批提交之前就撞上这一行。
		time.Sleep(300 * time.Millisecond)
		return nil
	})
	if err := <-reset; err != nil {
		t.Fatal(err)
	}
	row, _ := readRederiveRow(t, pool, tenant)
	if !row.requestedAt.Equal(again) || row.state != "PENDING" || row.phase != "PARCELS" || row.afterParcel != nil || row.rederived != 0 {
		t.Fatalf("再登一次应重置回起点：%+v after=%s", row, text(row.afterParcel))
	}
	var rows int
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM settlement_accounting.direct_operating_rederive_request WHERE tenant_id = $1`, tenant).Scan(&rows); err != nil || rows != 1 {
		t.Fatalf("一户只有一行：%d err=%v", rows, err)
	}
	advanceOnce(t, db, advance)
	if row, _ := readRederiveRow(t, pool, tenant); text(row.afterParcel) != "SYN-RD-R2" || row.rederived != 2 {
		t.Fatalf("重置之后应从头走：%+v after=%s", row, text(row.afterParcel))
	}
}

// Covers: 同上——两只派发进程同时拍：一只持着请求最早的那一户时，另一只不等它、认领下一户，同一批不会被算两遍。
func TestTwoWorkersDoNotProcessTheSameRequest(t *testing.T) {
	ctx := t.Context()
	db, pool, handler, _ := directOperatingStack(t)
	for _, tenant := range []string{"SYN-RD-WORKER-A", "SYN-RD-WORKER-B"} {
		for _, parcel := range []string{"-P1", "-P2", "-P3"} {
			seedCustomerCharge(t, pool, tenant, tenant+parcel, "CHG-"+tenant+parcel, "2026-11-20", true)
		}
	}
	requests, advance := rederiveWorker(t, db, handler, 2)
	at := time.Date(2026, 12, 10, 8, 0, 0, 0, time.UTC)
	requestRederive(t, db, requests, "SYN-RD-WORKER-A", at)
	requestRederive(t, db, requests, "SYN-RD-WORKER-B", at.Add(time.Minute))

	type answer struct {
		count int
		err   error
	}
	other := make(chan answer, 1)
	saWithin(t, db.Transactor(), ctx, func(txCtx context.Context) error {
		if count, err := advance.AdvanceOnce(txCtx); err != nil || count != 2 {
			t.Fatalf("前一只 count=%d err=%v", count, err)
		}
		go func() {
			// 它若等前一只持着的那一行，这里就等不到答复，超时即失败。
			bounded, cancel := context.WithTimeout(ctx, 5*time.Second)
			defer cancel()
			var got answer
			got.err = db.Transactor().WithinTransaction(bounded, func(otherCtx context.Context) error {
				var err error
				got.count, err = advance.AdvanceOnce(otherCtx)
				return err
			})
			other <- got
		}()
		if got := <-other; got.err != nil || got.count != 2 {
			t.Fatalf("后一只应不等前一只、认领另一户：count=%d err=%v", got.count, got.err)
		}
		return nil
	})
	for _, tenant := range []string{"SYN-RD-WORKER-A", "SYN-RD-WORKER-B"} {
		if row, _ := readRederiveRow(t, pool, tenant); text(row.afterParcel) != tenant+"-P2" || row.rederived != 2 {
			t.Fatalf("%s 应恰好推进一批：%+v after=%s", tenant, row, text(row.afterParcel))
		}
	}
}
