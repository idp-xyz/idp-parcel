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

// ChargeAdjustments 实现 ports.ChargeAdjustmentStore。册只追加：写口没有 UPDATE 分支，
// 同标识重放答`已登记`（ADR-0031），原调整不被改写。
type ChargeAdjustments struct {
	db *bentopg.DB
}

func NewChargeAdjustments(db *bentopg.DB) (*ChargeAdjustments, error) {
	if db == nil {
		return nil, fmt.Errorf("settlement accounting postgres: db is nil")
	}
	return &ChargeAdjustments{db: db}, nil
}

// 同一个类型同时是册（唯一创建用例的写口）与读口（截单编排的纳入读法）：行模型只有一份，
// 读与写的分离落在 ports 的两个接口名上，不落在两份适配器上。
var (
	_ ports.ChargeAdjustmentStore = (*ChargeAdjustments)(nil)
	_ ports.ChargeAdjustmentView  = (*ChargeAdjustments)(nil)
)

const chargeAdjustmentColumns = `charge_id, kind, direction, evaluation_ref, authorization_ref,
	        original_currency, original_minor, settlement_currency, settlement_minor,
	        conversion_ref, formed_at, recorded_at, final_outcome_ref, final_outcome_rate_bps`

func (repository *ChargeAdjustments) FindByKey(
	ctx context.Context,
	key ports.ChargeAdjustmentKey,
) (ports.ChargeAdjustmentRecord, bool, error) {
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return ports.ChargeAdjustmentRecord{}, false, fmt.Errorf("find charge adjustment: %w", err)
	}

	var row adjustmentRow
	err = querier.QueryRow(ctx,
		`SELECT `+chargeAdjustmentColumns+`
		   FROM settlement_accounting.charge_adjustment
		  WHERE tenant_id = $1
		    AND adjustment_id = $2`,
		key.TenantID.String(),
		key.Adjustment.String(),
	).Scan(row.scanTargets()...)
	if errors.Is(err, pgx.ErrNoRows) {
		return ports.ChargeAdjustmentRecord{}, false, nil
	}
	if err != nil {
		return ports.ChargeAdjustmentRecord{}, false, fmt.Errorf("find charge adjustment: %w", err)
	}

	adjustment, err := rebuildChargeAdjustment(key.Adjustment, row)
	if err != nil {
		return ports.ChargeAdjustmentRecord{}, false, fmt.Errorf("find charge adjustment: %w", err)
	}
	return ports.ChargeAdjustmentRecord{
		Key:        key,
		Adjustment: adjustment,
		RecordedAt: row.recordedAt.UTC(),
	}, true, nil
}

// ListByCharge 交回一笔费用上的调整，按形成时点升序。空集是诚实答案：一笔费用没有被
// 调整过，与费用不存在不是同一回事，后者由费用库回答。
func (repository *ChargeAdjustments) ListByCharge(
	ctx context.Context,
	tenant domain.TenantID,
	charge domain.CustomerChargeID,
) ([]ports.ChargeAdjustmentRecord, error) {
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("list charge adjustments: %w", err)
	}

	rows, err := querier.Query(ctx,
		`SELECT adjustment_id, `+chargeAdjustmentColumns+`
		   FROM settlement_accounting.charge_adjustment
		  WHERE tenant_id = $1
		    AND charge_id = $2
		  ORDER BY formed_at, adjustment_id`,
		tenant.String(),
		charge.String(),
	)
	if err != nil {
		return nil, fmt.Errorf("list charge adjustments: %w", err)
	}
	defer rows.Close()

	records := []ports.ChargeAdjustmentRecord{}
	for rows.Next() {
		var id string
		var row adjustmentRow
		if err := rows.Scan(append([]any{&id}, row.scanTargets()...)...); err != nil {
			return nil, fmt.Errorf("list charge adjustments: %w", err)
		}
		adjustmentID, err := domain.NewChargeAdjustmentID(id)
		if err != nil {
			return nil, fmt.Errorf("list charge adjustments: %w", err)
		}
		adjustment, err := rebuildChargeAdjustment(adjustmentID, row)
		if err != nil {
			return nil, fmt.Errorf("list charge adjustments: %w", err)
		}
		records = append(records, ports.ChargeAdjustmentRecord{
			Key:        ports.ChargeAdjustmentKey{TenantID: tenant, Adjustment: adjustmentID},
			Adjustment: adjustment,
			RecordedAt: row.recordedAt.UTC(),
		})
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list charge adjustments: %w", err)
	}
	return records, nil
}

