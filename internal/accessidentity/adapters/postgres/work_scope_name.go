package postgres

import (
	"context"
	"fmt"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
)

var _ accessidentity.WorkScopeNameBook = (*OperatorRegistry)(nil)

// SaveWorkScopeName 登或删一个作业范围的显示名。名称没变就不动那一行，重放不改写「谁登的」。
func (registry *OperatorRegistry) SaveWorkScopeName(
	ctx context.Context,
	tenantID string,
	scope accessidentity.WorkScope,
	name, recordedBy string,
) (accessidentity.WorkScopeNameOutcome, error) {
	const operation = "save work scope name"
	executor, err := registry.db.RequireExecutor(ctx)
	if err != nil {
		return "", fmt.Errorf("%s: %w", operation, err)
	}
	if name == "" {
		if _, err := executor.Exec(ctx,
			`DELETE FROM access_identity.work_scope_name
			  WHERE tenant_id = $1 AND kind = $2 AND reference = $3`,
			tenantID, scope.Kind().String(), scope.Reference()); err != nil {
			return "", fmt.Errorf("%s: %w", operation, err)
		}
		return accessidentity.WorkScopeNameCleared, nil
	}
	if _, err := executor.Exec(ctx,
		`INSERT INTO access_identity.work_scope_name (tenant_id, kind, reference, name, recorded_by)
		 VALUES ($1, $2, $3, $4, $5)
		 ON CONFLICT (tenant_id, kind, reference) DO UPDATE
		    SET name = EXCLUDED.name, recorded_by = EXCLUDED.recorded_by, recorded_at = now()
		  WHERE access_identity.work_scope_name.name IS DISTINCT FROM EXCLUDED.name`,
		tenantID, scope.Kind().String(), scope.Reference(), name, recordedBy); err != nil {
		return "", fmt.Errorf("%s: %w", operation, err)
	}
	return accessidentity.WorkScopeNameRecorded, nil
}

func (registry *OperatorRegistry) ListWorkScopeNames(ctx context.Context, tenantID string) ([]accessidentity.WorkScopeNameRow, error) {
	const operation = "list work scope names"
	querier, err := registry.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", operation, err)
	}
	rows, err := querier.Query(ctx,
		`SELECT kind, reference, name FROM access_identity.work_scope_name
		  WHERE tenant_id = $1
		  ORDER BY kind, reference`, tenantID)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", operation, err)
	}
	defer rows.Close()
	var names []accessidentity.WorkScopeNameRow
	for rows.Next() {
		var kind, reference, name string
		if err := rows.Scan(&kind, &reference, &name); err != nil {
			return nil, fmt.Errorf("%s: %w", operation, err)
		}
		scope, err := accessidentity.NewWorkScope(accessidentity.WorkScopeKind(kind), reference)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", operation, err)
		}
		names = append(names, accessidentity.WorkScopeNameRow{Scope: scope, Name: name})
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("%s: %w", operation, err)
	}
	return names, nil
}
