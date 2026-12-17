package postgres

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/compensationjson"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// RecoveryAmounts 存取应追偿金额的各次核定与对方认可那一条。
type RecoveryAmounts struct {
	db *bentopg.DB
}

func NewRecoveryAmounts(db *bentopg.DB) (*RecoveryAmounts, error) {
	if db == nil {
		return nil, fmt.Errorf("settlement accounting postgres: db is nil")
	}
	return &RecoveryAmounts{db: db}, nil
}

var (
	_ ports.RecoveryAmountStore          = (*RecoveryAmounts)(nil)
	_ ports.RecoveryAcknowledgementStore = (*RecoveryAmounts)(nil)
)

func (repository *RecoveryAmounts) ListRecoveryAmounts(
	ctx context.Context,
	tenant domain.TenantID,
	matter domain.RecoveryMatterReference,
) ([]domain.RecoveryAmount, error) {
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("list recovery amounts: %w", err)
	}
	rows, err := querier.Query(ctx,
		`SELECT sequence, parcel_id, counterparty_ref, basis, legal_entity_id, currency, goods_minor, freight_minor,
		        computation, COALESCE(reason, ''), decided_by, decided_at
		   FROM settlement_accounting.recovery_amount
		  WHERE tenant_id = $1 AND matter_id = $2
		  ORDER BY sequence`,
		tenant.String(), matter.String())
	if err != nil {
		return nil, fmt.Errorf("list recovery amounts: %w", err)
	}
	defer rows.Close()
	var amounts []domain.RecoveryAmount
	for rows.Next() {
		var (
			sequence                                    int
			parcel, counterparty, legalEntity, currency string
			computation                                 []byte
		)
		decision := domain.RecoveryAmountDecision{Matter: matter}
		if err := rows.Scan(&sequence, &parcel, &counterparty, &decision.Basis, &legalEntity, &currency,
			&decision.GoodsMinor, &decision.FreightMinor, &computation, &decision.Reason, &decision.DecidedBy, &decision.DecidedAt); err != nil {
			return nil, fmt.Errorf("list recovery amounts: %w", err)
		}
		if decision.Parcel, decision.Counterparty, decision.LegalEntity, decision.Currency, err = recoveryParties(parcel, counterparty, legalEntity, currency); err != nil {
			return nil, fmt.Errorf("list recovery amounts: %w", err)
		}
		if decision.Computation, err = compensationjson.Unmarshal(computation); err != nil {
			return nil, fmt.Errorf("list recovery amounts: %w", err)
		}
		amount, err := domain.RehydrateRecoveryAmount(decision, sequence)
		if err != nil {
			return nil, fmt.Errorf("recovery amount %s/%d: %w", matter, sequence, err)
		}
		amounts = append(amounts, amount)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list recovery amounts: %w", err)
	}
	return amounts, nil
}

// SaveRecoveryAmount 落新的一次。同一次已有人落过就什么都不写：次序由主键判，不先锁——核定是人隔着页面做的，撞上的那一个要重看，
// 不是排队等。
func (repository *RecoveryAmounts) SaveRecoveryAmount(
	ctx context.Context,
	tenant domain.TenantID,
	amount domain.RecoveryAmount,
	recordedAt time.Time,
) (ports.RecoveryAmountSaveOutcome, error) {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return ports.RecoveryAmountSaveOutcomeInvalid, fmt.Errorf("save recovery amount: %w", err)
	}
	computation, err := compensationjson.Marshal(amount.Computation())
	if err != nil {
		return ports.RecoveryAmountSaveOutcomeInvalid, fmt.Errorf("save recovery amount: %w", err)
	}
	tag, err := executor.Exec(ctx,
		`INSERT INTO settlement_accounting.recovery_amount
			(tenant_id, matter_id, sequence, parcel_id, counterparty_ref, basis, legal_entity_id, currency,
			 goods_minor, freight_minor, computation, reason, decided_by, decided_at, recorded_at)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NULLIF($12, ''), $13, $14, $15)
		 ON CONFLICT (tenant_id, matter_id, sequence) DO NOTHING`,
		tenant.String(), amount.Matter().String(), amount.Sequence(), amount.Parcel().String(), amount.Counterparty().String(),
		amount.Basis(), amount.LegalEntity().String(), amount.Currency().String(), amount.GoodsMinor(), amount.FreightMinor(),
		computation, amount.Reason(), amount.DecidedBy(), amount.DecidedAt(), recordedAt.UTC())
	if err != nil {
		return ports.RecoveryAmountSaveOutcomeInvalid, fmt.Errorf("save recovery amount: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return ports.RecoveryAmountSequenceTaken, nil
	}
	return ports.RecoveryAmountSaved, nil
}

