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

// SupplierCostAdjustments 实现 ports.SupplierCostAdjustmentStore：承运商调整成本落
// settlement_accounting.supplier_cost_adjustment，一笔一行；内容登下之后不改，只有撤下的原因、人与时刻会被写一次。
type SupplierCostAdjustments struct {
	db *bentopg.DB
}

func NewSupplierCostAdjustments(db *bentopg.DB) (*SupplierCostAdjustments, error) {
	if db == nil {
		return nil, fmt.Errorf("settlement accounting postgres: db is nil")
	}
	return &SupplierCostAdjustments{db: db}, nil
}

var _ ports.SupplierCostAdjustmentStore = (*SupplierCostAdjustments)(nil)

const supplierCostAdjustmentColumns = `version, supplier_ref, parcel_ids, declaration_ref, incurred_at, fee_item, kind, basis, currency, amount_minor,
	original, entered_by, registered_at, withdrawal_reason, withdrawn_by, withdrawn_at`

func (store *SupplierCostAdjustments) FindSupplierCostAdjustment(ctx context.Context, tenant domain.TenantID, version domain.SupplierCostVersionID) (domain.SupplierCostAdjustment, bool, error) {
	querier, err := store.db.ReadExecutor(ctx)
	if err != nil {
		return domain.SupplierCostAdjustment{}, false, fmt.Errorf("find supplier cost adjustment: %w", err)
	}
	adjustment, err := scanSupplierCostAdjustment(querier.QueryRow(ctx,
		`SELECT `+supplierCostAdjustmentColumns+`
		   FROM settlement_accounting.supplier_cost_adjustment
		  WHERE tenant_id = $1 AND version = $2`,
		tenant.String(), version.String()))
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.SupplierCostAdjustment{}, false, nil
	}
	if err != nil {
		return domain.SupplierCostAdjustment{}, false, fmt.Errorf("find supplier cost adjustment: %w", err)
	}
	return adjustment, true, nil
}

// LockSupplierCostAdjustment 以 FOR UPDATE 读回一笔。行锁而不是咨询锁：要排队的只有碰同一笔调整成本的撤下与审核。
func (store *SupplierCostAdjustments) LockSupplierCostAdjustment(ctx context.Context, tenant domain.TenantID, version domain.SupplierCostVersionID) (domain.SupplierCostAdjustment, bool, error) {
	executor, err := store.db.RequireExecutor(ctx)
	if err != nil {
		return domain.SupplierCostAdjustment{}, false, fmt.Errorf("lock supplier cost adjustment: %w", err)
	}
	adjustment, err := scanSupplierCostAdjustment(executor.QueryRow(ctx,
		`SELECT `+supplierCostAdjustmentColumns+`
		   FROM settlement_accounting.supplier_cost_adjustment
		  WHERE tenant_id = $1 AND version = $2
		    FOR UPDATE`,
		tenant.String(), version.String()))
	if errors.Is(err, pgx.ErrNoRows) {
		return domain.SupplierCostAdjustment{}, false, nil
	}
	if err != nil {
		return domain.SupplierCostAdjustment{}, false, fmt.Errorf("lock supplier cost adjustment: %w", err)
	}
	return adjustment, true, nil
}

// InsertSupplierCostAdjustment 落一笔。同一标识已经登过即交回假：主键撞了不是错误。
func (store *SupplierCostAdjustments) InsertSupplierCostAdjustment(ctx context.Context, tenant domain.TenantID, adjustment domain.SupplierCostAdjustment) (bool, error) {
	executor, err := store.db.RequireExecutor(ctx)
	if err != nil {
		return false, fmt.Errorf("insert supplier cost adjustment: %w", err)
	}
	currency, amount := adjustment.Amount()
	parcels := make([]string, 0, len(adjustment.Parcels()))
	for _, parcel := range adjustment.Parcels() {
		parcels = append(parcels, parcel.String())
	}
	var incurredAt *time.Time
	if at := adjustment.IncurredAt(); !at.IsZero() {
		incurredAt = &at
	}
	tag, err := executor.Exec(ctx,
		`INSERT INTO settlement_accounting.supplier_cost_adjustment
		     (tenant_id, version, supplier_ref, parcel_ids, declaration_ref, incurred_at, fee_item, kind, basis,
		      currency, amount_minor, original, entered_by, registered_at)
		 VALUES ($1, $2, $3, $4, NULLIF($5, ''), $6, $7, $8, $9, $10, $11, $12, $13, $14)
		 ON CONFLICT (tenant_id, version) DO NOTHING`,
		tenant.String(), adjustment.Version().String(), adjustment.Supplier().String(), parcels,
		adjustment.Declaration(), incurredAt,
		adjustment.FeeItem().String(), adjustment.Kind().String(), adjustment.Basis(), currency.String(), amount,
		adjustment.Original(), adjustment.EnteredBy(), adjustment.RegisteredAt())
	if err != nil {
		return false, fmt.Errorf("insert supplier cost adjustment: %w", err)
	}
	return tag.RowsAffected() == 1, nil
}

