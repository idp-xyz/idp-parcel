package postgres

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
)

// SeriesPublicationSchedules 是参考序列的公布周期册，按（租户、序列、种类）排版次，读的人取最新一版。
type SeriesPublicationSchedules struct {
	db *bentopg.DB
}

func NewSeriesPublicationSchedules(db *bentopg.DB) (*SeriesPublicationSchedules, error) {
	if db == nil {
		return nil, fmt.Errorf("parcel pricing postgres: db is nil")
	}
	return &SeriesPublicationSchedules{db: db}, nil
}

var _ ports.SeriesPublicationScheduleRegister = (*SeriesPublicationSchedules)(nil)

// SaveSeriesPublicationSchedule 登一版。两拍并发追加同一版次，后到者撞主键，回滚到保存点后按提交后的册再判一次。
func (repository *SeriesPublicationSchedules) SaveSeriesPublicationSchedule(
	ctx context.Context,
	registration ports.SeriesPublicationScheduleRegistration,
) (ports.SeriesPublicationScheduleSaveOutcome, error) {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return "", fmt.Errorf("save series publication schedule: %w", err)
	}
	var known bool
	if err := executor.QueryRow(ctx, `
		SELECT EXISTS (
		    SELECT 1 FROM parcel_pricing.reference_series_version
		     WHERE tenant_id = $1 AND series_id = $2 AND kind = $3)`,
		registration.Tenant.String(), registration.SeriesID, registration.Kind.String()).Scan(&known); err != nil {
		return "", fmt.Errorf("save series publication schedule: %w", err)
	}
	if !known {
		return ports.SeriesPublicationScheduleSeriesUnknown, nil
	}
	for attempt := 0; attempt < 2; attempt++ {
		outcome, retry, err := saveSeriesPublicationScheduleOnce(ctx, executor, registration)
		if err != nil {
			return "", fmt.Errorf("save series publication schedule: %w", err)
		}
		if !retry {
			return outcome, nil
		}
	}
	return "", fmt.Errorf("save series publication schedule: concurrent revisions of %s kept colliding", registration.SeriesID)
}

func saveSeriesPublicationScheduleOnce(
	ctx context.Context,
	executor bentopg.Executor,
	registration ports.SeriesPublicationScheduleRegistration,
) (ports.SeriesPublicationScheduleSaveOutcome, bool, error) {
	var (
		revision, graceDays int
		cadence, timeZone   string
	)
	schedule := registration.Schedule
	err := executor.QueryRow(ctx, `
		SELECT revision, cadence, grace_days, time_zone
		  FROM parcel_pricing.reference_series_publication_schedule
		 WHERE tenant_id = $1 AND series_id = $2 AND kind = $3
		 ORDER BY revision DESC LIMIT 1`,
		registration.Tenant.String(), registration.SeriesID, registration.Kind.String(),
	).Scan(&revision, &cadence, &graceDays, &timeZone)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return "", false, err
	}
	if revision > 0 && cadence == schedule.Cadence().String() && graceDays == schedule.GraceDays() && timeZone == schedule.TimeZone() {
		return ports.SeriesPublicationScheduleReplayed, false, nil
	}
	if _, err := executor.Exec(ctx, "SAVEPOINT series_publication_schedule"); err != nil {
		return "", false, err
	}
	_, err = executor.Exec(ctx, `
		INSERT INTO parcel_pricing.reference_series_publication_schedule
		    (tenant_id, series_id, kind, revision, cadence, grace_days, time_zone, registered_by, registered_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
		registration.Tenant.String(), registration.SeriesID, registration.Kind.String(), revision+1,
		schedule.Cadence().String(), schedule.GraceDays(), schedule.TimeZone(),
		registration.RegisteredBy, registration.RegisteredAt.UTC())
	if err == nil {
		return ports.SeriesPublicationScheduleRegistered, false, nil
	}
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) || pgErr.Code != "23505" {
		return "", false, err
	}
	if _, err := executor.Exec(ctx, "ROLLBACK TO SAVEPOINT series_publication_schedule"); err != nil {
		return "", false, err
	}
	return "", true, nil
}

// currentSchedules 取给定各条序列的公布周期最新一版。没登过的不在答复里。
func currentSchedules(
	ctx context.Context,
	querier bentopg.Querier,
	tenant domain.TenantID,
	seriesIDs, kinds []string,
) (map[coverageKey]domain.SeriesPublicationSchedule, error) {
	rows, err := querier.Query(ctx, `
		SELECT series_id, kind, cadence, grace_days, time_zone
		  FROM parcel_pricing.reference_series_publication_schedule_current
		 WHERE tenant_id = $1
		   AND (series_id, kind) IN (SELECT * FROM unnest($2::text[], $3::text[]))`,
		tenant.String(), seriesIDs, kinds)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	schedules := make(map[coverageKey]domain.SeriesPublicationSchedule, len(seriesIDs))
	for rows.Next() {
		var key coverageKey
		var cadence, timeZone string
		var graceDays int
		if err := rows.Scan(&key.seriesID, &key.kind, &cadence, &graceDays, &timeZone); err != nil {
			return nil, err
		}
		schedule, err := domain.NewSeriesPublicationSchedule(domain.PublicationCadence(cadence), graceDays, timeZone)
		if err != nil {
			return nil, fmt.Errorf("publication schedule of %s/%s: %w", key.seriesID, key.kind, err)
		}
		schedules[key] = schedule
	}
	return schedules, rows.Err()
}
