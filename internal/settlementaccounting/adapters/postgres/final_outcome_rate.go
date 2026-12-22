package postgres

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// FinalOutcomeRateAbsent 是「包裹没签收就到了终局、这个费用项目却没登那种终局的计收比例」的缺口前缀，后接终局种类。
const FinalOutcomeRateAbsent = "FINAL_OUTCOME_RATE_UNCONFIGURED/"

var (
	_ ports.FinalOutcomeBasisRegister      = (*ChargeConfirmationConditions)(nil)
	_ ports.FinalOutcomeStandingView       = (*ChargeConfirmationConditions)(nil)
	_ ports.FinalOutcomeChargeRateRegister = (*ChargeConfirmationConditions)(nil)
	_ ports.ParcelConfirmedCharges         = (*SellEvaluationRequests)(nil)
)

func (repository *ChargeConfirmationConditions) ReplaceFinalOutcomeBasis(
	ctx context.Context,
	tenant domain.TenantID,
	charge domain.CustomerChargeID,
	feeItem domain.FeeItemReference,
	current *domain.FinalOutcomeBasis,
	at time.Time,
) error {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return fmt.Errorf("replace final outcome basis: %w", err)
	}
	kind, reference := "", ""
	if current != nil {
		kind, reference = current.Kind.String(), current.Reference.String()
	}
	if _, err := executor.Exec(ctx, `
		UPDATE settlement_accounting.charge_confirmation_basis SET withdrawn_at = $5
		 WHERE tenant_id = $1 AND charge_id = $2 AND fee_item = $3 AND withdrawn_at IS NULL
		   AND basis_kind = ANY($4::text[]) AND (basis_kind, basis_ref) IS DISTINCT FROM ($6, $7)`,
		tenant.String(), charge.String(), feeItem.String(), domain.FinalBasisKinds(), at.UTC(), kind, reference); err != nil {
		return fmt.Errorf("replace final outcome basis: %w", err)
	}
	if current == nil {
		return nil
	}
	if _, err := executor.Exec(ctx, `
		INSERT INTO settlement_accounting.charge_confirmation_basis
			(tenant_id, charge_id, fee_item, basis_kind, basis_ref, recorded_at)
		VALUES ($1, $2, $3, $4, $5, $6)
		ON CONFLICT ON CONSTRAINT charge_confirmation_basis_pkey DO UPDATE SET withdrawn_at = NULL`,
		tenant.String(), charge.String(), feeItem.String(), kind, reference, at.UTC()); err != nil {
		return fmt.Errorf("replace final outcome basis: %w", err)
	}
	return nil
}

// finalOutcomeStandingSQL 取这笔费用在用的那份终局依据，没有在用的取最近收回的那一份；连同那种终局当时在用的计收比例，
// 与这个费用项目是不是要等签收才确认。
const finalOutcomeStandingSQL = `
SELECT basis.basis_kind, basis.basis_ref, basis.withdrawn_at IS NULL, rate.rate_bps,
       EXISTS (SELECT 1 FROM settlement_accounting.charge_confirmation_condition AS required
                WHERE required.tenant_id = basis.tenant_id AND required.fee_item = basis.fee_item
                  AND required.required_basis_kind = 'EFFECTIVE_DELIVERY_FINALIZED')
  FROM settlement_accounting.charge_confirmation_basis AS basis
  LEFT JOIN LATERAL (
      SELECT known.rate_bps
        FROM settlement_accounting.final_outcome_charge_rate AS known
       WHERE known.tenant_id = basis.tenant_id AND known.fee_item = basis.fee_item AND known.outcome_kind = basis.basis_kind
       ORDER BY known.recorded_at <= basis.recorded_at DESC,
                CASE WHEN known.recorded_at <= basis.recorded_at THEN -known.revision ELSE known.revision END
       LIMIT 1) AS rate ON true
 WHERE basis.tenant_id = $1 AND basis.charge_id = $2 AND basis.fee_item = $3 AND basis.basis_kind = ANY($4::text[])
 ORDER BY basis.withdrawn_at DESC NULLS FIRST
 LIMIT 1`

type finalOutcomeStandingRow struct {
	kind, reference string
	inForce         bool
	rateBps         *int
	awaitsDelivery  bool
}

func (repository *ChargeConfirmationConditions) loadFinalOutcomeStanding(
	ctx context.Context,
	tenant domain.TenantID,
	charge domain.CustomerChargeID,
	feeItem domain.FeeItemReference,
) (finalOutcomeStandingRow, bool, error) {
	var row finalOutcomeStandingRow
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return row, false, fmt.Errorf("load final outcome standing: %w", err)
	}
	err = querier.QueryRow(ctx, finalOutcomeStandingSQL, tenant.String(), charge.String(), feeItem.String(), domain.FinalBasisKinds()).
		Scan(&row.kind, &row.reference, &row.inForce, &row.rateBps, &row.awaitsDelivery)
	if errors.Is(err, pgx.ErrNoRows) {
		return row, false, nil
	}
	if err != nil {
		return row, false, fmt.Errorf("load final outcome standing: %w", err)
	}
	return row, true, nil
}

