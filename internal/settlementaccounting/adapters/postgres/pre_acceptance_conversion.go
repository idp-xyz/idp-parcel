package postgres

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// PreAcceptanceConversions 实现 ports.PreAcceptanceConversionBook：读受理前估价留痕与 SELL 评价请求册，写转出册。
type PreAcceptanceConversions struct {
	db *bentopg.DB
}

func NewPreAcceptanceConversions(db *bentopg.DB) (*PreAcceptanceConversions, error) {
	if db == nil {
		return nil, fmt.Errorf("settlement accounting postgres: db is nil")
	}
	return &PreAcceptanceConversions{db: db}, nil
}

var _ ports.PreAcceptanceConversionBook = (*PreAcceptanceConversions)(nil)
var _ ports.OccupationShareReleaseBook = (*PreAcceptanceConversions)(nil)

// ParcelOfCharge 经 SELL 评价请求册上的费用标识回找包裹：只有形成了费用的请求带费用标识（表上 CHECK）。
func (book *PreAcceptanceConversions) ParcelOfCharge(
	ctx context.Context,
	tenant domain.TenantID,
	charge domain.CustomerChargeID,
) (string, bool, error) {
	querier, err := book.db.ReadExecutor(ctx)
	if err != nil {
		return "", false, fmt.Errorf("parcel of charge: %w", err)
	}
	var parcel string
	err = querier.QueryRow(ctx,
		`SELECT request.parcel_id
		   FROM settlement_accounting.sell_request_charge AS formed
		   JOIN settlement_accounting.sell_evaluation_request AS request USING (tenant_id, request_id)
		  WHERE tenant_id = $1
		    AND formed.charge_id = $2`,
		tenant.String(),
		charge.String(),
	).Scan(&parcel)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, fmt.Errorf("parcel of charge: %w", err)
	}
	return parcel, true, nil
}

// ParcelShares 把留痕里逐件试算平铺成（控制请求，该件合计）。一份留痕里同一件包裹出现多次只会是申报重复，合计相加——
// 一次控制占用的金额本就是各行合计之和，份额之和因此仍等于原金额。
func (book *PreAcceptanceConversions) ParcelShares(
	ctx context.Context,
	tenant domain.TenantID,
	scope domain.SettlementScope,
	parcel string,
) ([]ports.ParcelShare, error) {
	querier, err := book.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("parcel shares: %w", err)
	}
	rows, err := querier.Query(ctx,
		`SELECT trace.control_request_id, SUM((trial->>'totalMinor')::bigint)::bigint
		   FROM settlement_accounting.pre_acceptance_estimate_trace AS trace
		  CROSS JOIN LATERAL jsonb_array_elements(trace.trials) AS trial
		  WHERE trace.tenant_id = $1
		    AND trace.legal_entity = $2
		    AND trace.account_id = $3
		    AND trace.currency = $4
		    AND trial->>'parcel' = $5
		  GROUP BY trace.control_request_id
		  ORDER BY trace.control_request_id`,
		tenant.String(),
		scope.LegalEntity().String(),
		scope.Account().String(),
		scope.Currency().String(),
		parcel,
	)
	if err != nil {
		return nil, fmt.Errorf("parcel shares: %w", err)
	}
	defer rows.Close()

	var shares []ports.ParcelShare
	for rows.Next() {
		var requestID string
		var share int64
		if err := rows.Scan(&requestID, &share); err != nil {
			return nil, fmt.Errorf("parcel shares: %w", err)
		}
		id, err := domain.NewControlRequestID(requestID)
		if err != nil {
			return nil, fmt.Errorf("parcel shares: %w", err)
		}
		shares = append(shares, ports.ParcelShare{RequestID: id, ShareMinor: share})
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("parcel shares: %w", err)
	}
	return shares, nil
}

// RecordConversion 插一行转出；键撞上即已转过，不覆盖先到者的金额与触发费用。
func (book *PreAcceptanceConversions) RecordConversion(
	ctx context.Context,
	tenant domain.TenantID,
	scope domain.SettlementScope,
	requestID domain.ControlRequestID,
	parcel string,
	kind ports.OccupationKind,
	minor int64,
	charge domain.CustomerChargeID,
	convertedAt time.Time,
) (bool, error) {
	if kind.String() == "" {
		return false, fmt.Errorf("record conversion: occupation kind is required")
	}
	executor, err := book.db.RequireExecutor(ctx)
	if err != nil {
		return false, fmt.Errorf("record conversion: %w", err)
	}
	tag, err := executor.Exec(ctx,
		`INSERT INTO settlement_accounting.pre_acceptance_control_conversion
			(tenant_id, legal_entity, account_id, currency, control_request_id,
			 parcel_id, occupation_kind, converted_minor, charge_id, converted_at)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
		 ON CONFLICT ON CONSTRAINT pre_acceptance_control_conversion_pkey DO NOTHING`,
		tenant.String(),
		scope.LegalEntity().String(),
		scope.Account().String(),
		scope.Currency().String(),
		requestID.String(),
		parcel,
		kind.String(),
		minor,
		charge.String(),
		convertedAt.UTC(),
	)
	if err != nil {
		return false, fmt.Errorf("record conversion: %w", err)
	}
	return tag.RowsAffected() == 1, nil
}

