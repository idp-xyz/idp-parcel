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

func TestLedgerAccountsRefuseToRunOutsideATransaction(t *testing.T) {
	books, err := adapter.NewLedgerAccounts(catalogueDB(t))
	if err != nil {
		t.Fatal(err)
	}
	var none domain.LedgerAccountCode
	code := catalogueRef(t, domain.NewLedgerAccountCode, "6001")
	registration, err := domain.NewLedgerAccountRegistration(code, "主营业务收入", domain.LedgerAccountProfitLoss, domain.BalanceCredit, none, true)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := books.SaveLedgerAccount(t.Context(), registerTenant(t), registration, time.Now()); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatalf("事务外 SaveLedgerAccount 应答 ErrTransactionRequired，实得：%v", err)
	}
	mapping, err := domain.NewChargeCodeLedgerAccount(catalogueRef(t, domain.NewPricingChargeCode, "BASE_FREIGHT"), domain.LedgerSideIncome, code)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := books.SaveChargeCodeLedgerAccount(t.Context(), registerTenant(t), mapping, time.Now()); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatalf("事务外 SaveChargeCodeLedgerAccount 应答 ErrTransactionRequired，实得：%v", err)
	}
}

// Covers: 会计科目按编码排版次——新编码第一版，名称与停用都不变是重放，改名或停用追加一版，读的是最新一版；下级按上级编码数，
// 停用的另数；费用代码每一头按版次换科目，记在科目上的按最新一版数；结算参数读面列出两本册的最新一版。
func TestLedgerAccountsAppendRevisionsAndCountWhatHangsOnThem(t *testing.T) {
	db := catalogueDB(t)
	books, err := adapter.NewLedgerAccounts(db)
	if err != nil {
		t.Fatal(err)
	}
	tenant := registerTenant(t)
	at := time.Date(2026, 12, 18, 9, 0, 0, 0, time.UTC)
	var none domain.LedgerAccountCode
	account := func(code, name string, parent domain.LedgerAccountCode, category domain.LedgerAccountCategory, direction domain.BalanceDirection, active bool, want ports.CatalogueRegistrationEffect) {
		t.Helper()
		registration, err := domain.NewLedgerAccountRegistration(catalogueRef(t, domain.NewLedgerAccountCode, code), name, category, direction, parent, active)
		if err != nil {
			t.Fatal(err)
		}
		if err := db.Transactor().WithinTransaction(t.Context(), func(ctx context.Context) error {
			effect, err := books.SaveLedgerAccount(ctx, tenant, registration, at)
			if err != nil || effect != want {
				return errOrEffect(err, effect, want)
			}
			return nil
		}); err != nil {
			t.Fatalf("登科目 %s：%v", code, err)
		}
	}
	income := catalogueRef(t, domain.NewLedgerAccountCode, "6001")
	account("6001", "主营业务收入", none, domain.LedgerAccountProfitLoss, domain.BalanceCredit, true, ports.CatalogueRegistered)
	account("600101", "运费收入", income, domain.LedgerAccountProfitLoss, domain.BalanceCredit, true, ports.CatalogueRegistered)
	account("600101", "运费收入", income, domain.LedgerAccountProfitLoss, domain.BalanceCredit, true, ports.CatalogueReplay)
	account("600101", "国际运费收入", income, domain.LedgerAccountProfitLoss, domain.BalanceCredit, true, ports.CatalogueRegistered)
	account("6001.02", "附加费收入", income, domain.LedgerAccountProfitLoss, domain.BalanceCredit, true, ports.CatalogueRegistered)
	account("6001.02", "附加费收入", income, domain.LedgerAccountProfitLoss, domain.BalanceCredit, false, ports.CatalogueRegistered)

	// 照着的已不是最新一版的不追加；内容正好一样的照样是重放。
	seeing := func(name string, revision int, want ports.CatalogueRegistrationEffect) {
		t.Helper()
		seen, err := domain.NewSeenRevision(revision)
		if err != nil {
			t.Fatal(err)
		}
		registration, err := domain.NewLedgerAccountRegistration(catalogueRef(t, domain.NewLedgerAccountCode, "600101"), name, domain.LedgerAccountProfitLoss, domain.BalanceCredit, income, true)
		if err != nil {
			t.Fatal(err)
		}
		if err := db.Transactor().WithinTransaction(t.Context(), func(ctx context.Context) error {
			effect, err := books.SaveLedgerAccount(ctx, tenant, registration.Seeing(seen), at)
			if err != nil || effect != want {
				return errOrEffect(err, effect, want)
			}
			return nil
		}); err != nil {
			t.Fatalf("照着第 %d 版登：%v", revision, err)
		}
	}
	seeing("别的名称", 0, ports.CatalogueConflict)
	seeing("别的名称", 1, ports.CatalogueConflict)
	seeing("国际运费收入", 1, ports.CatalogueReplay)

	entry, found, err := books.LedgerAccount(t.Context(), tenant, catalogueRef(t, domain.NewLedgerAccountCode, "600101"))
	if err != nil || !found || entry.Name != "国际运费收入" || entry.Revision != 2 || entry.Parent != "6001" ||
		entry.Category != domain.LedgerAccountProfitLoss || entry.Direction != domain.BalanceCredit || !entry.Active {
		t.Fatalf("读最新一版 = %+v found = %v err = %v", entry, found, err)
	}
	if _, found, _ := books.LedgerAccount(t.Context(), catalogueRef(t, domain.NewTenantID, "tenant-b"), income); found {
		t.Fatal("别的租户读不到这一套科目")
	}
	total, active, err := books.LedgerAccountChildren(t.Context(), tenant, income)
	if err != nil || total != 2 || active != 1 {
		t.Fatalf("下级 total = %d active = %d err = %v", total, active, err)
	}

	mapping := func(account string, want ports.CatalogueRegistrationEffect) {
		t.Helper()
		value, err := domain.NewChargeCodeLedgerAccount(
			catalogueRef(t, domain.NewPricingChargeCode, "BASE_FREIGHT"), domain.LedgerSideIncome, catalogueRef(t, domain.NewLedgerAccountCode, account))
		if err != nil {
			t.Fatal(err)
		}
		if err := db.Transactor().WithinTransaction(t.Context(), func(ctx context.Context) error {
			effect, err := books.SaveChargeCodeLedgerAccount(ctx, tenant, value, at)
			if err != nil || effect != want {
				return errOrEffect(err, effect, want)
			}
			return nil
		}); err != nil {
			t.Fatalf("选科目 %s：%v", account, err)
		}
	}
	onAccount := func(code string) int {
		t.Helper()
		count, err := books.ChargeCodesOnLedgerAccount(t.Context(), tenant, catalogueRef(t, domain.NewLedgerAccountCode, code))
		if err != nil {
			t.Fatal(err)
		}
		return count
	}
	mapping("600101", ports.CatalogueRegistered)
	mapping("600101", ports.CatalogueReplay)
	if onAccount("600101") != 1 {
		t.Fatal("代码记在 600101 上")
	}
	mapping("6001.02", ports.CatalogueRegistered)
	if onAccount("600101") != 0 || onAccount("6001.02") != 1 {
		t.Fatal("改选之后按最新一版数")
	}

	stale, err := domain.NewSeenRevision(1)
	if err != nil {
		t.Fatal(err)
	}
	late, err := domain.NewChargeCodeLedgerAccount(catalogueRef(t, domain.NewPricingChargeCode, "BASE_FREIGHT"), domain.LedgerSideIncome, catalogueRef(t, domain.NewLedgerAccountCode, "600101"))
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Transactor().WithinTransaction(t.Context(), func(ctx context.Context) error {
		effect, err := books.SaveChargeCodeLedgerAccount(ctx, tenant, late.Seeing(stale), at)
		if err != nil || effect != ports.CatalogueConflict {
			return errOrEffect(err, effect, ports.CatalogueConflict)
		}
		return nil
	}); err != nil {
		t.Fatalf("照着旧一版改选：%v", err)
	}

	parameters, err := adapter.NewSettlementParameters(db)
	if err != nil {
		t.Fatal(err)
	}
	rows, err := parameters.ListSettlementParameters(t.Context(), tenant, everyCustomer)
	if err != nil {
		t.Fatal(err)
	}
	accounts, mappings := 0, 0
	for _, row := range rows {
		switch row.Register {
		case "ledger-account":
			accounts++
			if row.Fields["account_code"] == "6001.02" && (row.Fields["active"] != "false" || row.Fields["parent_code"] != "6001") {
				t.Fatalf("读面上的停用与上级 = %v", row.Fields)
			}
		case "charge-code-ledger-account":
			mappings++
			if row.Fields["side"] != "INCOME" || row.Fields["ledger_account"] != "6001.02" || row.Fields["revision"] != "2" {
				t.Fatalf("读面上的代码科目 = %v", row.Fields)
			}
		}
	}
	if accounts != 3 || mappings != 1 {
		t.Fatalf("读面列出科目 %d、代码科目 %d", accounts, mappings)
	}
}