func (repository *ChargeConfirmationConditions) LoadFinalOutcomeStanding(
	ctx context.Context,
	tenant domain.TenantID,
	charge domain.CustomerChargeID,
	feeItem domain.FeeItemReference,
) (domain.FinalOutcomeStanding, bool, error) {
	none := domain.FinalOutcomeStanding{}
	row, found, err := repository.loadFinalOutcomeStanding(ctx, tenant, charge, feeItem)
	if err != nil || !found {
		return none, false, err
	}
	standing := domain.FinalOutcomeStanding{}
	switch {
	case !row.inForce && row.awaitsDelivery:
	case !row.inForce:
		// 不等签收的项目（按仓内作业确认的）本来就不凭终局收：终局失效了回到原额，不是退掉。
		standing.RateBps = domain.FullChargeRateBps
	case row.kind == domain.EffectiveDeliveryFinalizedBasis().String():
		standing.RateBps = domain.FullChargeRateBps
	case row.rateBps == nil:
		return none, false, nil
	default:
		standing.RateBps = *row.rateBps
	}
	if standing.Basis, err = domain.NewConfirmationBasisReference(row.reference); err != nil {
		return none, false, fmt.Errorf("load final outcome standing: %w", err)
	}
	return standing, true, nil
}

// undeliveredCondition 答「要等签收、没有在用的签收依据」的那一格：包裹另有终局且登过计收比例的已满足，没登的指名缺哪一种。
func (repository *ChargeConfirmationConditions) undeliveredCondition(
	ctx context.Context,
	tenant domain.TenantID,
	charge domain.CustomerChargeID,
	feeItem domain.FeeItemReference,
) (ports.ConfirmationCondition, bool, error) {
	row, found, err := repository.loadFinalOutcomeStanding(ctx, tenant, charge, feeItem)
	if err != nil {
		return ports.ConfirmationCondition{}, false, err
	}
	if !found || !row.inForce {
		return ports.ConfirmationCondition{Gap: ConfirmationBasisAbsent + domain.EffectiveDeliveryFinalizedBasis().String()}, true, nil
	}
	if row.rateBps == nil {
		return ports.ConfirmationCondition{Gap: FinalOutcomeRateAbsent + row.kind}, true, nil
	}
	basis, err := domain.NewConfirmationBasisReference(row.reference)
	if err != nil {
		return ports.ConfirmationCondition{}, false, fmt.Errorf("load confirmation condition: %w", err)
	}
	return ports.ConfirmationCondition{Met: true, Basis: basis}, true, nil
}

// SaveFinalOutcomeChargeRate 追加一版。两人同时登同一项时版号相撞，后到的作错误交回、重提即可。
func (repository *ChargeConfirmationConditions) SaveFinalOutcomeChargeRate(
	ctx context.Context,
	tenant domain.TenantID,
	rate domain.FinalOutcomeChargeRate,
	at time.Time,
) (ports.CatalogueRegistrationEffect, error) {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return 0, fmt.Errorf("save final outcome charge rate: %w", err)
	}
	var (
		revision, bps int
		basis         string
	)
	err = executor.QueryRow(ctx, `
		SELECT revision, rate_bps, basis FROM settlement_accounting.final_outcome_charge_rate
		 WHERE tenant_id = $1 AND fee_item = $2 AND outcome_kind = $3 ORDER BY revision DESC LIMIT 1`,
		tenant.String(), rate.FeeItem().String(), rate.Outcome().String()).Scan(&revision, &bps, &basis)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return 0, fmt.Errorf("save final outcome charge rate: %w", err)
	}
	if err == nil && bps == rate.RateBps() && basis == rate.Basis() {
		return ports.CatalogueReplay, nil
	}
	if _, err := executor.Exec(ctx, `
		INSERT INTO settlement_accounting.final_outcome_charge_rate
			(tenant_id, fee_item, outcome_kind, revision, rate_bps, basis, recorded_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7)`,
		tenant.String(), rate.FeeItem().String(), rate.Outcome().String(), revision+1, rate.RateBps(), rate.Basis(), at.UTC()); err != nil {
		return 0, fmt.Errorf("save final outcome charge rate: %w", err)
	}
	return ports.CatalogueRegistered, nil
}

func (registry *SellEvaluationRequests) ListConfirmedChargesOfParcel(
	ctx context.Context,
	tenant domain.TenantID,
	parcel domain.ParcelReference,
) ([]domain.CustomerChargeID, error) {
	querier, err := registry.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("list confirmed charges of parcel: %w", err)
	}
	rows, err := querier.Query(ctx, `
		SELECT DISTINCT charge.charge_id
		  FROM settlement_accounting.sell_evaluation_request AS request
		  JOIN settlement_accounting.sell_request_charge AS formed USING (tenant_id, request_id)
		  JOIN settlement_accounting.customer_charge AS charge
		    ON charge.tenant_id = request.tenant_id AND charge.charge_id = formed.charge_id
		 WHERE request.tenant_id = $1 AND request.parcel_id = $2 AND charge.stage = 'CONFIRMED'
		 ORDER BY charge.charge_id`, tenant.String(), parcel.String())
	if err != nil {
		return nil, fmt.Errorf("list confirmed charges of parcel: %w", err)
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return nil, fmt.Errorf("list confirmed charges of parcel: %w", err)
	}
	charges := make([]domain.CustomerChargeID, 0, len(ids))
	for _, id := range ids {
		charge, err := domain.NewCustomerChargeID(id)
		if err != nil {
			return nil, fmt.Errorf("list confirmed charges of parcel: %w", err)
		}
		charges = append(charges, charge)
	}
	return charges, nil
}
