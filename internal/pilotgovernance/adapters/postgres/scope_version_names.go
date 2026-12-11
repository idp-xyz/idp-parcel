package postgres

import (
	"context"
	"fmt"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/pilotgovernance/domain"
)

// ScopeVersionNames 是范围版本的名称表（domain.ScopeVersionName）。一个范围一行，后写的盖前写的。
type ScopeVersionNames struct {
	db *bentopg.DB
}

func NewScopeVersionNames(db *bentopg.DB) (*ScopeVersionNames, error) {
	if db == nil {
		return nil, fmt.Errorf("pilot governance postgres: db is nil")
	}
	return &ScopeVersionNames{db: db}, nil
}

// Put 给一个范围起名或改名。调用方开事务。
func (repository *ScopeVersionNames) Put(ctx context.Context, name domain.ScopeVersionName) error {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return fmt.Errorf("name scope version: %w", err)
	}
	if _, err := executor.Exec(ctx, `INSERT INTO pilot_governance.scope_version_name (scope, name, note, named_by, named_at)
		VALUES ($1, $2, $3, $4, $5)
		ON CONFLICT (scope) DO UPDATE SET name = EXCLUDED.name, note = EXCLUDED.note,
			named_by = EXCLUDED.named_by, named_at = EXCLUDED.named_at`,
		name.Scope, name.Name, name.Note, name.NamedBy, name.NamedAt.UTC()); err != nil {
		return fmt.Errorf("name scope version: %w", err)
	}
	return nil
}

// List 交回全部名称，按范围引用排。范围版本是人一个个定下来的，不会多到要翻页；limit 只防意外。
func (repository *ScopeVersionNames) List(ctx context.Context, limit int) ([]domain.ScopeVersionName, error) {
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("list scope version names: %w", err)
	}
	rows, err := querier.Query(ctx, `SELECT scope, name, note, named_by, named_at
		FROM pilot_governance.scope_version_name ORDER BY scope LIMIT $1`, limit)
	if err != nil {
		return nil, fmt.Errorf("list scope version names: %w", err)
	}
	defer rows.Close()
	var names []domain.ScopeVersionName
	for rows.Next() {
		var name domain.ScopeVersionName
		if err := rows.Scan(&name.Scope, &name.Name, &name.Note, &name.NamedBy, &name.NamedAt); err != nil {
			return nil, fmt.Errorf("list scope version names: %w", err)
		}
		names = append(names, name)
	}
	return names, rows.Err()
}