// ListUnbilledForCutoff 见端口头注。已写进未作废对账单调整行、或有一笔没撤回的后续纳入的，不再交。带它的那张单
// 作废之后纳入随之撤回，这笔调整又算没出账。
func (repository *ChargeAdjustments) ListUnbilledForCutoff(
	ctx context.Context,
	tenant domain.TenantID,
	account domain.SettlementAccountID,
	currency domain.CurrencyCode,
	charges []domain.CustomerChargeID,
	includePrior bool,
) ([]ports.ChargeAdjustmentRecord, error) {
	if len(charges) == 0 && !includePrior {
		return nil, nil
	}
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("list unbilled adjustments: %w", err)
	}
	ids := make([]string, 0, len(charges))
	for _, charge := range charges {
		ids = append(ids, charge.String())
	}
	rows, err := querier.Query(ctx,
		`SELECT a.adjustment_id, a.charge_id, a.kind, a.direction, a.evaluation_ref, a.authorization_ref,
		        a.original_currency, a.original_minor, a.settlement_currency, a.settlement_minor,
		        a.conversion_ref, a.formed_at, a.recorded_at, a.final_outcome_ref, a.final_outcome_rate_bps
		   FROM settlement_accounting.charge_adjustment AS a
		   JOIN settlement_accounting.customer_charge AS c
		     ON c.tenant_id = a.tenant_id AND c.charge_id = a.charge_id
		  WHERE a.tenant_id = $1
		    AND c.settlement_account_id = $2
		    AND a.settlement_currency = $3
		    AND NOT EXISTS (
		        SELECT 1 FROM settlement_accounting.customer_statement AS s
		         WHERE s.tenant_id = a.tenant_id
		           AND s.voided_at IS NULL
		           AND s.adjustment_lines @> jsonb_build_array(jsonb_build_object('adjustment', a.adjustment_id)))
		    AND NOT EXISTS (
		        SELECT 1 FROM settlement_accounting.subsequent_inclusion AS i
		         WHERE i.tenant_id = a.tenant_id AND i.adjustment_id = a.adjustment_id AND i.withdrawn_at IS NULL)
		    AND (
		        a.charge_id = ANY($4::text[])
		        OR ($5::bool AND EXISTS (
		            SELECT 1 FROM settlement_accounting.customer_statement AS billed
		             WHERE billed.tenant_id = a.tenant_id
		               AND billed.account_id = $2
		               AND billed.voided_at IS NULL
		               AND billed.lines @> jsonb_build_array(jsonb_build_object('charge', a.charge_id))))
		    )
		  ORDER BY a.formed_at, a.adjustment_id`,
		tenant.String(), account.String(), currency.String(), ids, includePrior,
	)
	if err != nil {
		return nil, fmt.Errorf("list unbilled adjustments: %w", err)
	}
	defer rows.Close()
	records := []ports.ChargeAdjustmentRecord{}
	for rows.Next() {
		var id string
		var row adjustmentRow
		if err := rows.Scan(append([]any{&id}, row.scanTargets()...)...); err != nil {
			return nil, fmt.Errorf("list unbilled adjustments: %w", err)
		}
		adjustmentID, err := domain.NewChargeAdjustmentID(id)
		if err != nil {
			return nil, fmt.Errorf("list unbilled adjustments: %w", err)
		}
		adjustment, err := rebuildChargeAdjustment(adjustmentID, row)
		if err != nil {
			return nil, fmt.Errorf("list unbilled adjustments: %w", err)
		}
		records = append(records, ports.ChargeAdjustmentRecord{
			Key:        ports.ChargeAdjustmentKey{TenantID: tenant, Adjustment: adjustmentID},
			Adjustment: adjustment,
			RecordedAt: row.recordedAt.UTC(),
		})
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list unbilled adjustments: %w", err)
	}
	return records, nil
}

// Save 写下一笔调整。同标识已有记录时答`已登记`，不覆盖先到者——调整只追加。
func (repository *ChargeAdjustments) Save(
	ctx context.Context,
	record ports.ChargeAdjustmentRecord,
) (ports.ChargeAdjustmentSaveOutcome, error) {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return ports.ChargeAdjustmentSaveOutcomeInvalid, fmt.Errorf("save charge adjustment: %w", err)
	}

	adjustment := record.Adjustment
	evaluation, hasEvaluation := adjustment.Evaluation()
	authorization, hasAuthorization := adjustment.Authorization()
	conversion, hasConversion := adjustment.Conversion()
	finalOutcome, hasFinalOutcome := adjustment.FinalOutcome()
	var finalRate *int
	if hasFinalOutcome {
		finalRate = &finalOutcome.RateBps
	}
	originalCurrency, originalMinor := adjustment.OriginalAmount()
	settlementCurrency, settlementMinor := adjustment.SettlementAmount()

	tag, err := executor.Exec(ctx,
		`INSERT INTO settlement_accounting.charge_adjustment
			(tenant_id, adjustment_id, charge_id, kind, direction,
			 evaluation_ref, authorization_ref, original_currency, original_minor,
			 settlement_currency, settlement_minor, conversion_ref, formed_at, recorded_at,
			 final_outcome_ref, final_outcome_rate_bps)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
		 ON CONFLICT DO NOTHING`,
		record.Key.TenantID.String(),
		record.Key.Adjustment.String(),
		adjustment.Charge().String(),
		adjustment.Kind().String(),
		adjustment.Direction().String(),
		optionalRef(evaluation, hasEvaluation),
		optionalRef(authorization, hasAuthorization),
		originalCurrency.String(),
		originalMinor,
		settlementCurrency.String(),
		settlementMinor,
		optionalRef(conversion, hasConversion),
		adjustment.FormedAt().UTC(),
		record.RecordedAt.UTC(),
		optionalRef(finalOutcome.Basis, hasFinalOutcome),
		finalRate,
	)
	if err != nil {
		return ports.ChargeAdjustmentSaveOutcomeInvalid, fmt.Errorf("save charge adjustment: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return ports.ChargeAdjustmentAlreadyRecorded, nil
	}
	return ports.ChargeAdjustmentSaved, nil
}

