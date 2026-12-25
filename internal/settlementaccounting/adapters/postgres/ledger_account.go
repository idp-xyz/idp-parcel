package postgres

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// LedgerAccounts 是会计科目册与费用代码的科目册，两本都按键排版次，读的人取最新一版。放在一处，是因为停用科目要数记在它上面的
// 费用代码，选科目要看它有没有下级，两边互相读。
type LedgerAccounts struct {
	db *bentopg.DB
}

func NewLedgerAccounts(db *bentopg.DB) (*LedgerAccounts, error) {
	if db == nil {
		return nil, fmt.Errorf("settlement accounting postgres: db is nil")
	}
	return &LedgerAccounts{db: db}, nil
}

var (
	_ ports.LedgerAccountRegister           = (*LedgerAccounts)(nil)
	_ ports.ChargeCodeLedgerAccountRegister = (*LedgerAccounts)(nil)
)

func (repository *LedgerAccounts) LedgerAccount(ctx context.Context, tenant domain.TenantID, code domain.LedgerAccountCode) (ports.LedgerAccountEntry, bool, error) {
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return ports.LedgerAccountEntry{}, false, fmt.Errorf("ledger account: %w", err)
	}
	var (
		entry               ports.LedgerAccountEntry
		category, direction string
		parent              *string
	)
	err = querier.QueryRow(ctx, `
		SELECT account_code, name, category, balance_direction, parent_code, active, revision, registered_at
		  FROM settlement_accounting.ledger_account_current
		 WHERE tenant_id = $1 AND account_code = $2`,
		tenant.String(), code.String()).Scan(&entry.Code, &entry.Name, &category, &direction, &parent, &entry.Active, &entry.Revision, &entry.RegisteredAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return ports.LedgerAccountEntry{}, false, nil
	}
	if err != nil {
		return ports.LedgerAccountEntry{}, false, fmt.Errorf("ledger account: %w", err)
	}
	entry.Category = domain.LedgerAccountCategory(category)
	entry.Direction = domain.BalanceDirection(direction)
	if parent != nil {
		entry.Parent = *parent
	}
	entry.RegisteredAt = entry.RegisteredAt.UTC()
	return entry, true, nil
}

func (repository *LedgerAccounts) LedgerAccountChildren(ctx context.Context, tenant domain.TenantID, code domain.LedgerAccountCode) (int, int, error) {
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return 0, 0, fmt.Errorf("ledger account children: %w", err)
	}
	var total, active int
	if err := querier.QueryRow(ctx, `
		SELECT count(*), count(*) FILTER (WHERE active)
		  FROM settlement_accounting.ledger_account_current
		 WHERE tenant_id = $1 AND parent_code = $2`,
		tenant.String(), code.String()).Scan(&total, &active); err != nil {
		return 0, 0, fmt.Errorf("ledger account children: %w", err)
	}
	return total, active, nil
}

