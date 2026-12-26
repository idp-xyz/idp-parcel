package postgres

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
)

// ChargeCodes 是计价费用代码目录，按（租户、代码）排版次，读的人取最新一版。
type ChargeCodes struct {
	db *bentopg.DB
}

func NewChargeCodes(db *bentopg.DB) (*ChargeCodes, error) {
	if db == nil {
		return nil, fmt.Errorf("parcel pricing postgres: db is nil")
	}
	return &ChargeCodes{db: db}, nil
}

var (
	_ ports.ChargeCodeRegister      = (*ChargeCodes)(nil)
	_ ports.ChargeCodeCatalogue     = (*ChargeCodes)(nil)
	_ ports.ChargeCodeCatalogueRead = (*ChargeCodes)(nil)
)

// SaveChargeCode 登一版。两拍并发追加同一版次，后到者撞主键，回滚到保存点后按提交后的目录再判一次：赢家与这一份同名就是重放。
// 照着的已不是最新一版的答冲突，不追加。
func (repository *ChargeCodes) SaveChargeCode(
	ctx context.Context,
	tenant domain.TenantID,
	registration domain.ChargeCodeRegistration,
	at time.Time,
) (ports.ChargeCodeSaveOutcome, error) {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return "", fmt.Errorf("save charge code: %w", err)
	}
	for attempt := 0; attempt < 2; attempt++ {
		outcome, retry, err := repository.saveOnce(ctx, executor, tenant, registration, at)
		if err != nil {
			return "", fmt.Errorf("save charge code: %w", err)
		}
		if !retry {
			return outcome, nil
		}
	}
	return "", fmt.Errorf("save charge code: concurrent revisions of %s kept colliding", registration.Code())
}

func (repository *ChargeCodes) saveOnce(
	ctx context.Context,
	executor bentopg.Executor,
	tenant domain.TenantID,
	registration domain.ChargeCodeRegistration,
	at time.Time,
) (ports.ChargeCodeSaveOutcome, bool, error) {
	var (
		latestRevision int
		latestName     *string
	)
	err := executor.QueryRow(ctx, `
		SELECT revision, name
		  FROM parcel_pricing.charge_code
		 WHERE tenant_id = $1 AND charge_code = $2
		 ORDER BY revision DESC LIMIT 1`,
		tenant.String(), registration.Code().String()).Scan(&latestRevision, &latestName)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return "", false, err
	}
	if latestName != nil && *latestName == registration.Name().String() {
		return ports.ChargeCodeReplayed, false, nil
	}
	if !registration.Seen().Allows(latestRevision) {
		return ports.ChargeCodeConflict, false, nil
	}
	if _, err := executor.Exec(ctx, "SAVEPOINT charge_code"); err != nil {
		return "", false, err
	}
	_, err = executor.Exec(ctx, `
		INSERT INTO parcel_pricing.charge_code (tenant_id, charge_code, revision, name, registered_at)
		VALUES ($1, $2, $3, $4, $5)`,
		tenant.String(), registration.Code().String(), latestRevision+1, registration.Name().String(), at.UTC())
	if err == nil {
		return ports.ChargeCodeRegistered, false, nil
	}
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) || pgErr.Code != "23505" {
		return "", false, err
	}
	if _, err := executor.Exec(ctx, "ROLLBACK TO SAVEPOINT charge_code"); err != nil {
		return "", false, err
	}
	return "", true, nil
}

func (repository *ChargeCodes) UncataloguedChargeCodes(ctx context.Context, tenant domain.TenantID, codes []string) ([]string, error) {
	if len(codes) == 0 {
		return nil, nil
	}
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("uncatalogued charge codes: %w", err)
	}
	rows, err := querier.Query(ctx, `
		SELECT DISTINCT charge_code FROM parcel_pricing.charge_code
		 WHERE tenant_id = $1 AND charge_code = ANY($2)`, tenant.String(), codes)
	if err != nil {
		return nil, fmt.Errorf("uncatalogued charge codes: %w", err)
	}
	defer rows.Close()
	found := map[string]struct{}{}
	for rows.Next() {
		var code string
		if err := rows.Scan(&code); err != nil {
			return nil, fmt.Errorf("uncatalogued charge codes: %w", err)
		}
		found[code] = struct{}{}
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("uncatalogued charge codes: %w", err)
	}
	var missing []string
	for _, code := range codes {
		if _, ok := found[code]; !ok {
			missing = append(missing, code)
		}
	}
	return missing, nil
}

func (repository *ChargeCodes) ListChargeCodes(ctx context.Context, tenant domain.TenantID) ([]ports.ChargeCodeEntry, error) {
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("list charge codes: %w", err)
	}
	rows, err := querier.Query(ctx, `
		SELECT charge_code, COALESCE(name, ''), revision, registered_at
		  FROM parcel_pricing.charge_code_current
		 WHERE tenant_id = $1
		 ORDER BY charge_code`, tenant.String())
	if err != nil {
		return nil, fmt.Errorf("list charge codes: %w", err)
	}
	defer rows.Close()
	entries := []ports.ChargeCodeEntry{}
	for rows.Next() {
		var entry ports.ChargeCodeEntry
		if err := rows.Scan(&entry.Code, &entry.Name, &entry.Revision, &entry.RegisteredAt); err != nil {
			return nil, fmt.Errorf("list charge codes: %w", err)
		}
		entry.RegisteredAt = entry.RegisteredAt.UTC()
		entries = append(entries, entry)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list charge codes: %w", err)
	}
	return entries, nil
}
