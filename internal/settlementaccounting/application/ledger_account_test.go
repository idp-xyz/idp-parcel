package application_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// ledgerBooksDouble 同时替会计科目册与费用代码的科目册：accounts 是此刻的科目，onAccount 是记在各科目上的代码头数。
type ledgerBooksDouble struct {
	accounts     map[string]ports.LedgerAccountEntry
	onAccount    map[string]int
	savedAccount []domain.LedgerAccountRegistration
	savedMapping []domain.ChargeCodeLedgerAccount
	// meanwhile 是判过之后、存之前别人登的那一版。
	meanwhile *ports.LedgerAccountEntry
}

func (books *ledgerBooksDouble) LedgerAccount(_ context.Context, _ domain.TenantID, code domain.LedgerAccountCode) (ports.LedgerAccountEntry, bool, error) {
	entry, found := books.accounts[code.String()]
	return entry, found, nil
}

func (books *ledgerBooksDouble) LedgerAccountChildren(_ context.Context, _ domain.TenantID, code domain.LedgerAccountCode) (int, int, error) {
	total, active := 0, 0
	for _, entry := range books.accounts {
		if entry.Parent == code.String() {
			total++
			if entry.Active {
				active++
			}
		}
	}
	return total, active, nil
}

func (books *ledgerBooksDouble) SaveLedgerAccount(_ context.Context, _ domain.TenantID, registration domain.LedgerAccountRegistration, _ time.Time) (ports.CatalogueRegistrationEffect, error) {
	if books.meanwhile != nil {
		books.accounts[registration.Code().String()] = *books.meanwhile
	}
	latest := books.accounts[registration.Code().String()]
	if latest.Revision > 0 && latest.Name == registration.Name() && latest.Active == registration.Active() {
		return ports.CatalogueReplay, nil
	}
	if !registration.Seen().Allows(latest.Revision) {
		return ports.CatalogueConflict, nil
	}
	books.savedAccount = append(books.savedAccount, registration)
	return ports.CatalogueRegistered, nil
}

func (books *ledgerBooksDouble) SaveChargeCodeLedgerAccount(_ context.Context, _ domain.TenantID, mapping domain.ChargeCodeLedgerAccount, _ time.Time) (ports.CatalogueRegistrationEffect, error) {
	if !mapping.Seen().Allows(1) {
		return ports.CatalogueConflict, nil
	}
	books.savedMapping = append(books.savedMapping, mapping)
	return ports.CatalogueRegistered, nil
}

func (books *ledgerBooksDouble) ChargeCodesOnLedgerAccount(_ context.Context, _ domain.TenantID, code domain.LedgerAccountCode) (int, error) {
	return books.onAccount[code.String()], nil
}

func syntheticLedgerBooks() *ledgerBooksDouble {
	return &ledgerBooksDouble{
		accounts: map[string]ports.LedgerAccountEntry{
			"6001":   {Code: "6001", Category: domain.LedgerAccountProfitLoss, Direction: domain.BalanceCredit, Active: true},
			"600101": {Code: "600101", Parent: "6001", Category: domain.LedgerAccountProfitLoss, Direction: domain.BalanceCredit, Active: true},
			"6401":   {Code: "6401", Category: domain.LedgerAccountProfitLoss, Direction: domain.BalanceDebit, Active: true},
			"640101": {Code: "640101", Parent: "6401", Category: domain.LedgerAccountProfitLoss, Direction: domain.BalanceDebit, Active: true},
			"2241":   {Code: "2241", Category: domain.LedgerAccountLiability, Direction: domain.BalanceCredit, Active: false},
		},
		onAccount: map[string]int{"600101": 2},
	}
}

var ledgerAt = time.Date(2026, 12, 18, 9, 0, 0, 0, time.UTC)

func ledgerRegistration(t *testing.T, code, parent string, category domain.LedgerAccountCategory, direction domain.BalanceDirection, active bool) domain.LedgerAccountRegistration {
	t.Helper()
	var parentCode domain.LedgerAccountCode
	if parent != "" {
		parentCode = mustAccountValue(t, domain.NewLedgerAccountCode, parent)
	}
	registration, err := domain.NewLedgerAccountRegistration(mustAccountValue(t, domain.NewLedgerAccountCode, code), "合成科目", category, direction, parentCode, active)
	if err != nil {
		t.Fatal(err)
	}
	return registration
}