// WithdrawSupplierCostAdjustment 写撤下的原因、人与时刻。条件在同一条语句里再守一遍：还没撤过，且没有审核应付依着它。
// 与并发审核之间的先后靠 LockSupplierCostAdjustment 排，不靠这一条——未提交的应付它看不见。
func (store *SupplierCostAdjustments) WithdrawSupplierCostAdjustment(ctx context.Context, tenant domain.TenantID, adjustment domain.SupplierCostAdjustment) (ports.SupplierCostAdjustmentWithdrawOutcome, error) {
	executor, err := store.db.RequireExecutor(ctx)
	if err != nil {
		return ports.SupplierCostAdjustmentWithdrawOutcomeInvalid, fmt.Errorf("withdraw supplier cost adjustment: %w", err)
	}
	withdrawal, withdrawn := adjustment.Withdrawal()
	if !withdrawn {
		return ports.SupplierCostAdjustmentWithdrawOutcomeInvalid, fmt.Errorf("withdraw supplier cost adjustment: the adjustment carries no withdrawal")
	}
	tag, err := executor.Exec(ctx,
		`UPDATE settlement_accounting.supplier_cost_adjustment AS adjustment
		    SET withdrawal_reason = $3, withdrawn_by = $4, withdrawn_at = $5
		  WHERE adjustment.tenant_id = $1 AND adjustment.version = $2 AND adjustment.withdrawn_at IS NULL
		    AND NOT EXISTS (
		        SELECT 1
		          FROM settlement_accounting.audited_payable AS payable
		         WHERE payable.tenant_id = adjustment.tenant_id
		           AND payable.expected_version = adjustment.version)`,
		tenant.String(), adjustment.Version().String(), withdrawal.Reason, withdrawal.WithdrawnBy, withdrawal.WithdrawnAt)
	if err != nil {
		return ports.SupplierCostAdjustmentWithdrawOutcomeInvalid, fmt.Errorf("withdraw supplier cost adjustment: %w", err)
	}
	if tag.RowsAffected() == 1 {
		return ports.SupplierCostAdjustmentWithdrawn, nil
	}
	return ports.SupplierCostAdjustmentNotWithdrawable, nil
}

func (store *SupplierCostAdjustments) HasPayableOnSupplierCostAdjustment(ctx context.Context, tenant domain.TenantID, version domain.SupplierCostVersionID) (bool, error) {
	querier, err := store.db.ReadExecutor(ctx)
	if err != nil {
		return false, fmt.Errorf("payable on supplier cost adjustment: %w", err)
	}
	var relied bool
	if err := querier.QueryRow(ctx,
		`SELECT EXISTS (
		     SELECT 1
		       FROM settlement_accounting.audited_payable
		      WHERE tenant_id = $1 AND expected_version = $2)`,
		tenant.String(), version.String()).Scan(&relied); err != nil {
		return false, fmt.Errorf("payable on supplier cost adjustment: %w", err)
	}
	return relied, nil
}

// StandingCustomsFee 答一个报关批次已有的报关费。报关收费发生项的范围就是申报单元，凭它从预期成本找回批次。
func (store *SupplierCostAdjustments) StandingCustomsFee(ctx context.Context, tenant domain.TenantID, declaration string) (ports.StandingCustomsFee, error) {
	querier, err := store.db.ReadExecutor(ctx)
	if err != nil {
		return ports.StandingCustomsFee{}, fmt.Errorf("standing customs fee: %w", err)
	}
	var standing ports.StandingCustomsFee
	if err := querier.QueryRow(ctx,
		`SELECT EXISTS (
		     SELECT 1
		       FROM customs_compliance.customs_charge_occurrence AS charge
		       JOIN settlement_accounting.supplier_expected_cost AS cost
		         ON cost.tenant_id = charge.tenant_id
		        AND cost.occurrence_id = charge.occurrence_ref
		        AND cost.occurrence_version = charge.validity_version
		      WHERE charge.tenant_id = $1 AND charge.scope_ref = $2
		        AND NOT cost.withdrawn
		        AND NOT EXISTS (SELECT 1 FROM settlement_accounting.supplier_expected_cost AS later
		                         WHERE later.tenant_id = cost.tenant_id AND later.prior_version = cost.version)),
		        COALESCE((SELECT manual.version
		                    FROM settlement_accounting.supplier_cost_adjustment AS manual
		                   WHERE manual.tenant_id = $1 AND manual.declaration_ref = $2
		                     AND manual.kind = 'CUSTOMS_FEE' AND manual.withdrawn_at IS NULL), '')`,
		tenant.String(), declaration).Scan(&standing.Evaluated, &standing.Manual); err != nil {
		return ports.StandingCustomsFee{}, fmt.Errorf("standing customs fee: %w", err)
	}
	return standing, nil
}

