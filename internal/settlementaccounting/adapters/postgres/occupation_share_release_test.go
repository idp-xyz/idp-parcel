package postgres_test

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	adapter "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// shareReleaseRig 在占用收口的底座上加份额释放编排：同一本转出册、同两本占用账、同一把作用域锁。
type shareReleaseRig struct {
	*conversionRig
	book    *adapter.PreAcceptanceConversions
	release *application.ReleaseOccupationShareOnCancellationHandler
}

func newShareReleaseRig(t *testing.T) *shareReleaseRig {
	t.Helper()
	rig := &shareReleaseRig{conversionRig: newConversionRig(t)}
	var err error
	if rig.book, err = adapter.NewPreAcceptanceConversions(rig.db); err != nil {
		t.Fatal(err)
	}
	if rig.release, err = application.NewReleaseOccupationShareOnCancellationHandler(application.ReleaseOccupationShareDeps{
		Book: rig.book, Freezes: rig.freezes, Exposures: rig.exposures, ScopeLock: rig.locks,
		Balances: rig.postings, Books: rig.postings, Clock: rig.clock,
	}); err != nil {
		t.Fatal(err)
	}
	return rig
}

// fund 让预付的钱经普通路径进来：采用一笔收款并映射到对账单，入账余额由映射事务按账重算。
func (rig *shareReleaseRig) fund(amount int64) {
	rig.t.Helper()
	receipts := mustFundsHandler(rig.t, mustFundsFacts(rig.t, rig.db), mustFundsMappings(rig.t, rig.db), mustApplications(rig.t, rig.db),
		rig.postings, rig.clock)
	rig.within(func(ctx context.Context) error {
		_, err := receipts.AdoptFact(ctx, receiptFact(rig.tenant, "receipt-1", domain.FundsReceiptConfirmed, amount, "v1"))
		return err
	})
	rig.within(func(ctx context.Context) error {
		_, err := receipts.Map(ctx, receiptMap(rig.tenant, "map-receipt", "receipt-1", domain.TargetStatement, "stmt-1"))
		return err
	})
}

// seedShares 登一份受理前估价留痕：控制请求 request 下各件包裹各自的试算合计。一次控制占用的金额是各件合计之和。
func (rig *shareReleaseRig) seedShares(request string, shares map[string]int64) int64 {
	rig.t.Helper()
	trials, total, separator := "[", int64(0), ""
	for _, parcel := range []string{"P1", "P2", "P3", "P4"} {
		minor, declared := shares[parcel]
		if !declared {
			continue
		}
		trials += separator + fmt.Sprintf(`{"parcel":%q,"evaluation":"eval-%s","versions":[],"totalMinor":%d,"currency":"CNY"}`, parcel, parcel, minor)
		separator = ","
		total += minor
	}
	trials += "]"
	if _, err := rig.pool.Exec(rig.t.Context(),
		`INSERT INTO settlement_accounting.pre_acceptance_estimate_trace
			(tenant_id, legal_entity, account_id, currency, control_request_id,
			 shipment_request_ref, submission_version_ref, trial_at, form, pricing_scope_id,
			 price_card, total_minor, trials, recorded_at, detail_recorded)
		 VALUES ('tenant-receipt', 'le-1', 'acct-1', 'CNY', $1, $2, 'v1', now(),
		         'PER_PARCEL_SELL_TRIAL_SUM', 'scope-1', 'card-1', $3, $4::jsonb, now(), false)`,
		request, "ship-"+request, total, trials); err != nil {
		rig.t.Fatalf("估价留痕：%v", err)
	}
	return total
}

// hold 按预付把一份几件包裹的委托冻结下来（留痕已登）。
func (rig *shareReleaseRig) hold(request string, amount int64) domain.FreezeStatus {
	rig.t.Helper()
	var status domain.FreezeStatus
	rig.within(func(ctx context.Context) error {
		if err := rig.locks.LockControlScope(ctx, rig.tenant, rig.scope); err != nil {
			return err
		}
		balance, err := rig.balances.LoadBalance(ctx, rig.tenant, rig.scope)
		if err != nil {
			return err
		}
		ledger, err := rig.freezes.LoadForScope(ctx, rig.tenant, rig.scope)
		if err != nil {
			return err
		}
		frozen, err := ledger.Freeze(domainFreezeRequest(rig.t, request, rig.scope, amount, rig.clock.at), balance)
		if err != nil {
			return err
		}
		status = frozen.Status()
		return rig.freezes.Save(ctx, rig.tenant, rig.scope, ledger)
	})
	return status
}

func (rig *shareReleaseRig) cancel(parcel, basis string) application.ReleaseOccupationShareResult {
	rig.t.Helper()
	var result application.ReleaseOccupationShareResult
	rig.within(func(ctx context.Context) error {
		released, err := rig.release.Handle(ctx, rig.tenant, parcel, basis)
		result = released
		return err
	})
	return result
}

