package postgres_test

import (
	"context"
	"errors"
	"sort"
	"sync"
	"testing"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// 本文件对真实 PostgreSQL 证「同一版预期成本上，各张账单通过的金额合起来不超过它」：应付册按（租户，预期成本版本）求和，
// 两张账单并发凭同一版通过时只成一笔。证据只记 `S`。

// Covers: dox/contexts/settlement-accounting.md「供应商账单与审核」——凭一版预期成本已经形成的审核应付按租户与版本求和；
// 别的租户、别的版本不算在内；这一问只在事务里答。
func TestPayablesOnOneExpectedCostAreSummedPerTenantAndVersion(t *testing.T) {
	payables, _, transactor, _ := newPayableStores(t)
	ctx := t.Context()
	mustSavePayable(t, transactor, ctx, payables, payableRecord(t, "tenant-1", "payable-1", "claim-1", "L1", "digest-1"))
	mustSavePayable(t, transactor, ctx, payables, payableRecord(t, "tenant-1", "payable-2", "claim-2", "L1", "digest-2"))
	mustSavePayable(t, transactor, ctx, payables, payableRecord(t, "tenant-2", "payable-3", "claim-3", "L1", "digest-3"))

	sums := map[string]int64{}
	if err := transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		for name, asked := range map[string][2]string{
			"same tenant and version": {"tenant-1", "cost-v1"},
			"another tenant":          {"tenant-2", "cost-v1"},
			"another version":         {"tenant-1", "cost-v9"},
		} {
			passed, err := payables.PassedOnExpectedCost(txCtx, saTenant(t, asked[0]), saValue(t, domain.NewSupplierCostVersionID, asked[1]))
			if err != nil {
				return err
			}
			sums[name] = passed
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if sums["same tenant and version"] != 2000 || sums["another tenant"] != 1000 || sums["another version"] != 0 {
		t.Fatalf("各问的和 = %v", sums)
	}
	if _, err := payables.PassedOnExpectedCost(ctx, saTenant(t, "tenant-1"), saValue(t, domain.NewSupplierCostVersionID, "cost-v1")); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务求和应返回 ErrTransactionRequired，实得：%v", err)
	}
}

// Covers: 两张账单各有一行点名同一版预期成本（1000）：先后审核，先到的形成应付，后到的答预期成本已用尽、带那一版的金额与
// 已通过的金额，不形成应付、不取号；并发审核同样只成一笔；那一版还有余额时另一张账单能通过余下的那一段，多一分都不行。
func TestOneExpectedCostIsNotPassedTwiceAcrossBills(t *testing.T) {
	stack := newNumberingStack(t)
	registerShanghaiNumbering(t, stack)
	for claim, cost := range map[string]string{
		"claim-1": "cost-shared", "claim-2": "cost-shared",
		"claim-3": "cost-raced", "claim-4": "cost-raced",
		"claim-5": "cost-split", "claim-6": "cost-split",
	} {
		mustSaveBill(t, stack.db.Transactor(), t.Context(), stack.receptions, billRecordOnCost(t, "tenant-1", claim, "v1", "digest-"+claim, cost))
	}

	if outcome, _ := stack.audit(t, rangedAudit(t, "claim-1", "L1", "first", domain.AuditPassed, 0, 1000, "", "")); outcome != "PAYABLE_FORMED" {
		t.Fatalf("先到的那张 = %s", outcome)
	}
	outcome, refused := stack.audit(t, rangedAudit(t, "claim-2", "L1", "second", domain.AuditPassed, 0, 1000, "", ""))
	expected, passed := refused.ExpectedCostAmounts()
	if outcome != "EXPECTED_COST_EXCEEDED" || expected != 1000 || passed != 1000 {
		t.Fatalf("后到的那张 = %s（那一版 %d，已通过 %d）", outcome, expected, passed)
	}
	if outcome, _ := stack.audit(t, rangedAudit(t, "claim-2", "L1", "second-rejected", domain.AuditRejected, 0, 1000, "SYN-BILLED-TWICE", "")); outcome != "REJECTION_RECORDED" {
		t.Fatalf("后到的那张改拒绝 = %s", outcome)
	}

	outcomes := make([]string, 2)
	var wait sync.WaitGroup
	for index, command := range []application.AuditBillLineCommand{
		rangedAudit(t, "claim-3", "L1", "race-a", domain.AuditPassed, 0, 1000, "", ""),
		rangedAudit(t, "claim-4", "L1", "race-b", domain.AuditPassed, 0, 1000, "", ""),
	} {
		wait.Add(1)
		go func() {
			defer wait.Done()
			outcomes[index], _ = stack.audit(t, command)
		}()
	}
	wait.Wait()
	sort.Strings(outcomes)
	if outcomes[0] != "EXPECTED_COST_EXCEEDED" || outcomes[1] != "PAYABLE_FORMED" {
		t.Fatalf("并发凭同一版通过 = %v", outcomes)
	}

	if outcome, _ := stack.audit(t, rangedAudit(t, "claim-5", "L1", "part-a", domain.AuditPassed, 0, 600, "", "")); outcome != "PAYABLE_FORMED" {
		t.Fatalf("先通过 600 = %s", outcome)
	}
	if outcome, _ := stack.audit(t, rangedAudit(t, "claim-6", "L1", "part-over", domain.AuditPassed, 0, 401, "", "")); outcome != "EXPECTED_COST_EXCEEDED" {
		t.Fatalf("另一张再通过 401 = %s", outcome)
	}
	if outcome, _ := stack.audit(t, rangedAudit(t, "claim-6", "L1", "part-b", domain.AuditPassed, 0, 400, "", "")); outcome != "PAYABLE_FORMED" {
		t.Fatalf("另一张通过余下的 400 = %s", outcome)
	}

	for cost, want := range map[string]int{"cost-shared": 1000, "cost-raced": 1000, "cost-split": 1000} {
		if total := countRows(t, stack, `SELECT COALESCE(sum(amount_minor), 0)::int FROM settlement_accounting.audited_payable WHERE expected_version = '`+cost+`'`); total != want {
			t.Fatalf("%s 上的应付合计 %d，want %d", cost, total, want)
		}
	}
	if numbered := countRows(t, stack, `SELECT count(*) FROM settlement_accounting.audited_payable WHERE document_number IS NOT NULL`); numbered != 4 {
		t.Fatalf("取了号的应付 %d 份，want 4（被挡下的不取号）", numbered)
	}
}