// ListSupplierCostAdjustments 按登记时刻从新到旧交回，各格空着即不按它筛。
func (store *SupplierCostAdjustments) ListSupplierCostAdjustments(
	ctx context.Context, tenant domain.TenantID, filter ports.SupplierCostAdjustmentFilter, limit int,
) ([]domain.SupplierCostAdjustment, error) {
	if limit <= 0 {
		return nil, fmt.Errorf("list supplier cost adjustments: limit must be positive")
	}
	querier, err := store.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("list supplier cost adjustments: %w", err)
	}
	rows, err := querier.Query(ctx,
		`SELECT `+supplierCostAdjustmentColumns+`
		   FROM settlement_accounting.supplier_cost_adjustment
		  WHERE tenant_id = $1 AND ($2 = '' OR parcel_ids @> ARRAY[$2]) AND ($3 = '' OR supplier_ref = $3)
		    AND (cardinality($4::text[]) = 0 OR declaration_ref = ANY($4))
		  ORDER BY registered_at DESC, version
		  LIMIT $5`,
		tenant.String(), filter.Parcel, filter.Supplier, append([]string{}, filter.Declarations...), limit)
	if err != nil {
		return nil, fmt.Errorf("list supplier cost adjustments: %w", err)
	}
	defer rows.Close()
	adjustments := []domain.SupplierCostAdjustment{}
	for rows.Next() {
		adjustment, err := scanSupplierCostAdjustment(rows)
		if err != nil {
			return nil, fmt.Errorf("list supplier cost adjustments: %w", err)
		}
		adjustments = append(adjustments, adjustment)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list supplier cost adjustments: %w", err)
	}
	return adjustments, nil
}

type supplierCostAdjustmentRow interface {
	Scan(dest ...any) error
}

func scanSupplierCostAdjustment(row supplierCostAdjustmentRow) (domain.SupplierCostAdjustment, error) {
	none := domain.SupplierCostAdjustment{}
	var version, supplier, feeItem, kind, currency string
	var parcels []string
	var declaration *string
	var incurredAt *time.Time
	var spec domain.SupplierCostAdjustmentSpec
	var reason, withdrawnBy *string
	var withdrawnAt *time.Time
	if err := row.Scan(&version, &supplier, &parcels, &declaration, &incurredAt, &feeItem, &kind, &spec.Basis, &currency, &spec.AmountMinor,
		&spec.Original, &spec.EnteredBy, &spec.RegisteredAt, &reason, &withdrawnBy, &withdrawnAt); err != nil {
		return none, err
	}
	var err error
	if spec.Version, err = domain.NewSupplierCostVersionID(version); err != nil {
		return none, err
	}
	if spec.Supplier, err = domain.NewSupplierPartyReference(supplier); err != nil {
		return none, err
	}
	for _, raw := range parcels {
		parcel, err := domain.NewParcelReference(raw)
		if err != nil {
			return none, err
		}
		spec.Parcels = append(spec.Parcels, parcel)
	}
	if declaration != nil {
		spec.Declaration = *declaration
	}
	if incurredAt != nil {
		spec.IncurredAt = *incurredAt
	}
	if spec.FeeItem, err = domain.NewFeeItemReference(feeItem); err != nil {
		return none, err
	}
	if spec.Kind, err = domain.SupplierCostAdjustmentKindFromName(kind); err != nil {
		return none, err
	}
	if spec.Currency, err = domain.NewCurrencyCode(currency); err != nil {
		return none, err
	}
	var withdrawal domain.SupplierCostAdjustmentWithdrawal
	if withdrawnAt != nil && reason != nil && withdrawnBy != nil {
		withdrawal = domain.SupplierCostAdjustmentWithdrawal{Reason: *reason, WithdrawnBy: *withdrawnBy, WithdrawnAt: withdrawnAt.UTC()}
	}
	return domain.RehydrateSupplierCostAdjustment(spec, withdrawal)
}