func (rig *shareReleaseRig) freezeRow(request string) (status int, converted, shareReleased int64, releasedAt *time.Time) {
	rig.t.Helper()
	if err := rig.pool.QueryRow(rig.t.Context(),
		`SELECT status, converted_minor, share_released_minor, released_at FROM settlement_accounting.funds_freeze
		  WHERE tenant_id = 'tenant-receipt' AND control_request_id = $1`, request).Scan(&status, &converted, &shareReleased, &releasedAt); err != nil {
		rig.t.Fatalf("读冻结行 %s：%v", request, err)
	}
	return status, converted, shareReleased, releasedAt
}

// Covers: 已受理委托下一件包裹取消时放掉它的份额（dox/contexts/settlement-accounting.md「接受前财务控制」）——预付：放掉的
// 那一份回到可用余额，其余各件的份额照旧占着；重放不二放；另一件照常计费时转出剩下的，整笔转满；取消之后被认定不成立、
// 那一件照常计费时份额已不在占用里，费用照常完整入账、不再从占用里转；各件都取消时整笔是已释放；没有占用的包裹什么也不动。
func TestACancelledParcelReleasesItsShareOfTheFreezeAndTheRestStaysHeld(t *testing.T) {
	rig := newShareReleaseRig(t)
	rig.fund(20_000)

	total := rig.seedShares("ship-1/v1", map[string]int64{"P1": 9_100, "P2": 7_300})
	if got := rig.hold("ship-1/v1", total); got != domain.FreezeHeld {
		t.Fatalf("冻结 = %s", got)
	}
	if got := rig.available(); got != 3_600 {
		t.Fatalf("冻结后可用 = %d，want 3600", got)
	}

	released := rig.cancel("P1", "PARCEL_CANCELLATION/CAN-1")
	if released.FreezeReleasedMinor() != 9_100 || released.ExposureReleasedMinor() != 0 || released.Scopes() != 1 {
		t.Fatalf("放掉 = 冻结 %d / 暴露 %d / 作用域 %d，want 9100 / 0 / 1",
			released.FreezeReleasedMinor(), released.ExposureReleasedMinor(), released.Scopes())
	}
	if status, converted, shareReleased, releasedAt := rig.freezeRow("ship-1/v1"); status != int(domain.FreezeHeld) || converted != 0 ||
		shareReleased != 9_100 || releasedAt != nil {
		t.Fatalf("冻结行 = 状态 %d 转出 %d 放掉 %d 释放时刻 %v，want 占着 0 9100 无", status, converted, shareReleased, releasedAt)
	}
	if got := rig.available(); got != 12_700 {
		t.Fatalf("放掉一件后可用 = %d，want 12700（另一件的 7300 照旧占着）", got)
	}

	// 重放同一份取消：不二放。
	if again := rig.cancel("P1", "PARCEL_CANCELLATION/CAN-1"); again.FreezeReleasedMinor() != 0 || again.Scopes() != 0 {
		t.Fatalf("重放又放掉 %d", again.FreezeReleasedMinor())
	}
	if got := rig.available(); got != 12_700 {
		t.Fatalf("重放后可用 = %d，want 12700", got)
	}

	// 另一件照常计费：转出它的 7300，整笔各份都离开了，有转出所以是已转出。
	if converted := rig.confirm("charge-p2", "P2", 7_000); converted.FreezeConvertedMinor() != 7_300 {
		t.Fatalf("另一件转出 %d，want 7300", converted.FreezeConvertedMinor())
	}
	if status, converted, shareReleased, _ := rig.freezeRow("ship-1/v1"); status != int(domain.FreezeConverted) || converted != 7_300 || shareReleased != 9_100 {
		t.Fatalf("冻结行 = 状态 %d 转出 %d 放掉 %d，want 已转出 7300 9100", status, converted, shareReleased)
	}
	if got := rig.available(); got != 13_000 {
		t.Fatalf("另一件确认后可用 = %d，want 13000（入账 20000 − 已确认未结 7000）", got)
	}

	// 取消后来被认定不成立，那一件照常计费：份额已不在占用里，不再转；费用完整入账。
	if late := rig.confirm("charge-p1", "P1", 9_000); late.FreezeConvertedMinor() != 0 || !late.Recomputed() {
		t.Fatalf("已放掉的份额又转出 %d", late.FreezeConvertedMinor())
	}
	if got := rig.available(); got != 4_000 {
		t.Fatalf("两件都入账后可用 = %d，want 4000", got)
	}
	var dispositions string
	if err := rig.pool.QueryRow(t.Context(),
		`SELECT string_agg(parcel_id || ':' || disposition || ':' || coalesce(release_basis, charge_id), ',' ORDER BY parcel_id)
		   FROM settlement_accounting.pre_acceptance_control_conversion`).Scan(&dispositions); err != nil ||
		dispositions != "P1:RELEASED:PARCEL_CANCELLATION/CAN-1,P2:CONVERTED:charge-p2" {
		t.Fatalf("转出册 = %q（%v）", dispositions, err)
	}

	// 整份委托的各件都取消：整笔是已释放，释放时刻在；钱都回来。
	only := rig.seedShares("ship-2/v1", map[string]int64{"P3": 3_000})
	if got := rig.hold("ship-2/v1", only); got != domain.FreezeHeld {
		t.Fatalf("第二份冻结 = %s", got)
	}
	if all := rig.cancel("P3", "PARCEL_CANCELLATION/CAN-3"); all.FreezeReleasedMinor() != 3_000 {
		t.Fatalf("整份取消放掉 %d，want 3000", all.FreezeReleasedMinor())
	}
	if status, _, shareReleased, releasedAt := rig.freezeRow("ship-2/v1"); status != int(domain.FreezeReleased) || shareReleased != 3_000 || releasedAt == nil {
		t.Fatalf("整份取消后的冻结行 = 状态 %d 放掉 %d 释放时刻 %v，want 已释放 3000 有", status, shareReleased, releasedAt)
	}
	if got := rig.available(); got != 4_000 {
		t.Fatalf("整份取消后可用 = %d，want 4000", got)
	}

	// 没有占用的包裹：什么也不动。
	if none := rig.cancel("P-UNKNOWN", "PARCEL_CANCELLATION/CAN-9"); none.FreezeReleasedMinor() != 0 || none.Scopes() != 0 {
		t.Fatalf("没有占用的包裹放掉了 %d", none.FreezeReleasedMinor())
	}
}