// adjustmentRow 是 charge_adjustment 一行的原始列值，交给重建走形成门。
type adjustmentRow struct {
	charge             string
	kindName           string
	directionName      string
	evaluation         *string
	authorization      *string
	originalCurrency   string
	originalMinor      int64
	settlementCurrency string
	settlementMinor    int64
	conversion         *string
	formedAt           time.Time
	recordedAt         time.Time
	finalOutcome       *string
	finalRate          *int
}

func (row *adjustmentRow) scanTargets() []any {
	return []any{
		&row.charge, &row.kindName, &row.directionName, &row.evaluation, &row.authorization,
		&row.originalCurrency, &row.originalMinor, &row.settlementCurrency, &row.settlementMinor,
		&row.conversion, &row.formedAt, &row.recordedAt, &row.finalOutcome, &row.finalRate,
	}
}

// rebuildChargeAdjustment 让行走 FormChargeAdjustment 回来，不旁路形成门：库上的 CHECK
// 与领域的形成门是同一组判据的两份，读回时再过一次，任一份先松掉都会当场露出来。
func rebuildChargeAdjustment(
	id domain.ChargeAdjustmentID,
	row adjustmentRow,
) (domain.ChargeAdjustment, error) {
	charge, err := domain.NewCustomerChargeID(row.charge)
	if err != nil {
		return domain.ChargeAdjustment{}, err
	}
	kind, err := adjustmentKindFrom(row.kindName)
	if err != nil {
		return domain.ChargeAdjustment{}, err
	}
	direction, err := adjustmentDirectionFrom(row.directionName)
	if err != nil {
		return domain.ChargeAdjustment{}, err
	}
	spec := domain.ChargeAdjustmentSpec{
		ID:        id,
		Charge:    charge,
		Kind:      kind,
		Direction: direction,
		FormedAt:  row.formedAt,
	}
	if row.evaluation != nil {
		if spec.Evaluation, err = domain.NewSellEvaluationReference(*row.evaluation); err != nil {
			return domain.ChargeAdjustment{}, err
		}
	}
	if row.authorization != nil {
		if spec.Authorization, err = domain.NewCommercialAuthorizationReference(*row.authorization); err != nil {
			return domain.ChargeAdjustment{}, err
		}
	}
	if row.finalOutcome != nil && row.finalRate != nil {
		spec.FinalOutcome.RateBps = *row.finalRate
		if spec.FinalOutcome.Basis, err = domain.NewConfirmationBasisReference(*row.finalOutcome); err != nil {
			return domain.ChargeAdjustment{}, err
		}
	}
	if row.conversion != nil {
		if spec.Conversion, err = domain.NewConversionStepReference(*row.conversion); err != nil {
			return domain.ChargeAdjustment{}, err
		}
	}
	if spec.OriginalCurrency, err = domain.NewCurrencyCode(row.originalCurrency); err != nil {
		return domain.ChargeAdjustment{}, err
	}
	if spec.SettlementCurrency, err = domain.NewCurrencyCode(row.settlementCurrency); err != nil {
		return domain.ChargeAdjustment{}, err
	}
	spec.OriginalMinor = row.originalMinor
	spec.SettlementMinor = row.settlementMinor
	return domain.FormChargeAdjustment(spec)
}

func adjustmentKindFrom(raw string) (domain.AdjustmentKind, error) {
	switch raw {
	case domain.PricingCorrection.String():
		return domain.PricingCorrection, nil
	case domain.CommercialConcession.String():
		return domain.CommercialConcession, nil
	case domain.FinalOutcomeRateAdjustment.String():
		return domain.FinalOutcomeRateAdjustment, nil
	default:
		return 0, fmt.Errorf("unknown charge adjustment kind %q", raw)
	}
}