// SaveLedgerAccount 登一版：与最新一版名称、停用都相同是重放，否则追加一版。两拍并发追加同一版次，后到者撞主键，回滚到保存点后
// 按提交后的册再判一次。照着的已不是最新一版的答冲突，不追加。
func (repository *LedgerAccounts) SaveLedgerAccount(
	ctx context.Context,
	tenant domain.TenantID,
	registration domain.LedgerAccountRegistration,
	at time.Time,
) (ports.CatalogueRegistrationEffect, error) {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return 0, fmt.Errorf("save ledger account: %w", err)
	}
	var parent *string
	if code, found := registration.Parent(); found {
		value := code.String()
		parent = &value
	}
	for attempt := 0; attempt < 2; attempt++ {
		var (
			latestRevision int
			latestName     string
			latestActive   bool
		)
		err := executor.QueryRow(ctx, `
			SELECT revision, name, active
			  FROM settlement_accounting.ledger_account
			 WHERE tenant_id = $1 AND account_code = $2
			 ORDER BY revision DESC LIMIT 1`,
			tenant.String(), registration.Code().String()).Scan(&latestRevision, &latestName, &latestActive)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return 0, fmt.Errorf("save ledger account: %w", err)
		}
		if latestRevision > 0 && latestName == registration.Name() && latestActive == registration.Active() {
			return ports.CatalogueReplay, nil
		}
		if !registration.Seen().Allows(latestRevision) {
			return ports.CatalogueConflict, nil
		}
		if _, err := executor.Exec(ctx, "SAVEPOINT ledger_account"); err != nil {
			return 0, fmt.Errorf("save ledger account: %w", err)
		}
		_, err = executor.Exec(ctx, `
			INSERT INTO settlement_accounting.ledger_account
			       (tenant_id, account_code, revision, name, category, balance_direction, parent_code, active, registered_at)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
			tenant.String(), registration.Code().String(), latestRevision+1, registration.Name(),
			string(registration.Category()), string(registration.Direction()), parent, registration.Active(), at.UTC())
		if err == nil {
			return ports.CatalogueRegistered, nil
		}
		if !uniqueViolation(err) {
			return 0, fmt.Errorf("save ledger account: %w", err)
		}
		if _, err := executor.Exec(ctx, "ROLLBACK TO SAVEPOINT ledger_account"); err != nil {
			return 0, fmt.Errorf("save ledger account: %w", err)
		}
	}
	return 0, fmt.Errorf("save ledger account: concurrent revisions of %s kept colliding", registration.Code())
}

// SaveChargeCodeLedgerAccount 给一个代码的一头登一版：与最新一版同科目是重放，否则追加一版。并发与照着的版次同上。
func (repository *LedgerAccounts) SaveChargeCodeLedgerAccount(
	ctx context.Context,
	tenant domain.TenantID,
	mapping domain.ChargeCodeLedgerAccount,
	at time.Time,
) (ports.CatalogueRegistrationEffect, error) {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return 0, fmt.Errorf("save charge code ledger account: %w", err)
	}
	for attempt := 0; attempt < 2; attempt++ {
		var (
			latestRevision int
			latestAccount  string
		)
		err := executor.QueryRow(ctx, `
			SELECT revision, ledger_account
			  FROM settlement_accounting.charge_code_ledger_account
			 WHERE tenant_id = $1 AND pricing_charge_code = $2 AND side = $3
			 ORDER BY revision DESC LIMIT 1`,
			tenant.String(), mapping.ChargeCode().String(), string(mapping.Side())).Scan(&latestRevision, &latestAccount)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return 0, fmt.Errorf("save charge code ledger account: %w", err)
		}
		if latestRevision > 0 && latestAccount == mapping.Account().String() {
			return ports.CatalogueReplay, nil
		}
		if !mapping.Seen().Allows(latestRevision) {
			return ports.CatalogueConflict, nil
		}
		if _, err := executor.Exec(ctx, "SAVEPOINT charge_code_ledger_account"); err != nil {
			return 0, fmt.Errorf("save charge code ledger account: %w", err)
		}
		_, err = executor.Exec(ctx, `
			INSERT INTO settlement_accounting.charge_code_ledger_account
			       (tenant_id, pricing_charge_code, side, revision, ledger_account, registered_at)
			VALUES ($1, $2, $3, $4, $5, $6)`,
			tenant.String(), mapping.ChargeCode().String(), string(mapping.Side()), latestRevision+1, mapping.Account().String(), at.UTC())
		if err == nil {
			return ports.CatalogueRegistered, nil
		}
		if !uniqueViolation(err) {
			return 0, fmt.Errorf("save charge code ledger account: %w", err)
		}
		if _, err := executor.Exec(ctx, "ROLLBACK TO SAVEPOINT charge_code_ledger_account"); err != nil {
			return 0, fmt.Errorf("save charge code ledger account: %w", err)
		}
	}
	return 0, fmt.Errorf("save charge code ledger account: concurrent revisions of %s kept colliding", mapping.ChargeCode())
}

func (repository *LedgerAccounts) ChargeCodesOnLedgerAccount(ctx context.Context, tenant domain.TenantID, code domain.LedgerAccountCode) (int, error) {
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return 0, fmt.Errorf("charge codes on ledger account: %w", err)
	}
	var count int
	if err := querier.QueryRow(ctx, `
		SELECT count(*) FROM settlement_accounting.charge_code_ledger_account_current
		 WHERE tenant_id = $1 AND ledger_account = $2`,
		tenant.String(), code.String()).Scan(&count); err != nil {
		return 0, fmt.Errorf("charge codes on ledger account: %w", err)
	}
	return count, nil
}
