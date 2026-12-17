package postgres

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
)

// ClaimCompensations 存取索赔项名下结算最近一次核定的赔付。
type ClaimCompensations struct {
	db *bentopg.DB
}

func NewClaimCompensations(db *bentopg.DB) (*ClaimCompensations, error) {
	if db == nil {
		return nil, fmt.Errorf("visibility exception postgres: db is nil")
	}
	return &ClaimCompensations{db: db}, nil
}

var (
	_ ports.ClaimCompensationView     = (*ClaimCompensations)(nil)
	_ ports.ClaimCompensationRegister = (*ClaimCompensations)(nil)
)

func (store *ClaimCompensations) FindClaimCompensation(
	ctx context.Context,
	tenant domain.TenantID,
	batch domain.ClaimBatchReference,
	item domain.ClaimItemID,
) (domain.ClaimCompensation, error) {
	querier, err := store.db.ReadExecutor(ctx)
	if err != nil {
		return domain.ClaimCompensation{}, fmt.Errorf("find claim compensation: %w", err)
	}
	var (
		sequence, version int
		currency          string
		total             int64
		decidedAt         time.Time
	)
	err = querier.QueryRow(ctx,
		`SELECT sequence, conclusion_version, currency, total_minor, decided_at
		   FROM visibility_exception.claim_compensation_standing
		  WHERE tenant_id = $1 AND batch_ref = $2 AND item_id = $3`,
		tenant.String(), batch.String(), item.String(),
	).Scan(&sequence, &version, &currency, &total, &decidedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.ClaimCompensation{}, nil
	}
	if err != nil {
		return domain.ClaimCompensation{}, fmt.Errorf("find claim compensation: %w", err)
	}
	compensation, err := domain.NewClaimCompensation(sequence, version, currency, total, decidedAt)
	if err != nil {
		return domain.ClaimCompensation{}, fmt.Errorf("find claim compensation: %w", err)
	}
	return compensation, nil
}

// RecordClaimCompensation 只往后走：晚到的旧一次核定不盖过已记下的新一次。
func (store *ClaimCompensations) RecordClaimCompensation(
	ctx context.Context,
	tenant domain.TenantID,
	batch domain.ClaimBatchReference,
	item domain.ClaimItemID,
	compensation domain.ClaimCompensation,
) error {
	executor, err := store.db.RequireExecutor(ctx)
	if err != nil {
		return fmt.Errorf("record claim compensation: %w", err)
	}
	currency, total := compensation.Amount()
	if _, err := executor.Exec(ctx,
		`INSERT INTO visibility_exception.claim_compensation_standing
		     (tenant_id, batch_ref, item_id, sequence, conclusion_version, currency, total_minor, decided_at)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
		 ON CONFLICT (tenant_id, batch_ref, item_id) DO UPDATE
		    SET sequence = EXCLUDED.sequence, conclusion_version = EXCLUDED.conclusion_version,
		        currency = EXCLUDED.currency, total_minor = EXCLUDED.total_minor, decided_at = EXCLUDED.decided_at
		  WHERE claim_compensation_standing.sequence < EXCLUDED.sequence`,
		tenant.String(), batch.String(), item.String(), compensation.Sequence(), compensation.ConclusionVersion(),
		currency, total, compensation.DecidedAt()); err != nil {
		return fmt.Errorf("record claim compensation: %w", err)
	}
	return nil
}
