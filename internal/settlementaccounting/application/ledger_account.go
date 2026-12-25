package application

import (
	"context"
	"fmt"
	"slices"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// LedgerAccountNotRegisteredError 是一笔登记指着的科目（上级科目，或费用代码要记的科目）还不在会计科目里。Error() 就是给登记方
// 看的那一句。
type LedgerAccountNotRegisteredError struct {
	code string
	what string
}

func (err *LedgerAccountNotRegisteredError) Error() string {
	return fmt.Sprintf("%s %s 还不在会计科目里，先登记它", err.what, err.code)
}

// LedgerAccountNotAcceptedError 是科目或费用代码的科目在册上不成立：哪一格、为什么。Error() 就是给登记方看的那一句。
type LedgerAccountNotAcceptedError struct {
	cause string
	field string
}

func (err *LedgerAccountNotAcceptedError) Error() string { return err.cause }

// Field 是不成立的那一格，用登记载荷上的格名。
func (err *LedgerAccountNotAcceptedError) Field() string { return err.field }

// LedgerAccountConflictError 是同一个编码再登时类别、余额方向或上级与已登的不同。这几格登了不改，要换只能另设一个科目。
type LedgerAccountConflictError struct {
	code string
}

func (err *LedgerAccountConflictError) Error() string {
	return fmt.Sprintf("科目 %s 已登记，类别、余额方向和上级科目登了不改；要换就另设一个科目，把费用代码改选过去后停用它", err.code)
}

// StaleRegistrationError 是登记的人照着的那一版已经不是最新：他看过以后别人登过。照登就会盖掉别人刚登的，所以不收。Error() 就是
// 给登记方看的那一句。
type StaleRegistrationError struct {
	cause string
}

func (err *StaleRegistrationError) Error() string { return err.cause }

func staleLedgerAccount(seen domain.SeenRevision, latest ports.LedgerAccountEntry) *StaleRegistrationError {
	now := "「" + latest.Name + "」"
	if !latest.Active {
		now += "，停用着"
	}
	if seen.Unregistered() {
		return &StaleRegistrationError{cause: fmt.Sprintf("%s 刚有人登了，是%s；没有动它", latest.Code, now)}
	}
	return &StaleRegistrationError{cause: fmt.Sprintf("%s 刚有人改过，现在是%s；没有动它，关上再打开，照现在的改", latest.Code, now)}
}

var categoryWords = map[domain.LedgerAccountCategory]string{
	domain.LedgerAccountAsset:      "资产类",
	domain.LedgerAccountLiability:  "负债类",
	domain.LedgerAccountCommon:     "共同类",
	domain.LedgerAccountEquity:     "所有者权益类",
	domain.LedgerAccountCost:       "成本类",
	domain.LedgerAccountProfitLoss: "损益类",
}

// RegisterLedgerAccountHandler 给会计科目登一版。
type RegisterLedgerAccountHandler struct {
	accounts ports.LedgerAccountRegister
	mappings ports.ChargeCodeLedgerAccountRegister
	books    ports.LedgerBookRegister
	clock    ports.Clock
}

func NewRegisterLedgerAccountHandler(
	accounts ports.LedgerAccountRegister,
	mappings ports.ChargeCodeLedgerAccountRegister,
	books ports.LedgerBookRegister,
	clock ports.Clock,
) (*RegisterLedgerAccountHandler, error) {
	if accounts == nil || mappings == nil || books == nil || clock == nil {
		return nil, fmt.Errorf("%w: ledger account register", ErrNilDependency)
	}
	return &RegisterLedgerAccountHandler{accounts: accounts, mappings: mappings, books: books, clock: clock}, nil
}

// RegisterLedgerAccount 判这几条再存：登记的人照着的还是最新一版；上级要已登记、没停用，下级的类别随上级；已登的编码类别、余额方向与上级不变；停用前下级都已
// 停用、也没有费用代码或账套还记在它上面——不然凭证会记到一个财务系统里已不用的科目上。
func (handler *RegisterLedgerAccountHandler) RegisterLedgerAccount(
	ctx context.Context,
	tenant domain.TenantID,
	registration domain.LedgerAccountRegistration,
) (ports.CatalogueRegistrationEffect, error) {
	if tenant.String() == "" {
		return 0, fmt.Errorf("%w: tenant", domain.ErrBlankValue)
	}
	code := registration.Code()
	if parent, found := registration.Parent(); found {
		entry, registered, err := handler.accounts.LedgerAccount(ctx, tenant, parent)
		if err != nil {
			return 0, fmt.Errorf("look up parent ledger account: %w", err)
		}
		if !registered {
			return 0, &LedgerAccountNotRegisteredError{code: parent.String(), what: "上级科目"}
		}
		if !entry.Active {
			return 0, &LedgerAccountNotAcceptedError{cause: fmt.Sprintf("上级科目 %s 已停用，不能再设下级", parent), field: "parentCode"}
		}
		if entry.Category != registration.Category() {
			return 0, &LedgerAccountNotAcceptedError{
				cause: fmt.Sprintf("明细科目的类别要和上级一致：上级 %s 是%s", parent, categoryWords[entry.Category]),
				field: "category",
			}
		}
	}
	existing, registered, err := handler.accounts.LedgerAccount(ctx, tenant, code)
	if err != nil {
		return 0, fmt.Errorf("look up ledger account: %w", err)
	}
	if registered {
		parent, _ := registration.Parent()
		if !registration.Seen().Allows(existing.Revision) && (existing.Name != registration.Name() || existing.Active != registration.Active()) {
			return 0, staleLedgerAccount(registration.Seen(), existing)
		}
		if existing.Category != registration.Category() || existing.Direction != registration.Direction() || existing.Parent != parent.String() {
			return 0, &LedgerAccountConflictError{code: code.String()}
		}
	}
	if !registration.Active() && (!registered || existing.Active) {
		if !registered {
			return 0, &LedgerAccountNotAcceptedError{cause: "新科目不能一登就停用", field: "inactive"}
		}
		_, activeChildren, err := handler.accounts.LedgerAccountChildren(ctx, tenant, code)
		if err != nil {
			return 0, fmt.Errorf("count ledger account children: %w", err)
		}
		if activeChildren > 0 {
			return 0, &LedgerAccountNotAcceptedError{cause: fmt.Sprintf("科目 %s 还有 %d 个下级没停用，先停用下级", code, activeChildren), field: "inactive"}
		}
		mapped, err := handler.mappings.ChargeCodesOnLedgerAccount(ctx, tenant, code)
		if err != nil {
			return 0, fmt.Errorf("count charge codes on ledger account: %w", err)
		}
		if mapped > 0 {
			return 0, &LedgerAccountNotAcceptedError{
				cause: fmt.Sprintf("还有 %d 处费用代码的科目选的是 %s，先到「费用代码」页改选别的科目再停用", mapped, code),
				field: "inactive",
			}
		}
		books, err := handler.books.ListLedgerBooks(ctx, tenant)
		if err != nil {
			return 0, fmt.Errorf("list ledger books: %w", err)
		}
		for _, book := range books {
			if slices.Contains(book.Book.Accounts(), code.String()) {
				return 0, &LedgerAccountNotAcceptedError{
					cause: fmt.Sprintf("%s 的账套还选着 %s，先到「账套设置」页改选别的科目再停用", book.Book.LegalEntity(), code),
					field: "inactive",
				}
			}
		}
	}
	effect, err := handler.accounts.SaveLedgerAccount(ctx, tenant, registration, handler.clock.Now())
	if err != nil || effect != ports.CatalogueConflict {
		return effect, err
	}
	latest, _, err := handler.accounts.LedgerAccount(ctx, tenant, code)
	if err != nil {
		return 0, fmt.Errorf("look up ledger account registered meanwhile: %w", err)
	}
	return 0, staleLedgerAccount(registration.Seen(), latest)
}

// RegisterChargeCodeLedgerAccountHandler 给费用代码的一头选科目。
type RegisterChargeCodeLedgerAccountHandler struct {
	mappings     ports.ChargeCodeLedgerAccountRegister
	accounts     ports.LedgerAccountRegister
	pricingCodes ports.PricingChargeCodeCatalogue
	clock        ports.Clock
}

func NewRegisterChargeCodeLedgerAccountHandler(
	mappings ports.ChargeCodeLedgerAccountRegister,
	accounts ports.LedgerAccountRegister,
	pricingCodes ports.PricingChargeCodeCatalogue,
	clock ports.Clock,
) (*RegisterChargeCodeLedgerAccountHandler, error) {
	if mappings == nil || accounts == nil || pricingCodes == nil || clock == nil {
		return nil, fmt.Errorf("%w: charge code ledger account register", ErrNilDependency)
	}
	return &RegisterChargeCodeLedgerAccountHandler{mappings: mappings, accounts: accounts, pricingCodes: pricingCodes, clock: clock}, nil
}

// RegisterChargeCodeLedgerAccount 判这几条再存：代码在计价费用代码目录里；科目已登记、没停用、是末级（凭证只记末级科目）；
// 科目的类别与余额方向合这一头（见 LedgerSide.AcceptsLedgerAccount）；登记的人照着的还是最新一版。
func (handler *RegisterChargeCodeLedgerAccountHandler) RegisterChargeCodeLedgerAccount(
	ctx context.Context,
	tenant domain.TenantID,
	mapping domain.ChargeCodeLedgerAccount,
) (ports.CatalogueRegistrationEffect, error) {
	if tenant.String() == "" {
		return 0, fmt.Errorf("%w: tenant", domain.ErrBlankValue)
	}
	found, err := handler.pricingCodes.PricingChargeCodeCatalogued(ctx, tenant, mapping.ChargeCode())
	if err != nil {
		return 0, fmt.Errorf("look up pricing charge code catalogue: %w", err)
	}
	if !found {
		return 0, &PricingChargeCodeNotCataloguedError{code: mapping.ChargeCode().String()}
	}
	account := mapping.Account()
	entry, registered, err := handler.accounts.LedgerAccount(ctx, tenant, account)
	if err != nil {
		return 0, fmt.Errorf("look up ledger account: %w", err)
	}
	if !registered {
		return 0, &LedgerAccountNotRegisteredError{code: account.String(), what: "科目"}
	}
	if !entry.Active {
		return 0, &LedgerAccountNotAcceptedError{cause: fmt.Sprintf("科目 %s 已停用", account), field: "ledgerAccount"}
	}
	children, _, err := handler.accounts.LedgerAccountChildren(ctx, tenant, account)
	if err != nil {
		return 0, fmt.Errorf("count ledger account children: %w", err)
	}
	if children > 0 {
		return 0, &LedgerAccountNotAcceptedError{cause: fmt.Sprintf("科目 %s 下面还有明细，只能选末级科目", account), field: "ledgerAccount"}
	}
	if accepted, cause := mapping.Side().AcceptsLedgerAccount(entry.Category, entry.Direction); !accepted {
		return 0, &LedgerAccountNotAcceptedError{cause: cause, field: "ledgerAccount"}
	}
	effect, err := handler.mappings.SaveChargeCodeLedgerAccount(ctx, tenant, mapping, handler.clock.Now())
	if err == nil && effect == ports.CatalogueConflict {
		return 0, &StaleRegistrationError{cause: "它的科目刚有人改选过，没有动它；关上再打开，看看现在记在哪"}
	}
	return effect, err
}
