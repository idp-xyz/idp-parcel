package postgres_test

import (
	"context"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// Covers: 已确认合计与按账重加同值——确认、调整、费用改动与删除逐步对；预估与应付不计；推进余额之后变动都并进合计、读出来的数不变，
// 整笔回滚时合计与变动都退回原样。
func TestTheConfirmedTotalAlwaysEqualsTheBooksAddedUpAgain(t *testing.T) {
	db, pool := receiptPostingDB(t)
	ctx := t.Context()
	seedCustomerReceiptScope(t, pool)
	postings, tenant, scope := mustReceiptPostings(t, db), receiptTenant(t), receiptScope(t)
	seeded := func() int64 {
		t.Helper()
		var minor int64
		if err := pool.QueryRow(ctx, `
			SELECT (COALESCE(SUM(c.settlement_minor + COALESCE((
			           SELECT SUM(CASE a.direction WHEN 'DEBIT' THEN a.settlement_minor ELSE -a.settlement_minor END)
			             FROM settlement_accounting.charge_adjustment AS a
			            WHERE a.tenant_id = c.tenant_id AND a.charge_id = c.charge_id), 0)), 0))::bigint
			  FROM settlement_accounting.customer_charge AS c
			 WHERE c.tenant_id = $1 AND c.stage = 'CONFIRMED' AND c.charge_direction = 'RECEIVABLE'
			   AND c.responsible_entity = $2 AND c.settlement_account_id = $3 AND c.settlement_currency = $4`,
			tenant.String(), scope.LegalEntity().String(), scope.Account().String(), scope.Currency().String()).Scan(&minor); err != nil {
			t.Fatal(err)
		}
		return minor
	}
	check := func(step string, want int64) {
		t.Helper()
		nets, err := postings.CustomerDirectionNets(ctx, tenant, scope)
		if err != nil || nets.Confirmed != want || seeded() != want {
			t.Fatalf("%s：合计 %d、按账重加 %d、err %v，want %d", step, nets.Confirmed, seeded(), err, want)
		}
	}
	charge := func(id, stage, direction string, minor int64) {
		t.Helper()
		mustExec(t, pool, ctx, `INSERT INTO settlement_accounting.customer_charge
			(tenant_id, charge_id, fee_item, evaluation_ref, original_currency, original_minor, settlement_currency, settlement_minor,
			 stage, confirmation_basis, formed_at, confirmed_at, recorded_at, responsible_entity, counterparty_ref, charge_direction,
			 settlement_account_id, contract_basis, primary_charging_scope, source_fact_ref)
			SELECT 'tenant-receipt', $1, 'BASE_FREIGHT', 'eval-1', 'CNY', $4, 'CNY', $4, $2,
			       CASE WHEN confirmed THEN 'basis-1' END, now(), CASE WHEN confirmed THEN now() END, now(),
			       CASE WHEN confirmed THEN 'le-1' END, CASE WHEN confirmed THEN 'shipper-1' END, CASE WHEN confirmed THEN $3 END,
			       CASE WHEN confirmed THEN 'acct-1' END, CASE WHEN confirmed THEN 'contract-1' END,
			       CASE WHEN confirmed THEN 'scope-1' END, CASE WHEN confirmed THEN 'fact-1' END
			  FROM (SELECT $2 = 'CONFIRMED' AS confirmed) AS staged`, id, stage, direction, minor)
	}
	adjust := func(id, chargeID, direction string, minor int64) {
		t.Helper()
		mustExec(t, pool, ctx, `INSERT INTO settlement_accounting.charge_adjustment
			(tenant_id, adjustment_id, charge_id, kind, direction, authorization_ref, original_currency, original_minor,
			 settlement_currency, settlement_minor, formed_at, recorded_at)
			VALUES ('tenant-receipt', $1, $2, 'COMMERCIAL_CONCESSION', $3, 'SYN-AUTH', 'CNY', $4, 'CNY', $4, now(), now())`, id, chargeID, direction, minor)
	}
	advance := func(rollback bool) {
		t.Helper()
		err := db.Transactor().WithinTransaction(ctx, func(txCtx context.Context) error {
			if err := postings.LockOperationalBalanceScope(txCtx, tenant, scope); err != nil {
				return err
			}
			if _, err := postings.AdvanceOperationalBalance(txCtx, tenant, scope, 0, 0, time.Now()); err != nil {
				return err
			}
			if rollback {
				return context.Canceled
			}
			return nil
		})
		if err != nil && !rollback {
			t.Fatal(err)
		}
	}
	pending := func() (count int) {
		t.Helper()
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM settlement_accounting.customer_confirmed_entry`).Scan(&count); err != nil {
			t.Fatal(err)
		}
		return count
	}

	base := seeded()
	charge("total-1", "CONFIRMED", "RECEIVABLE", 1000)
	charge("total-2", "ESTIMATED", "RECEIVABLE", 700)
	charge("total-3", "CONFIRMED", "PAYABLE", 300)
	check("只计已确认的应收", base+1000)
	adjust("adj-1", "total-1", "CREDIT", 400)
	adjust("adj-2", "total-1", "DEBIT", 50)
	check("调整计入", base+650)
	advance(true)
	if pending() == 0 {
		t.Fatal("回滚之后变动不该少")
	}
	check("推进回滚", base+650)
	advance(false)
	if left := pending(); left != 0 {
		t.Fatalf("推进之后还有 %d 笔没并", left)
	}
	check("并进合计", base+650)
	mustExec(t, pool, ctx, `UPDATE settlement_accounting.customer_charge SET attribution_date = '2026-11-30' WHERE charge_id = 'total-1'`)
	if pending() != 0 {
		t.Fatal("补归属日不改合计，不该记变动")
	}
	mustExec(t, pool, ctx, `UPDATE settlement_accounting.customer_charge SET settlement_minor = 1200, original_minor = 1200 WHERE charge_id = 'total-1'`)
	check("费用改动", base+850)
	mustExec(t, pool, ctx, `DELETE FROM settlement_accounting.charge_adjustment WHERE adjustment_id = 'adj-1'`)
	check("删调整", base+1250)
	advance(false)
	check("再并一次", base+1250)
	other, err := domain.NewSettlementScope(scope.LegalEntity(), scope.Account(), mustAccountRef(t, domain.NewCurrencyCode, "EUR"))
	if err != nil {
		t.Fatal(err)
	}
	if nets, err := postings.CustomerDirectionNets(ctx, tenant, other); err != nil || nets.Confirmed != 0 {
		t.Fatalf("别的币种 = %d err = %v", nets.Confirmed, err)
	}
}