// ParcelOccupations 与 ParcelShares 读同一份留痕、同一种平铺，只是不限作用域：按包裹把它挂着份额的各作用域都找出来。
func (book *PreAcceptanceConversions) ParcelOccupations(
	ctx context.Context,
	tenant domain.TenantID,
	parcel string,
) ([]ports.ParcelOccupation, error) {
	querier, err := book.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("parcel occupations: %w", err)
	}
	rows, err := querier.Query(ctx,
		`SELECT trace.legal_entity, trace.account_id, trace.currency, trace.control_request_id,
		        SUM((trial->>'totalMinor')::bigint)::bigint
		   FROM settlement_accounting.pre_acceptance_estimate_trace AS trace
		  CROSS JOIN LATERAL jsonb_array_elements(trace.trials) AS trial
		  WHERE trace.tenant_id = $1
		    AND trial->>'parcel' = $2
		  GROUP BY trace.legal_entity, trace.account_id, trace.currency, trace.control_request_id
		  ORDER BY trace.legal_entity, trace.account_id, trace.currency, trace.control_request_id`,
		tenant.String(),
		parcel,
	)
	if err != nil {
		return nil, fmt.Errorf("parcel occupations: %w", err)
	}
	defer rows.Close()

	var occupations []ports.ParcelOccupation
	for rows.Next() {
		var legalEntity, account, currency, requestID string
		var share int64
		if err := rows.Scan(&legalEntity, &account, &currency, &requestID, &share); err != nil {
			return nil, fmt.Errorf("parcel occupations: %w", err)
		}
		entity, err := domain.NewLegalEntityReference(legalEntity)
		if err != nil {
			return nil, fmt.Errorf("parcel occupations: %w", err)
		}
		accountID, err := domain.NewSettlementAccountID(account)
		if err != nil {
			return nil, fmt.Errorf("parcel occupations: %w", err)
		}
		code, err := domain.NewCurrencyCode(currency)
		if err != nil {
			return nil, fmt.Errorf("parcel occupations: %w", err)
		}
		scope, err := domain.NewSettlementScope(entity, accountID, code)
		if err != nil {
			return nil, fmt.Errorf("parcel occupations: %w", err)
		}
		id, err := domain.NewControlRequestID(requestID)
		if err != nil {
			return nil, fmt.Errorf("parcel occupations: %w", err)
		}
		occupations = append(occupations, ports.ParcelOccupation{Scope: scope, RequestID: id, ShareMinor: share})
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("parcel occupations: %w", err)
	}
	return occupations, nil
}

// RecordShareRelease 插一行放掉；键撞上即这一份已经离开过占用（转出过或放过），不覆盖先到者。
func (book *PreAcceptanceConversions) RecordShareRelease(
	ctx context.Context,
	tenant domain.TenantID,
	scope domain.SettlementScope,
	requestID domain.ControlRequestID,
	parcel string,
	kind ports.OccupationKind,
	minor int64,
	basis string,
	releasedAt time.Time,
) (bool, error) {
	if kind.String() == "" || strings.TrimSpace(basis) == "" {
		return false, fmt.Errorf("record share release: occupation kind and release basis are required")
	}
	executor, err := book.db.RequireExecutor(ctx)
	if err != nil {
		return false, fmt.Errorf("record share release: %w", err)
	}
	tag, err := executor.Exec(ctx,
		`INSERT INTO settlement_accounting.pre_acceptance_control_conversion
			(tenant_id, legal_entity, account_id, currency, control_request_id,
			 parcel_id, occupation_kind, converted_minor, disposition, release_basis, converted_at)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'RELEASED', $9, $10)
		 ON CONFLICT ON CONSTRAINT pre_acceptance_control_conversion_pkey DO NOTHING`,
		tenant.String(),
		scope.LegalEntity().String(),
		scope.Account().String(),
		scope.Currency().String(),
		requestID.String(),
		parcel,
		kind.String(),
		minor,
		basis,
		releasedAt.UTC(),
	)
	if err != nil {
		return false, fmt.Errorf("record share release: %w", err)
	}
	return tag.RowsAffected() == 1, nil
}
