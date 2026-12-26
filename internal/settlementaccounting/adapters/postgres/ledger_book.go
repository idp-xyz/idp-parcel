package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/ledgerbookjson"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// LedgerBooks 是账套册，一家责任法人一个，按版次追加，读的人取最新一版。
type LedgerBooks struct {
	db *bentopg.DB
}

func NewLedgerBooks(db *bentopg.DB) (*LedgerBooks, error) {
	if db == nil {
		return nil, fmt.Errorf("settlement accounting postgres: db is nil")
	}
	return &LedgerBooks{db: db}, nil
}

var (
	_ ports.LedgerBookRegister = (*LedgerBooks)(nil)
	_ ports.VoucherAccountView = (*LedgerAccounts)(nil)
)

const ledgerBookColumns = `legal_entity_id, revision, document, registered_at`

func scanLedgerBook(row pgx.Row) (ports.LedgerBookRevision, error) {
	var (
		entityName string
		raw        []byte
		found      ports.LedgerBookRevision
	)
	if err := row.Scan(&entityName, &found.Revision, &raw, &found.RegisteredAt); err != nil {
		return ports.LedgerBookRevision{}, err
	}
	entity, err := domain.NewLegalEntityReference(entityName)
	if err != nil {
		return ports.LedgerBookRevision{}, err
	}
	var document ledgerbookjson.Document
	if err := json.Unmarshal(raw, &document); err != nil {
		return ports.LedgerBookRevision{}, fmt.Errorf("ledger book of %s: %w", entityName, err)
	}
	if found.Book, err = document.Book(entity); err != nil {
		return ports.LedgerBookRevision{}, fmt.Errorf("ledger book of %s: %w", entityName, err)
	}
	found.RegisteredAt = found.RegisteredAt.UTC()
	return found, nil
}

func (repository *LedgerBooks) LedgerBook(
	ctx context.Context, tenant domain.TenantID, entity domain.LegalEntityReference,
) (ports.LedgerBookRevision, bool, error) {
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return ports.LedgerBookRevision{}, false, fmt.Errorf("ledger book: %w", err)
	}
	found, err := scanLedgerBook(querier.QueryRow(ctx,
		`SELECT `+ledgerBookColumns+` FROM settlement_accounting.ledger_book_current WHERE tenant_id = $1 AND legal_entity_id = $2`,
		tenant.String(), entity.String()))
	if errors.Is(err, pgx.ErrNoRows) {
		return ports.LedgerBookRevision{}, false, nil
	}
	if err != nil {
		return ports.LedgerBookRevision{}, false, fmt.Errorf("ledger book: %w", err)
	}
	return found, true, nil
}

func (repository *LedgerBooks) ListLedgerBooks(ctx context.Context, tenant domain.TenantID) ([]ports.LedgerBookRevision, error) {
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("list ledger books: %w", err)
	}
	rows, err := querier.Query(ctx,
		`SELECT `+ledgerBookColumns+` FROM settlement_accounting.ledger_book_current WHERE tenant_id = $1 ORDER BY legal_entity_id`,
		tenant.String())
	if err != nil {
		return nil, fmt.Errorf("list ledger books: %w", err)
	}
	defer rows.Close()
	var books []ports.LedgerBookRevision
	for rows.Next() {
		book, err := scanLedgerBook(rows)
		if err != nil {
			return nil, fmt.Errorf("list ledger books: %w", err)
		}
		books = append(books, book)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list ledger books: %w", err)
	}
	return books, nil
}

