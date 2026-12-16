package postgres

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/customscompliance/ports"
)

// DeclarationHandlings 实现 ports.DeclarationHandlingRegister。只追加：没有改旧行的语句，改写谁报关是序号加一的新行。
type DeclarationHandlings struct {
	db *bentopg.DB
}

func NewDeclarationHandlings(db *bentopg.DB) (*DeclarationHandlings, error) {
	if db == nil {
		return nil, fmt.Errorf("customs compliance postgres: db is nil")
	}
	return &DeclarationHandlings{db: db}, nil
}

var _ ports.DeclarationHandlingRegister = (*DeclarationHandlings)(nil)

func (register *DeclarationHandlings) LockDeclarationUnit(
	ctx context.Context, tenant domain.TenantID, unit domain.DeclarationUnitID,
) error {
	executor, err := register.db.RequireExecutor(ctx)
	if err != nil {
		return fmt.Errorf("lock declaration unit: %w", err)
	}
	if _, err := executor.Exec(ctx,
		`SELECT pg_advisory_xact_lock(hashtext('customs_compliance.declaration_unit.charge'), hashtext($1 || chr(31) || $2))`,
		tenant.String(), unit.String()); err != nil {
		return fmt.Errorf("lock declaration unit: %w", err)
	}
	return nil
}

func (register *DeclarationHandlings) CurrentDeclarationHandling(
	ctx context.Context, tenant domain.TenantID, unit domain.DeclarationUnitID,
) (domain.DeclarationHandling, bool, error) {
	fail := func(err error) (domain.DeclarationHandling, bool, error) {
		return domain.DeclarationHandling{}, false, fmt.Errorf("current declaration handling: %w", err)
	}
	querier, err := register.db.ReadExecutor(ctx)
	if err != nil {
		return fail(err)
	}
	var (
		sequence             int
		kindWord, reason, by string
		agreementRef         *string
		statedAt             time.Time
	)
	err = querier.QueryRow(ctx,
		`SELECT sequence, kind, agreement_ref, reason, stated_by, stated_at
		   FROM customs_compliance.declaration_handling
		  WHERE tenant_id = $1 AND unit_id = $2
		  ORDER BY sequence DESC
		  LIMIT 1`,
		tenant.String(), unit.String(),
	).Scan(&sequence, &kindWord, &agreementRef, &reason, &by, &statedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.DeclarationHandling{}, false, nil
	}
	if err != nil {
		return fail(err)
	}
	kind, _ := domain.DeclarationHandlingKindNamed(kindWord)
	var agreement domain.BrokerAgreementReference
	if agreementRef != nil {
		if agreement, err = domain.NewBrokerAgreementReference(*agreementRef); err != nil {
			return fail(err)
		}
	}
	handling, err := domain.RebuildDeclarationHandling(sequence, domain.DeclarationHandlingSpec{
		TenantID: tenant, Unit: unit, Kind: kind, Agreement: agreement, Reason: reason, StatedBy: by, StatedAt: statedAt,
	})
	if err != nil {
		return fail(err)
	}
	return handling, true, nil
}

func (register *DeclarationHandlings) AppendDeclarationHandling(ctx context.Context, handling domain.DeclarationHandling) error {
	executor, err := register.db.RequireExecutor(ctx)
	if err != nil {
		return fmt.Errorf("append declaration handling: %w", err)
	}
	var agreementRef *string
	if agreement, entrusted := handling.Agreement(); entrusted {
		text := agreement.String()
		agreementRef = &text
	}
	if _, err := executor.Exec(ctx,
		`INSERT INTO customs_compliance.declaration_handling
			(tenant_id, unit_id, sequence, kind, agreement_ref, reason, stated_by, stated_at)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
		handling.TenantID().String(), handling.Unit().String(), handling.Sequence(), handling.Kind().String(), agreementRef,
		handling.Reason(), handling.StatedBy(), handling.StatedAt(),
	); err != nil {
		return fmt.Errorf("append declaration handling: %w", err)
	}
	return nil
}
