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

// FeeItems 是费用项目目录，按（租户、编码）排版次，读的人取最新一版。
type FeeItems struct {
	db *bentopg.DB
}

func NewFeeItems(db *bentopg.DB) (*FeeItems, error) {
	if db == nil {
		return nil, fmt.Errorf("settlement accounting postgres: db is nil")
	}
	return &FeeItems{db: db}, nil
}

var (
	_ ports.FeeItemRegister      = (*FeeItems)(nil)
	_ ports.FeeItemCatalogue     = (*FeeItems)(nil)
	_ ports.FeeItemCatalogueRead = (*FeeItems)(nil)
)

// SaveFeeItem 登一版。两拍并发追加同一版次，后到者撞主键，回滚到保存点后按提交后的目录再判一次：赢家与这一份同名就是重放。照着的
// 已不是最新一版的答冲突，不追加。
func (repository *FeeItems) SaveFeeItem(
	ctx context.Context,
	tenant domain.TenantID,
	registration domain.FeeItemRegistration,
	at time.Time,
) (ports.CatalogueRegistrationEffect, error) {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return 0, fmt.Errorf("save fee item: %w", err)
	}
	for attempt := 0; attempt < 2; attempt++ {
		effect, retry, err := repository.saveOnce(ctx, executor, tenant, registration, at)
		if err != nil {
			return 0, fmt.Errorf("save fee item: %w", err)
		}
		if !retry {
			return effect, nil
		}
	}
	return 0, fmt.Errorf("save fee item: concurrent revisions of %s kept colliding", registration.FeeItem())
}

func (repository *FeeItems) saveOnce(
	ctx context.Context,
	executor bentopg.Executor,
	tenant domain.TenantID,
	registration domain.FeeItemRegistration,
	at time.Time,
) (ports.CatalogueRegistrationEffect, bool, error) {
	var (
		latestRevision int
		latestName     *string
	)
	err := executor.QueryRow(ctx, `
		SELECT revision, name
		  FROM settlement_accounting.fee_item
		 WHERE tenant_id = $1 AND fee_item = $2
		 ORDER BY revision DESC LIMIT 1`,
		tenant.String(), registration.FeeItem().String()).Scan(&latestRevision, &latestName)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return 0, false, err
	}
	if latestName != nil && *latestName == registration.Name().String() {
		return ports.CatalogueReplay, false, nil
	}
	if !registration.Seen().Allows(latestRevision) {
		return ports.CatalogueConflict, false, nil
	}
	if _, err := executor.Exec(ctx, "SAVEPOINT fee_item"); err != nil {
		return 0, false, err
	}
	_, err = executor.Exec(ctx, `
		INSERT INTO settlement_accounting.fee_item (tenant_id, fee_item, revision, name, registered_at)
		VALUES ($1, $2, $3, $4, $5)`,
		tenant.String(), registration.FeeItem().String(), latestRevision+1, registration.Name().String(), at.UTC())
	if err == nil {
		return ports.CatalogueRegistered, false, nil
	}
	if !uniqueViolation(err) {
		return 0, false, err
	}
	if _, err := executor.Exec(ctx, "ROLLBACK TO SAVEPOINT fee_item"); err != nil {
		return 0, false, err
	}
	return 0, true, nil
}

func (repository *FeeItems) FeeItemCatalogued(ctx context.Context, tenant domain.TenantID, feeItem domain.FeeItemReference) (bool, error) {
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return false, fmt.Errorf("fee item catalogued: %w", err)
	}
	var found bool
	if err := querier.QueryRow(ctx, `
		SELECT EXISTS (SELECT 1 FROM settlement_accounting.fee_item WHERE tenant_id = $1 AND fee_item = $2)`,
		tenant.String(), feeItem.String()).Scan(&found); err != nil {
		return false, fmt.Errorf("fee item catalogued: %w", err)
	}
	return found, nil
}

func (repository *FeeItems) ListFeeItems(ctx context.Context, tenant domain.TenantID) ([]ports.FeeItemEntry, error) {
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("list fee items: %w", err)
	}
	rows, err := querier.Query(ctx, `
		SELECT fee_item, COALESCE(name, ''), revision, registered_at
		  FROM settlement_accounting.fee_item_current
		 WHERE tenant_id = $1
		 ORDER BY fee_item`, tenant.String())
	if err != nil {
		return nil, fmt.Errorf("list fee items: %w", err)
	}
	defer rows.Close()
	entries := []ports.FeeItemEntry{}
	for rows.Next() {
		var entry ports.FeeItemEntry
		if err := rows.Scan(&entry.FeeItem, &entry.Name, &entry.Revision, &entry.RegisteredAt); err != nil {
			return nil, fmt.Errorf("list fee items: %w", err)
		}
		entry.RegisteredAt = entry.RegisteredAt.UTC()
		entries = append(entries, entry)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list fee items: %w", err)
	}
	return entries, nil
}