// SaveLedgerBook 登一版：与最新一版逐格相同是重放，照着的已不是最新一版答冲突，否则追加。与生成凭证同一把锁，改设置与生成排队，一批
// 凭证不会半新半旧，两个人同时改也分得出先后。
func (repository *LedgerBooks) SaveLedgerBook(
	ctx context.Context, tenant domain.TenantID, book domain.LedgerBook, at time.Time,
) (ports.CatalogueRegistrationEffect, error) {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return 0, fmt.Errorf("save ledger book: %w", err)
	}
	if err := lockLedgerBook(ctx, executor, tenant, book.LegalEntity()); err != nil {
		return 0, fmt.Errorf("save ledger book: %w", err)
	}
	raw, err := json.Marshal(ledgerbookjson.From(book))
	if err != nil {
		return 0, fmt.Errorf("save ledger book: %w", err)
	}
	var (
		latest int
		same   bool
	)
	if err := executor.QueryRow(ctx, `
		SELECT COALESCE(max(revision), 0), COALESCE(bool_or(document = $3::jsonb), false)
		  FROM settlement_accounting.ledger_book_current
		 WHERE tenant_id = $1 AND legal_entity_id = $2`,
		tenant.String(), book.LegalEntity().String(), string(raw)).Scan(&latest, &same); err != nil {
		return 0, fmt.Errorf("save ledger book: %w", err)
	}
	if same {
		return ports.CatalogueReplay, nil
	}
	if !book.Seen().Allows(latest) {
		return ports.CatalogueConflict, nil
	}
	if _, err := executor.Exec(ctx, `
		INSERT INTO settlement_accounting.ledger_book (tenant_id, legal_entity_id, revision, document, registered_at)
		VALUES ($1, $2, $3, $4::jsonb, $5)`,
		tenant.String(), book.LegalEntity().String(), latest+1, string(raw), at.UTC()); err != nil {
		return 0, fmt.Errorf("save ledger book: %w", err)
	}
	return ports.CatalogueRegistered, nil
}

// VoucherAccounts 一次读出整本科目与费用代码的科目：一户几百行，凭证合成要逐行分录去查。
func (repository *LedgerAccounts) VoucherAccounts(
	ctx context.Context, tenant domain.TenantID,
) (map[string]domain.VoucherAccount, map[domain.LedgerSide]map[string]string, error) {
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return nil, nil, fmt.Errorf("voucher accounts: %w", err)
	}
	accounts := map[string]domain.VoucherAccount{}
	rows, err := querier.Query(ctx, `
		SELECT account.account_code, account.name, account.category,
		       account.active AND NOT EXISTS (
		           SELECT 1 FROM settlement_accounting.ledger_account AS child
		            WHERE child.tenant_id = account.tenant_id AND child.parent_code = account.account_code)
		  FROM settlement_accounting.ledger_account_current AS account
		 WHERE account.tenant_id = $1`, tenant.String())
	if err != nil {
		return nil, nil, fmt.Errorf("voucher accounts: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var code, category string
		var account domain.VoucherAccount
		if err := rows.Scan(&code, &account.Name, &category, &account.Usable); err != nil {
			return nil, nil, fmt.Errorf("voucher accounts: %w", err)
		}
		account.Category = domain.LedgerAccountCategory(category)
		accounts[code] = account
	}
	if err := rows.Err(); err != nil {
		return nil, nil, fmt.Errorf("voucher accounts: %w", err)
	}
	codes := map[domain.LedgerSide]map[string]string{domain.LedgerSideIncome: {}, domain.LedgerSideCost: {}}
	mapped, err := querier.Query(ctx, `
		SELECT pricing_charge_code, side, ledger_account
		  FROM settlement_accounting.charge_code_ledger_account_current
		 WHERE tenant_id = $1`, tenant.String())
	if err != nil {
		return nil, nil, fmt.Errorf("voucher accounts: %w", err)
	}
	defer mapped.Close()
	for mapped.Next() {
		var code, side, account string
		if err := mapped.Scan(&code, &side, &account); err != nil {
			return nil, nil, fmt.Errorf("voucher accounts: %w", err)
		}
		known, err := domain.LedgerSideFromName(side)
		if err != nil {
			return nil, nil, fmt.Errorf("voucher accounts: %w", err)
		}
		codes[known][code] = account
	}
	if err := mapped.Err(); err != nil {
		return nil, nil, fmt.Errorf("voucher accounts: %w", err)
	}
	return accounts, codes, nil
}