// Covers: 会计科目登记——上级要已登记、没停用，下级类别随上级；已登的编码类别、余额方向与上级不改；停用前下级都已停用、没有代码
// 记在它上面；一一判过才碰册。
func TestRegisteringALedgerAccountKeepsTheChartConsistent(t *testing.T) {
	tenant := mustAccountValue(t, domain.NewTenantID, "SYN-T1")
	refusedWith := func(t *testing.T, err error, field string) {
		t.Helper()
		var refused *application.LedgerAccountNotAcceptedError
		if !errors.As(err, &refused) || refused.Field() != field {
			t.Fatalf("想要 %s 一格不收，得到 %v", field, err)
		}
	}
	run := func(registration domain.LedgerAccountRegistration) (*ledgerBooksDouble, error) {
		books := syntheticLedgerBooks()
		handler, err := application.NewRegisterLedgerAccountHandler(books, books, &ledgerBookDouble{}, fixedClock{at: ledgerAt})
		if err != nil {
			t.Fatal(err)
		}
		_, err = handler.RegisterLedgerAccount(t.Context(), tenant, registration)
		return books, err
	}

	books, err := run(ledgerRegistration(t, "600102", "6001", domain.LedgerAccountProfitLoss, domain.BalanceCredit, true))
	if err != nil || len(books.savedAccount) != 1 {
		t.Fatalf("新明细 err = %v 存 %d", err, len(books.savedAccount))
	}
	var missing *application.LedgerAccountNotRegisteredError
	if books, err = run(ledgerRegistration(t, "660301", "6603", domain.LedgerAccountProfitLoss, domain.BalanceDebit, true)); !errors.As(err, &missing) || len(books.savedAccount) != 0 {
		t.Fatalf("上级没登 err = %v", err)
	}
	_, err = run(ledgerRegistration(t, "224101", "2241", domain.LedgerAccountLiability, domain.BalanceCredit, true))
	refusedWith(t, err, "parentCode")
	_, err = run(ledgerRegistration(t, "600102", "6001", domain.LedgerAccountAsset, domain.BalanceCredit, true))
	refusedWith(t, err, "category")
	var conflict *application.LedgerAccountConflictError
	if _, err = run(ledgerRegistration(t, "6401", "", domain.LedgerAccountProfitLoss, domain.BalanceCredit, true)); !errors.As(err, &conflict) {
		t.Fatalf("改余额方向该冲突，err = %v", err)
	}
	_, err = run(ledgerRegistration(t, "6001", "", domain.LedgerAccountProfitLoss, domain.BalanceCredit, false))
	refusedWith(t, err, "inactive")
	_, err = run(ledgerRegistration(t, "600101", "6001", domain.LedgerAccountProfitLoss, domain.BalanceCredit, false))
	refusedWith(t, err, "inactive")
	if books, err = run(ledgerRegistration(t, "640101", "6401", domain.LedgerAccountProfitLoss, domain.BalanceDebit, false)); err != nil || len(books.savedAccount) != 1 {
		t.Fatalf("没有下级、没有代码记在上面的科目该能停用，err = %v", err)
	}
	_, err = run(ledgerRegistration(t, "1122", "", domain.LedgerAccountAsset, domain.BalanceDebit, false))
	refusedWith(t, err, "inactive")
}

// Covers: 费用代码选科目——代码在计价目录里、科目已登记、没停用、是末级、合这一头的类别与方向，一一判过才碰册。
func TestAChargeCodeTakesOnlyACataloguedLeafAccountOfItsSide(t *testing.T) {
	tenant := mustAccountValue(t, domain.NewTenantID, "SYN-T1")
	run := func(code string, side domain.LedgerSide, account string) (*ledgerBooksDouble, error) {
		books := syntheticLedgerBooks()
		handler, err := application.NewRegisterChargeCodeLedgerAccountHandler(books, books, cataloguedPricingCodes{"BASE_FREIGHT"}, fixedClock{at: ledgerAt})
		if err != nil {
			t.Fatal(err)
		}
		mapping, err := domain.NewChargeCodeLedgerAccount(
			mustAccountValue(t, domain.NewPricingChargeCode, code), side, mustAccountValue(t, domain.NewLedgerAccountCode, account))
		if err != nil {
			t.Fatal(err)
		}
		_, err = handler.RegisterChargeCodeLedgerAccount(t.Context(), tenant, mapping)
		return books, err
	}
	if books, err := run("BASE_FREIGHT", domain.LedgerSideIncome, "600101"); err != nil || len(books.savedMapping) != 1 {
		t.Fatalf("收入记运费收入 err = %v", err)
	}
	if books, err := run("BASE_FREIGHT", domain.LedgerSideCost, "640101"); err != nil || len(books.savedMapping) != 1 {
		t.Fatalf("成本记运费成本 err = %v", err)
	}
	var uncatalogued *application.PricingChargeCodeNotCataloguedError
	if _, err := run("BASE_FRIEGHT", domain.LedgerSideIncome, "600101"); !errors.As(err, &uncatalogued) {
		t.Fatalf("代码不在目录 err = %v", err)
	}
	var missing *application.LedgerAccountNotRegisteredError
	if _, err := run("BASE_FREIGHT", domain.LedgerSideIncome, "600199"); !errors.As(err, &missing) {
		t.Fatalf("科目没登 err = %v", err)
	}
	for _, c := range []struct {
		side    domain.LedgerSide
		account string
	}{{domain.LedgerSideIncome, "2241"}, {domain.LedgerSideIncome, "6001"}, {domain.LedgerSideIncome, "640101"}, {domain.LedgerSideCost, "600101"}} {
		var refused *application.LedgerAccountNotAcceptedError
		books, err := run("BASE_FREIGHT", c.side, c.account)
		if !errors.As(err, &refused) || refused.Field() != "ledgerAccount" || len(books.savedMapping) != 0 {
			t.Fatalf("%s 记 %s 该拒，err = %v", c.side, c.account, err)
		}
	}
}

