package postgres

import (
	"context"
	"fmt"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// OperatingConversions 是经营核算换算册。一户一种本位币：再登别的本位币、或给同一种外币换一条序列，都答冲突、不覆盖。
type OperatingConversions struct {
	db *bentopg.DB
}

func NewOperatingConversions(db *bentopg.DB) (*OperatingConversions, error) {
	if db == nil {
		return nil, fmt.Errorf("settlement accounting postgres: db is nil")
	}
	return &OperatingConversions{db: db}, nil
}

var _ ports.OperatingConversionStore = (*OperatingConversions)(nil)

func (repository *OperatingConversions) ListOperatingConversions(
	ctx context.Context,
	tenant domain.TenantID,
) ([]domain.OperatingConversion, error) {
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("list operating conversions: %w", err)
	}
	rows, err := querier.Query(ctx,
		`SELECT from_currency, reporting_currency, series_id
		   FROM settlement_accounting.operating_conversion
		  WHERE tenant_id = $1
		  ORDER BY from_currency`,
		tenant.String())
	if err != nil {
		return nil, fmt.Errorf("list operating conversions: %w", err)
	}
	defer rows.Close()
	conversions := []domain.OperatingConversion{}
	for rows.Next() {
		var from, reporting, series string
		if err := rows.Scan(&from, &reporting, &series); err != nil {
			return nil, fmt.Errorf("list operating conversions: %w", err)
		}
		conversion, err := domain.NewOperatingConversion(from, reporting, series)
		if err != nil {
			return nil, fmt.Errorf("list operating conversions: %w", err)
		}
		conversions = append(conversions, conversion)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list operating conversions: %w", err)
	}
	return conversions, nil
}

func (repository *OperatingConversions) SaveOperatingConversion(
	ctx context.Context,
	tenant domain.TenantID,
	conversion domain.OperatingConversion,
	at time.Time,
) (ports.CatalogueRegistrationEffect, error) {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return 0, fmt.Errorf("save operating conversion: %w", err)
	}
	existing, err := repository.ListOperatingConversions(ctx, tenant)
	if err != nil {
		return 0, fmt.Errorf("save operating conversion: %w", err)
	}
	for _, row := range existing {
		if row.Reporting() != conversion.Reporting() {
			return ports.CatalogueConflict, nil
		}
		if row.From() == conversion.From() {
			if row.Series() == conversion.Series() {
				return ports.CatalogueReplay, nil
			}
			return ports.CatalogueConflict, nil
		}
	}
	// 本位币一户一行（迁移 0075）。先占这一行，再读回此刻在册的那一种：两笔带着不同本位币同时登时，后一笔等前一笔提交，
	// 读回的是前一笔的本位币，照常答冲突，不撞外键答成裸错误。
	if _, err := executor.Exec(ctx,
		`INSERT INTO settlement_accounting.operating_reporting_currency (tenant_id, reporting_currency, recorded_at)
		 VALUES ($1, $2, $3)
		 ON CONFLICT DO NOTHING`,
		tenant.String(), conversion.Reporting(), at.UTC()); err != nil {
		return 0, fmt.Errorf("save operating conversion: reporting currency: %w", err)
	}
	var reporting string
	if err := executor.QueryRow(ctx,
		`SELECT reporting_currency FROM settlement_accounting.operating_reporting_currency WHERE tenant_id = $1`,
		tenant.String()).Scan(&reporting); err != nil {
		return 0, fmt.Errorf("save operating conversion: reporting currency: %w", err)
	}
	if reporting != conversion.Reporting() {
		return ports.CatalogueConflict, nil
	}
	tag, err := executor.Exec(ctx,
		`INSERT INTO settlement_accounting.operating_conversion
			(tenant_id, from_currency, reporting_currency, series_id, recorded_at)
		 VALUES ($1, $2, $3, $4, $5)
		 ON CONFLICT DO NOTHING`,
		tenant.String(), conversion.From(), conversion.Reporting(), conversion.Series(), at.UTC())
	if err != nil {
		return 0, fmt.Errorf("save operating conversion: %w", err)
	}
	if tag.RowsAffected() == 1 {
		return ports.CatalogueRegistered, nil
	}
	// 并发里另一笔先落了同一种外币：按落下的那一行重判。
	return repository.SaveOperatingConversion(ctx, tenant, conversion, at)
}