func (repository *RecoveryAmounts) FindRecoveryAcknowledgement(
	ctx context.Context,
	tenant domain.TenantID,
	matter domain.RecoveryMatterReference,
) (domain.RecoveryAcknowledgement, bool, error) {
	none := domain.RecoveryAcknowledgement{}
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return none, false, fmt.Errorf("find recovery acknowledgement: %w", err)
	}
	found := domain.RecoveryAcknowledgement{Matter: matter}
	var parcel, counterparty, legalEntity, currency string
	err = querier.QueryRow(ctx,
		`SELECT response_sequence, parcel_id, counterparty_ref, legal_entity_id, currency, acknowledged_minor,
		        amount_sequence, response_reference, responded_at
		   FROM settlement_accounting.recovery_acknowledgement
		  WHERE tenant_id = $1 AND acknowledgement_id = $2`,
		tenant.String(), matter.String()).Scan(&found.Response, &parcel, &counterparty, &legalEntity, &currency,
		&found.AcknowledgedMinor, &found.AmountSequence, &found.Reference, &found.RespondedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return none, false, nil
	}
	if err != nil {
		return none, false, fmt.Errorf("find recovery acknowledgement: %w", err)
	}
	found.RespondedAt = found.RespondedAt.UTC()
	if found.Parcel, found.Counterparty, found.LegalEntity, found.Currency, err = recoveryParties(parcel, counterparty, legalEntity, currency); err != nil {
		return none, false, fmt.Errorf("find recovery acknowledgement: %w", err)
	}
	if !found.Valid() {
		return none, false, fmt.Errorf("recovery acknowledgement %s: %w", matter, domain.ErrInvalidRecoveryAcknowledgement)
	}
	return found, true, nil
}

func (repository *RecoveryAmounts) RecordRecoveryAcknowledgement(
	ctx context.Context,
	tenant domain.TenantID,
	acknowledgement domain.RecoveryAcknowledgement,
	recordedAt time.Time,
) (bool, error) {
	if !acknowledgement.Valid() {
		return false, domain.ErrInvalidRecoveryAcknowledgement
	}
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return false, fmt.Errorf("record recovery acknowledgement: %w", err)
	}
	tag, err := executor.Exec(ctx,
		`INSERT INTO settlement_accounting.recovery_acknowledgement AS standing
			(tenant_id, acknowledgement_id, parcel_id, counterparty_ref, legal_entity_id, currency, acknowledged_minor,
			 amount_sequence, response_sequence, response_reference, responded_at, recorded_at)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
		 ON CONFLICT (tenant_id, acknowledgement_id) DO UPDATE
		    SET currency = EXCLUDED.currency,
		        acknowledged_minor = EXCLUDED.acknowledged_minor,
		        amount_sequence = EXCLUDED.amount_sequence,
		        response_sequence = EXCLUDED.response_sequence,
		        response_reference = EXCLUDED.response_reference,
		        responded_at = EXCLUDED.responded_at,
		        recorded_at = EXCLUDED.recorded_at
		  WHERE standing.response_sequence < EXCLUDED.response_sequence`,
		tenant.String(), acknowledgement.Matter.String(), acknowledgement.Parcel.String(), acknowledgement.Counterparty.String(),
		acknowledgement.LegalEntity.String(), acknowledgement.Currency.String(), acknowledgement.AcknowledgedMinor,
		acknowledgement.AmountSequence, acknowledgement.Response, acknowledgement.Reference,
		acknowledgement.RespondedAt.UTC(), recordedAt.UTC())
	if err != nil {
		return false, fmt.Errorf("record recovery acknowledgement: %w", err)
	}
	return tag.RowsAffected() == 1, nil
}

func recoveryParties(parcel, counterparty, legalEntity, currency string) (
	domain.ParcelReference, domain.RecoveryCounterpartyReference, domain.LegalEntityReference, domain.CurrencyCode, error,
) {
	parcelRef, parcelErr := domain.NewParcelReference(parcel)
	counterpartyRef, counterpartyErr := domain.NewRecoveryCounterpartyReference(counterparty)
	entity, entityErr := domain.NewLegalEntityReference(legalEntity)
	code, codeErr := domain.NewCurrencyCode(currency)
	return parcelRef, counterpartyRef, entity, code, errors.Join(parcelErr, counterpartyErr, entityErr, codeErr)
}