// Covers: 账期——取消的那一件让出它占的信用额度，暴露账本与冻结账本同代数、另一份实现。
func TestACancelledParcelReleasesItsShareOfTheCreditExposure(t *testing.T) {
	rig := newShareReleaseRig(t)
	if _, err := rig.pool.Exec(t.Context(),
		`INSERT INTO settlement_accounting.credit_standing
			(tenant_id, legal_entity, account_id, currency, limit_minor, overdue, as_of)
		 VALUES ('tenant-receipt', 'le-1', 'acct-1', 'CNY', 0, false, now() - interval '1 day')`); err != nil {
		t.Fatalf("信用状况：%v", err)
	}
	if got := rig.expose("ship-1/v1", "P1", 9_600, 20_000); got != domain.ExposureRecorded {
		t.Fatalf("暴露 = %s", got)
	}
	if got := rig.headroom(20_000); got != 10_400 {
		t.Fatalf("暴露后额度余量 = %d，want 10400", got)
	}
	released := rig.cancel("P1", "PARCEL_CANCELLATION/CAN-1")
	if released.ExposureReleasedMinor() != 9_600 || released.FreezeReleasedMinor() != 0 {
		t.Fatalf("放掉 = 暴露 %d / 冻结 %d，want 9600 / 0", released.ExposureReleasedMinor(), released.FreezeReleasedMinor())
	}
	if got := rig.headroom(20_000); got != 20_000 {
		t.Fatalf("放掉后额度余量 = %d，want 20000", got)
	}
	var status int
	var shareReleased int64
	if err := rig.pool.QueryRow(t.Context(),
		`SELECT status, share_released_minor FROM settlement_accounting.credit_exposure
		  WHERE tenant_id = 'tenant-receipt' AND control_request_id = 'ship-1/v1'`).Scan(&status, &shareReleased); err != nil ||
		status != int(domain.ExposureReleased) || shareReleased != 9_600 {
		t.Fatalf("暴露行 = 状态 %d 放掉 %d（%v），want 已释放 9600", status, shareReleased, err)
	}
}

// Covers: PBC-08——记一份放掉只经框架事务，拿不到事务句柄时答 ErrTransactionRequired，册上不多出一行。
func TestRecordingAShareReleaseRefusesToRunOutsideATransaction(t *testing.T) {
	rig := newShareReleaseRig(t)
	request := mustValue(t, domain.NewControlRequestID, "ship-1/v1")
	if _, err := rig.book.RecordShareRelease(t.Context(), rig.tenant, rig.scope, request, "P1", ports.OccupationFreeze, 100,
		"PARCEL_CANCELLATION/CAN-1", rig.clock.at); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatalf("无事务记放掉：err = %v, want ErrTransactionRequired", err)
	}
	var rows int
	if err := rig.pool.QueryRow(t.Context(),
		`SELECT count(*) FROM settlement_accounting.pre_acceptance_control_conversion`).Scan(&rows); err != nil || rows != 0 {
		t.Fatalf("被拒的记录落了 %d 行（%v）", rows, err)
	}
}
