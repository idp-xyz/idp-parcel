package application

import (
	"context"
	"fmt"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// RegisterLedgerBookHandler 给一家责任法人的账套登一版设置。
type RegisterLedgerBookHandler struct {
	books    ports.LedgerBookRegister
	accounts ports.VoucherAccountView
	batches  ports.VoucherBatchStore
	feeItems ports.FeeItemCatalogue
	clock    ports.Clock
}

func NewRegisterLedgerBookHandler(
	books ports.LedgerBookRegister, accounts ports.VoucherAccountView, batches ports.VoucherBatchStore, feeItems ports.FeeItemCatalogue, clock ports.Clock,
) (*RegisterLedgerBookHandler, error) {
	if books == nil || accounts == nil || batches == nil || feeItems == nil || clock == nil {
		return nil, fmt.Errorf("%w: ledger book register", ErrNilDependency)
	}
	return &RegisterLedgerBookHandler{books: books, accounts: accounts, batches: batches, feeItems: feeItems, clock: clock}, nil
}

// RegisterLedgerBook 判这几条再存：选到的科目都在册、在用、是末级，类别合它的用途；成本科目的费用项目在目录里；出过凭证之后不换
// 本位币——换了，同一个科目上前后两种币加在一起，财务系统那边对不上。用途没选科目的不拦：先登一半、预览时按缺口补是正常的做法。
// 账套整份登，登记的人照着的已不是最新一版时不收：照登会把别人刚改的那几格一起改回去。
func (handler *RegisterLedgerBookHandler) RegisterLedgerBook(
	ctx context.Context, tenant domain.TenantID, book domain.LedgerBook,
) (ports.CatalogueRegistrationEffect, error) {
	if tenant.String() == "" || book.LegalEntity().String() == "" {
		return 0, fmt.Errorf("%w: ledger book scope", domain.ErrBlankValue)
	}
	accounts, _, err := handler.accounts.VoucherAccounts(ctx, tenant)
	if err != nil {
		return 0, fmt.Errorf("look up ledger accounts: %w", err)
	}
	usable := func(code, field string) (domain.VoucherAccount, error) {
		account, registered := accounts[code]
		if !registered {
			return domain.VoucherAccount{}, &LedgerAccountNotRegisteredError{code: code, what: "科目"}
		}
		if !account.Usable {
			return domain.VoucherAccount{}, &LedgerAccountNotAcceptedError{cause: fmt.Sprintf("科目 %s 已停用，或下面还有明细，要选在用的末级科目", code), field: field}
		}
		return account, nil
	}
	spec := book.Spec()
	for _, posting := range spec.Postings {
		account, err := usable(posting.Account, "postings")
		if err != nil {
			return 0, err
		}
		if accepted, cause := posting.Role.AcceptsLedgerAccount(account.Category); !accepted {
			return 0, &LedgerAccountNotAcceptedError{cause: fmt.Sprintf("科目 %s %s：%s", posting.Account, account.Name, cause), field: "postings"}
		}
	}
	for _, cost := range spec.FeeItemCosts {
		account, err := usable(cost.Account, "feeItemCosts")
		if err != nil {
			return 0, err
		}
		if account.Category == domain.LedgerAccountEquity {
			return 0, &LedgerAccountNotAcceptedError{cause: fmt.Sprintf("科目 %s 是所有者权益类，不能作成本科目", cost.Account), field: "feeItemCosts"}
		}
		feeItem, err := domain.NewFeeItemReference(cost.FeeItem)
		if err != nil {
			return 0, fmt.Errorf("fee item: %w", err)
		}
		if err := requireCatalogued(ctx, handler.feeItems, tenant, feeItem); err != nil {
			return 0, err
		}
	}
	existing, registered, err := handler.books.LedgerBook(ctx, tenant, book.LegalEntity())
	if err != nil {
		return 0, fmt.Errorf("look up ledger book: %w", err)
	}
	if registered && existing.Book.Currency() != book.Currency() {
		vouched, err := handler.batches.HasVouchers(ctx, tenant, book.LegalEntity())
		if err != nil {
			return 0, fmt.Errorf("look up vouchers: %w", err)
		}
		if vouched {
			return 0, &LedgerAccountNotAcceptedError{
				cause: fmt.Sprintf("这个账套已经用 %s 出过凭证，本位币不能再换", existing.Book.Currency()), field: "bookCurrency",
			}
		}
	}
	effect, err := handler.books.SaveLedgerBook(ctx, tenant, book, handler.clock.Now())
	if err != nil || effect != ports.CatalogueConflict {
		return effect, err
	}
	if book.Seen().Unregistered() {
		return 0, &StaleRegistrationError{cause: "这家公司的账套刚有人设好了；没有动它，关上再打开看看"}
	}
	return 0, &StaleRegistrationError{cause: "这家公司的账套刚有人改过；没有动它，关上再打开，照现在的改"}
}
