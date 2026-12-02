package postgres_test

import (
	"context"
	"errors"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	adapter "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// 本文件对真实 PostgreSQL 16 证承运商调整成本的册：整行往返、撞键不覆盖、撤下只落一次且在有审核应付依着它时不落、
// 按包裹查看、租户隔离、无事务拒；以及按件直接成本的选料认得它。

var costAdjustmentRegisteredAt = time.Date(2026, 12, 2, 9, 0, 0, 0, time.UTC)

func costAdjustment(t *testing.T, name, parcel string, amount int64) domain.SupplierCostAdjustment {
	t.Helper()
	must := func(err error) {
		if err != nil {
			t.Fatal(err)
		}
	}
	var spec domain.SupplierCostAdjustmentSpec
	var err error
	spec.Version, err = domain.NewSupplierCostVersionID(domain.SupplierCostAdjustmentVersionPrefix + name)
	must(err)
	spec.Supplier, err = domain.NewSupplierPartyReference("SYN-PARTY-CARRIER")
	must(err)
	spec.Parcel, err = domain.NewParcelReference(parcel)
	must(err)
	spec.FeeItem, err = domain.NewFeeItemReference("SYN-FEE-RESIDENTIAL")
	must(err)
	spec.Currency, err = domain.NewCurrencyCode("USD")
	must(err)
	spec.Kind, spec.AmountMinor = domain.SurchargeAdjustment, amount
	spec.Basis, spec.Original, spec.EnteredBy = "residential delivery surcharge", "SYN-CARRIER-NOTICE-1", "OPERATOR/SYN-CLERK"
	spec.RegisteredAt = costAdjustmentRegisteredAt
	adjustment, err := domain.RegisterSupplierCostAdjustment(spec)
	must(err)
	return adjustment
}

// Covers: 调整成本的册——登下的一笔整行读回；同一标识再登不覆盖；撤下写原因、撤的人与时刻，只落一次；有审核应付依着它
// 时撤不下；按包裹查看从新到旧、不带包裹即全部；别的租户读不到。
func TestASupplierCostAdjustmentRoundTripsAndIsWithdrawnOnceUnlessAPayableReliesOnIt(t *testing.T) {
	payables, _, transactor, pool := newPayableStores(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema("bento"))
	if err != nil {
		t.Fatal(err)
	}
	store, err := adapter.NewSupplierCostAdjustments(db)
	if err != nil {
		t.Fatal(err)
	}
	tenant, _ := domain.NewTenantID("tenant-1")
	other, _ := domain.NewTenantID("tenant-2")
	ctx := t.Context()
	insert := func(adjustment domain.SupplierCostAdjustment) bool {
		t.Helper()
		var inserted bool
		if err := db.Transactor().WithinTransaction(ctx, func(txCtx context.Context) error {
			var err error
			inserted, err = store.InsertSupplierCostAdjustment(txCtx, tenant, adjustment)
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return inserted
	}
	withdraw := func(adjustment domain.SupplierCostAdjustment) ports.SupplierCostAdjustmentWithdrawOutcome {
		t.Helper()
		var outcome ports.SupplierCostAdjustmentWithdrawOutcome
		if err := db.Transactor().WithinTransaction(ctx, func(txCtx context.Context) error {
			var err error
			outcome, err = store.WithdrawSupplierCostAdjustment(txCtx, tenant, adjustment)
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return outcome
	}

	first := costAdjustment(t, "SYN-ADJ-1", "SYN-PARCEL-1", 550)
	if !insert(first) {
		t.Fatal("第一笔没插进去")
	}
	if insert(costAdjustment(t, "SYN-ADJ-1", "SYN-PARCEL-1", 999)) {
		t.Fatal("同一标识再登却插进去了")
	}
	found, exists, err := store.FindSupplierCostAdjustment(ctx, tenant, first.Version())
	if err != nil || !exists || !found.SameRegistration(first) || !found.RegisteredAt().Equal(costAdjustmentRegisteredAt) || found.EnteredBy() != "OPERATOR/SYN-CLERK" {
		t.Fatalf("读回：exists = %v %+v %v", exists, found, err)
	}
	if _, exists, _ := store.FindSupplierCostAdjustment(ctx, other, first.Version()); exists {
		t.Fatal("别的租户读到了这笔调整成本")
	}

	withdrawn, err := found.Withdraw("SYN-WRONG-PARCEL", "OPERATOR/SYN-CLERK", costAdjustmentRegisteredAt.Add(time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	if outcome := withdraw(withdrawn); outcome != ports.SupplierCostAdjustmentWithdrawn {
		t.Fatalf("撤下 = %d", outcome)
	}
	if outcome := withdraw(withdrawn); outcome != ports.SupplierCostAdjustmentNotWithdrawable {
		t.Fatalf("撤第二次 = %d，want 不可撤", outcome)
	}
	reread, _, _ := store.FindSupplierCostAdjustment(ctx, tenant, first.Version())
	withdrawal, has := reread.Withdrawal()
	if !has || withdrawal.Reason != "SYN-WRONG-PARCEL" || withdrawal.WithdrawnBy != "OPERATOR/SYN-CLERK" || !withdrawal.WithdrawnAt.Equal(costAdjustmentRegisteredAt.Add(time.Hour)) {
		t.Fatalf("撤下读回 = %+v（has = %v）", withdrawal, has)
	}

	// 一笔审核应付依着第二笔调整成本：它的 expected_version 指着这一版。
	second := costAdjustment(t, "SYN-ADJ-2", "SYN-PARCEL-2", 300)
	if !insert(second) {
		t.Fatal("第二笔没插进去")
	}
	mustSavePayable(t, transactor, ctx, payables, payableRecord(t, "tenant-1", "payable-1", "claim-1", "L1", "digest-1"))
	if _, err := pool.Exec(ctx, `UPDATE settlement_accounting.audited_payable SET expected_version = $1 WHERE tenant_id = 'tenant-1' AND payable_id = 'payable-1'`,
		second.Version().String()); err != nil {
		t.Fatal(err)
	}
	if relied, err := store.HasPayableOnSupplierCostAdjustment(ctx, tenant, second.Version()); err != nil || !relied {
		t.Fatalf("应付依着它：%v %v", relied, err)
	}
	secondWithdrawn, _ := second.Withdraw("SYN-WRONG-AMOUNT", "OPERATOR/SYN-CLERK", costAdjustmentRegisteredAt.Add(time.Hour))
	if outcome := withdraw(secondWithdrawn); outcome != ports.SupplierCostAdjustmentNotWithdrawable {
		t.Fatalf("有应付依着它却撤下了：%d", outcome)
	}

	all, err := store.ListSupplierCostAdjustments(ctx, tenant, "", 10)
	if err != nil || len(all) != 2 {
		t.Fatalf("全部 = %d 笔 %v", len(all), err)
	}
	byParcel, err := store.ListSupplierCostAdjustments(ctx, tenant, "SYN-PARCEL-2", 10)
	if err != nil || len(byParcel) != 1 || byParcel[0].Version() != second.Version() {
		t.Fatalf("按包裹 = %d 笔 %v", len(byParcel), err)
	}

	// 按件直接成本的选料：没撤下的调整成本进预期成本一侧，撤下的不进；依着调整成本的应付进应付一侧，并能从应付找回包裹。
	facts, err := adapter.NewParcelDirectFacts(db)
	if err != nil {
		t.Fatal(err)
	}
	parcelTwo, _ := domain.NewParcelReference("SYN-PARCEL-2")
	parcelOne, _ := domain.NewParcelReference("SYN-PARCEL-1")
	selected, err := facts.LoadParcelDirectFacts(ctx, tenant, parcelTwo)
	if err != nil {
		t.Fatal(err)
	}
	if len(selected.ExpectedCosts) != 1 || selected.ExpectedCosts[0].Source != "ADJ/SYN-ADJ-2" || selected.ExpectedCosts[0].AmountMinor != 300 ||
		selected.ExpectedCosts[0].Currency != "USD" || len(selected.Payables) != 1 || selected.Payables[0].Source != "payable-1" || selected.NonUniqueSupplier {
		t.Fatalf("第二件的选料 = %+v", selected)
	}
	if gone, err := facts.LoadParcelDirectFacts(ctx, tenant, parcelOne); err != nil || len(gone.ExpectedCosts) != 0 {
		t.Fatalf("撤下的调整成本仍在第一件的选料里：%+v %v", gone.ExpectedCosts, err)
	}
	payableID, _ := domain.NewPayableID("payable-1")
	if parcels, err := facts.ParcelsOfPayable(ctx, tenant, payableID); err != nil || len(parcels) != 1 || parcels[0] != parcelTwo {
		t.Fatalf("从应付找回包裹 = %v %v", parcels, err)
	}
}

func TestSupplierCostAdjustmentWritesRefuseToRunOutsideATransaction(t *testing.T) {
	_, _, _, pool := newPayableStores(t)
	db, err := bentopg.NewDB(pool, bentopg.WithSchema("bento"))
	if err != nil {
		t.Fatal(err)
	}
	store, err := adapter.NewSupplierCostAdjustments(db)
	if err != nil {
		t.Fatal(err)
	}
	tenant, _ := domain.NewTenantID("tenant-1")
	adjustment := costAdjustment(t, "SYN-ADJ-1", "SYN-PARCEL-1", 550)
	if _, err := store.InsertSupplierCostAdjustment(t.Context(), tenant, adjustment); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务登记应返回 ErrTransactionRequired，实得：%v", err)
	}
	withdrawn, _ := adjustment.Withdraw("SYN-REASON", "OPERATOR/SYN-CLERK", costAdjustmentRegisteredAt)
	if _, err := store.WithdrawSupplierCostAdjustment(t.Context(), tenant, withdrawn); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务撤下应返回 ErrTransactionRequired，实得：%v", err)
	}
}