// Covers: 两个人同时改同一行——照着的不是最新一版就不收，说清现在是什么，不改名也不停用；内容正好一样的照重放走；判过之后才被
// 别人抢先的，存的时候照样拦下。没说照着哪一版的（批量导入）不核。
func TestALateRegistrationDoesNotOverwriteWhatSomeoneJustRegistered(t *testing.T) {
	tenant := mustAccountValue(t, domain.NewTenantID, "SYN-T1")
	theirs := ports.LedgerAccountEntry{Code: "640102", Name: "别人的科目", Parent: "6401", Category: domain.LedgerAccountProfitLoss, Direction: domain.BalanceDebit, Active: true, Revision: 2}
	seeing := func(revision int) domain.SeenRevision {
		seen, err := domain.NewSeenRevision(revision)
		if err != nil {
			t.Fatal(err)
		}
		return seen
	}
	mine := ledgerRegistration(t, "640102", "6401", domain.LedgerAccountProfitLoss, domain.BalanceDebit, true)
	for _, c := range []struct {
		name      string
		seen      domain.SeenRevision
		meanwhile bool
		want      string
	}{
		{name: "以为册上还没有", seen: seeing(0), want: "640102 刚有人登了，是「别人的科目」；没有动它"},
		{name: "照着旧一版改", seen: seeing(1), want: "640102 刚有人改过，现在是「别人的科目」；没有动它，关上再打开，照现在的改"},
		{name: "判过之后被抢先", seen: seeing(0), meanwhile: true, want: "640102 刚有人登了，是「别人的科目」；没有动它"},
		{name: "照着最新一版", seen: seeing(2)},
		{name: "没说照着哪一版"},
	} {
		t.Run(c.name, func(t *testing.T) {
			books := syntheticLedgerBooks()
			entry := theirs
			if c.meanwhile {
				books.meanwhile = &entry
			} else {
				books.accounts["640102"] = entry
			}
			handler, err := application.NewRegisterLedgerAccountHandler(books, books, &ledgerBookDouble{}, fixedClock{at: ledgerAt})
			if err != nil {
				t.Fatal(err)
			}
			_, err = handler.RegisterLedgerAccount(t.Context(), tenant, mine.Seeing(c.seen))
			var stale *application.StaleRegistrationError
			if c.want == "" {
				if err != nil || len(books.savedAccount) != 1 {
					t.Fatalf("该登上，err = %v", err)
				}
				return
			}
			if !errors.As(err, &stale) || stale.Error() != c.want || len(books.savedAccount) != 0 {
				t.Fatalf("该拦下，err = %v", err)
			}
		})
	}
	t.Run("内容一样的不算抢", func(t *testing.T) {
		books := syntheticLedgerBooks()
		same := theirs
		same.Name = mine.Name()
		books.accounts["640102"] = same
		handler, err := application.NewRegisterLedgerAccountHandler(books, books, &ledgerBookDouble{}, fixedClock{at: ledgerAt})
		if err != nil {
			t.Fatal(err)
		}
		if effect, err := handler.RegisterLedgerAccount(t.Context(), tenant, mine.Seeing(seeing(1))); err != nil || effect != ports.CatalogueReplay {
			t.Fatalf("该是重放，effect = %v err = %v", effect, err)
		}
	})
	t.Run("费用代码的科目刚被改选走", func(t *testing.T) {
		books := syntheticLedgerBooks()
		handler, err := application.NewRegisterChargeCodeLedgerAccountHandler(books, books, cataloguedPricingCodes{"BASE_FREIGHT"}, fixedClock{at: ledgerAt})
		if err != nil {
			t.Fatal(err)
		}
		mapping, err := domain.NewChargeCodeLedgerAccount(mustAccountValue(t, domain.NewPricingChargeCode, "BASE_FREIGHT"), domain.LedgerSideIncome, mustAccountValue(t, domain.NewLedgerAccountCode, "600101"))
		if err != nil {
			t.Fatal(err)
		}
		var stale *application.StaleRegistrationError
		if _, err := handler.RegisterChargeCodeLedgerAccount(t.Context(), tenant, mapping.Seeing(seeing(0))); !errors.As(err, &stale) || len(books.savedMapping) != 0 {
			t.Fatalf("该拦下，err = %v", err)
		}
		if _, err := handler.RegisterChargeCodeLedgerAccount(t.Context(), tenant, mapping.Seeing(seeing(1))); err != nil || len(books.savedMapping) != 1 {
			t.Fatalf("照着最新一版的该登上，err = %v", err)
		}
	})
}
