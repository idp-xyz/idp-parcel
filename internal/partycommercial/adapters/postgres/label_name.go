package postgres

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
)

// 服务产品名称与范围叫法。名称是这一版给人看的标签：录在发布稿里的随发布登上，没录的事后补登，两条路写同一册；
// 范围叫法是那串范围字的名册。同内容再写是重放，换叫法不覆盖。

func (catalogue *OperationsCatalogue) ListScopeNames(ctx context.Context, tenant domain.TenantID) ([]ports.CommercialScopeName, error) {
	querier, err := catalogue.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("list scope names: %w", err)
	}
	rows, err := querier.Query(ctx,
		`SELECT scope_ref, name
		   FROM party_commercial.commercial_scope_name
		  WHERE tenant_id = $1
		  ORDER BY scope_ref`,
		tenant.String(),
	)
	if err != nil {
		return nil, fmt.Errorf("list scope names: %w", err)
	}
	defer rows.Close()
	names := []ports.CommercialScopeName{}
	for rows.Next() {
		var name ports.CommercialScopeName
		if err := rows.Scan(&name.Scope, &name.Name); err != nil {
			return nil, fmt.Errorf("list scope names: %w", err)
		}
		names = append(names, name)
	}
	return names, rows.Err()
}

// 两个写口与本包其余写口同一条纪律：只在调用方的事务里跑，无事务被 RequireExecutor 拒——插入与「撞上同键时读回已有叫法」
// 要看同一份快照，事务边界由组合根给。
func (catalogue *OperationsCatalogue) SaveScopeName(ctx context.Context, tenant domain.TenantID, scope, name, registrant string) (ports.LabelSaveOutcome, error) {
	executor, err := catalogue.db.RequireExecutor(ctx)
	if err != nil {
		return "", fmt.Errorf("save scope name: %w", err)
	}
	outcome, err := insertLabel(ctx, executor,
		`INSERT INTO party_commercial.commercial_scope_name (tenant_id, scope_ref, name,registered_by)
		 VALUES ($1, $2, $3,$4) ON CONFLICT DO NOTHING`,
		`SELECT name FROM party_commercial.commercial_scope_name WHERE tenant_id = $1 AND scope_ref = $2`,
		[]any{tenant.String(), scope, name, registrant},
		[]any{tenant.String(), scope},
		name,
	)
	if err != nil {
		return "", fmt.Errorf("save scope name: %w", err)
	}
	return outcome, nil
}

func (catalogue *OperationsCatalogue) SaveDisplayName(
	ctx context.Context,
	tenant domain.TenantID,
	objectID, version, name string,
) (ports.LabelSaveOutcome, error) {
	executor, err := catalogue.db.RequireExecutor(ctx)
	if err != nil {
		return "", fmt.Errorf("save display name: %w", err)
	}
	var kind int16
	err = executor.QueryRow(ctx,
		`SELECT object_kind FROM party_commercial.commercial_version
		  WHERE tenant_id = $1 AND object_id = $2 AND version_label = $3 AND object_kind = $4`,
		tenant.String(), objectID, version, uint8(domain.ServiceProductObject),
	).Scan(&kind)
	if errors.Is(err, pgx.ErrNoRows) {
		return ports.LabelNotFound, nil
	}
	if err != nil {
		return "", fmt.Errorf("save display name: %w", err)
	}
	outcome, err := insertServiceProductName(ctx, executor, tenant.String(), objectID, version, name)
	if err != nil {
		return "", fmt.Errorf("save display name: %w", err)
	}
	return outcome, nil
}

// SaveServiceProductName 是发布随行的那一条路：版本由同一笔事务刚登上，不再先查在不在——外键替它把门。
func (repository *CommercialPublications) SaveServiceProductName(
	ctx context.Context,
	version domain.CommercialVersion,
	name domain.ServiceProductName,
) (ports.DeclarationSaveOutcome, error) {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return ports.DeclarationSaveOutcomeInvalid, fmt.Errorf("save service product name: %w", err)
	}
	if version.Kind() != domain.ServiceProductObject || name.String() == "" {
		return ports.DeclarationSaveOutcomeInvalid, fmt.Errorf("save service product name: %w", domain.ErrInvalidServiceProduct)
	}
	outcome, err := insertServiceProductName(ctx, executor,
		version.Tenant().String(), version.ObjectID().String(), version.Version().String(), name.String())
	if err != nil {
		return ports.DeclarationSaveOutcomeInvalid, fmt.Errorf("save service product name: %w", err)
	}
	switch outcome {
	case ports.LabelSaved:
		return ports.DeclarationSaved, nil
	case ports.LabelAlreadyRegistered:
		return ports.DeclarationAlreadyRegistered, nil
	case ports.LabelContentConflict:
		return ports.DeclarationContentConflict, nil
	default:
		return ports.DeclarationSaveOutcomeInvalid, fmt.Errorf("save service product name: 集合外的名称落点 %q", outcome)
	}
}

func insertServiceProductName(ctx context.Context, executor bentopg.Executor, tenant, objectID, version, name string) (ports.LabelSaveOutcome, error) {
	kind := uint8(domain.ServiceProductObject)
	return insertLabel(ctx, executor,
		`INSERT INTO party_commercial.service_product_display_name
		    (tenant_id, object_kind, object_id, version_label, name)
		 VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
		`SELECT name FROM party_commercial.service_product_display_name
		  WHERE tenant_id = $1 AND object_kind = $2 AND object_id = $3 AND version_label = $4`,
		[]any{tenant, kind, objectID, version, name},
		[]any{tenant, kind, objectID, version},
		name,
	)
}

func insertLabel(
	ctx context.Context,
	executor bentopg.Executor,
	insertSQL, selectSQL string,
	insertArgs, selectArgs []any,
	name string,
) (ports.LabelSaveOutcome, error) {
	tag, err := executor.Exec(ctx, insertSQL, insertArgs...)
	if err != nil {
		return "", err
	}
	if tag.RowsAffected() > 0 {
		return ports.LabelSaved, nil
	}
	var existing string
	if err := executor.QueryRow(ctx, selectSQL, selectArgs...).Scan(&existing); err != nil {
		return "", err
	}
	if existing == name {
		return ports.LabelAlreadyRegistered, nil
	}
	return ports.LabelContentConflict, nil
}
