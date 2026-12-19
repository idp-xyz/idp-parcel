package domain_test

import (
	"errors"
	"testing"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

func ledgerCode(t *testing.T, value string) domain.LedgerAccountCode {
	t.Helper()
	code, err := domain.NewLedgerAccountCode(value)
	if err != nil {
		t.Fatal(err)
	}
	return code
}

// Covers: 一级科目 4 位数字；明细科目是上级编码接 1 到 4 位数字，用友类的 600101 与金蝶类的 6001.01 都收；不以上级开头、
// 一级不是 4 位、名称超 40 字的不收。
func TestALedgerAccountCodeFollowsItsParent(t *testing.T) {
	var none domain.LedgerAccountCode
	accept := func(code, parent string) {
		t.Helper()
		parentCode := none
		if parent != "" {
			parentCode = ledgerCode(t, parent)
		}
		if _, err := domain.NewLedgerAccountRegistration(ledgerCode(t, code), "运费收入", domain.LedgerAccountProfitLoss, domain.BalanceCredit, parentCode, true); err != nil {
			t.Fatalf("%s（上级 %q）该收：%v", code, parent, err)
		}
	}
	refuse := func(code, parent string) {
		t.Helper()
		parentCode := none
		if parent != "" {
			parentCode = ledgerCode(t, parent)
		}
		if _, err := domain.NewLedgerAccountRegistration(ledgerCode(t, code), "运费收入", domain.LedgerAccountProfitLoss, domain.BalanceCredit, parentCode, true); !errors.Is(err, domain.ErrInvalidLedgerAccount) {
			t.Fatalf("%s（上级 %q）该拒，err = %v", code, parent, err)
		}
	}
	accept("6001", "")
	accept("600101", "6001")
	accept("6001.01", "6001")
	accept("60010101", "600101")
	refuse("600", "")
	refuse("60011", "")
	refuse("640101", "6001")
	refuse("6001", "6001")
	refuse("6001-01", "6001")
	if _, err := domain.NewLedgerAccountRegistration(ledgerCode(t, "6001"), string(make([]rune, 41)), domain.LedgerAccountProfitLoss, domain.BalanceCredit, none, true); err == nil {
		t.Fatal("名称超 40 字该拒")
	}
	if _, err := domain.NewLedgerAccountRegistration(ledgerCode(t, "6001"), "主营业务收入", "REVENUE", domain.BalanceCredit, none, true); !errors.Is(err, domain.ErrInvalidLedgerAccount) {
		t.Fatalf("类别不在准则的分类里该拒，err = %v", err)
	}
}

// Covers: 收入一头不记借方损益与成本类科目，成本一头不记贷方损益科目；往来科目两头都收（代收代付），所有者权益两头都不收。
func TestEachSideOfAChargeCodeTakesOnlyMatchingAccounts(t *testing.T) {
	cases := []struct {
		side      domain.LedgerSide
		category  domain.LedgerAccountCategory
		direction domain.BalanceDirection
		accepted  bool
	}{
		{domain.LedgerSideIncome, domain.LedgerAccountProfitLoss, domain.BalanceCredit, true},
		{domain.LedgerSideIncome, domain.LedgerAccountProfitLoss, domain.BalanceDebit, false},
		{domain.LedgerSideIncome, domain.LedgerAccountCost, domain.BalanceDebit, false},
		{domain.LedgerSideIncome, domain.LedgerAccountLiability, domain.BalanceCredit, true},
		{domain.LedgerSideCost, domain.LedgerAccountProfitLoss, domain.BalanceDebit, true},
		{domain.LedgerSideCost, domain.LedgerAccountCost, domain.BalanceDebit, true},
		{domain.LedgerSideCost, domain.LedgerAccountProfitLoss, domain.BalanceCredit, false},
		{domain.LedgerSideCost, domain.LedgerAccountAsset, domain.BalanceDebit, true},
		{domain.LedgerSideCost, domain.LedgerAccountEquity, domain.BalanceCredit, false},
		{domain.LedgerSideIncome, domain.LedgerAccountEquity, domain.BalanceCredit, false},
	}
	for _, c := range cases {
		accepted, cause := c.side.AcceptsLedgerAccount(c.category, c.direction)
		if accepted != c.accepted || (!accepted && cause == "") {
			t.Fatalf("%s 记 %s/%s：accepted = %v cause = %q", c.side, c.category, c.direction, accepted, cause)
		}
	}
}
