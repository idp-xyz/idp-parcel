package postgres

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/customscompliance/ports"
)

// 辖区覆盖册（jurisdiction_coverage）的写口与读口。纪律同 case_requirement_registry.go：写口不 UPSERT、无环境事务即拒；
// 一版一行，换名单是登一版起点更晚的新版。某一刻生效的是起点不晚于那一刻的最新一版。

// JurisdictionCoverages 实现辖区覆盖册的四只口。
type JurisdictionCoverages struct {
	db *bentopg.DB
}

func NewJurisdictionCoverages(db *bentopg.DB) (*JurisdictionCoverages, error) {
	if db == nil {
		return nil, fmt.Errorf("customs compliance postgres: db is nil")
	}
	return &JurisdictionCoverages{db: db}, nil
}

var (
	_ ports.JurisdictionCoverageRegistry  = (*JurisdictionCoverages)(nil)
	_ ports.JurisdictionCoverageVersions  = (*JurisdictionCoverages)(nil)
	_ ports.JurisdictionCoverageInForce   = (*JurisdictionCoverages)(nil)
	_ ports.JurisdictionCoverageCatalogue = (*JurisdictionCoverages)(nil)
)

func (registry *JurisdictionCoverages) RegisterJurisdictionCoverage(
	ctx context.Context,
	tenant domain.TenantID,
	coverage domain.JurisdictionCoverage,
	registeredBy string,
) (ports.CaseConfigurationSaveOutcome, error) {
	if strings.TrimSpace(tenant.String()) == "" || coverage.Jurisdiction().String() == "" {
		return ports.CaseConfigurationSaveOutcomeInvalid, fmt.Errorf("register jurisdiction coverage: the key is incomplete")
	}
	executor, err := registry.db.RequireExecutor(ctx)
	if err != nil {
		return ports.CaseConfigurationSaveOutcomeInvalid, fmt.Errorf("register jurisdiction coverage: %w", err)
	}
	var registrant *string
	if strings.TrimSpace(registeredBy) != "" {
		registrant = &registeredBy
	}
	tag, err := executor.Exec(ctx,
		`INSERT INTO customs_compliance.jurisdiction_coverage
			(tenant_id, jurisdiction_ref, applies_from, countries, basis, registered_by)
		 VALUES ($1, $2, $3, $4, $5, $6)
		 ON CONFLICT (tenant_id, jurisdiction_ref, applies_from) DO NOTHING`,
		tenant.String(),
		coverage.Jurisdiction().String(),
		coverage.AppliesFrom(),
		coverage.Countries(),
		coverage.Basis(),
		registrant,
	)
	if err != nil {
		return ports.CaseConfigurationSaveOutcomeInvalid, fmt.Errorf("register jurisdiction coverage: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return ports.CaseConfigurationAlreadyRegistered, nil
	}
	return ports.CaseConfigurationRegistered, nil
}

func (registry *JurisdictionCoverages) LoadJurisdictionCoverage(
	ctx context.Context,
	tenant domain.TenantID,
	jurisdiction domain.RegulatoryJurisdictionReference,
	appliesFrom time.Time,
) (domain.JurisdictionCoverage, bool, error) {
	none := domain.JurisdictionCoverage{}
	if strings.TrimSpace(tenant.String()) == "" || jurisdiction.String() == "" || appliesFrom.IsZero() {
		return none, false, fmt.Errorf("load jurisdiction coverage: the key is incomplete")
	}
	querier, err := registry.db.ReadExecutor(ctx)
	if err != nil {
		return none, false, fmt.Errorf("load jurisdiction coverage: %w", err)
	}
	var countries []string
	var basis string
	err = querier.QueryRow(ctx,
		`SELECT countries, basis
		   FROM customs_compliance.jurisdiction_coverage
		  WHERE tenant_id = $1 AND jurisdiction_ref = $2 AND applies_from = $3`,
		tenant.String(), jurisdiction.String(), appliesFrom).Scan(&countries, &basis)
	if errors.Is(err, pgx.ErrNoRows) {
		return none, false, nil
	}
	if err != nil {
		return none, false, fmt.Errorf("load jurisdiction coverage: %w", err)
	}
	coverage, err := domain.NewJurisdictionCoverage(jurisdiction, appliesFrom, countries, basis)
	if err != nil {
		return none, false, fmt.Errorf("load jurisdiction coverage: %w", err)
	}
	return coverage, true, nil
}

func (registry *JurisdictionCoverages) JurisdictionCoveragesInForce(
	ctx context.Context,
	tenant domain.TenantID,
	at time.Time,
) (map[string]domain.JurisdictionCoverage, error) {
	if strings.TrimSpace(tenant.String()) == "" || at.IsZero() {
		return nil, fmt.Errorf("jurisdiction coverages in force: the tenant or the instant is missing")
	}
	querier, err := registry.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("jurisdiction coverages in force: %w", err)
	}
	rows, err := querier.Query(ctx,
		`SELECT DISTINCT ON (jurisdiction_ref) jurisdiction_ref, applies_from, countries, basis
		   FROM customs_compliance.jurisdiction_coverage
		  WHERE tenant_id = $1 AND applies_from <= $2
		  ORDER BY jurisdiction_ref, applies_from DESC`,
		tenant.String(), at)
	if err != nil {
		return nil, fmt.Errorf("jurisdiction coverages in force: %w", err)
	}
	defer rows.Close()
	inForce := map[string]domain.JurisdictionCoverage{}
	for rows.Next() {
		coverage, err := scanJurisdictionCoverage(rows)
		if err != nil {
			return nil, fmt.Errorf("jurisdiction coverages in force: %w", err)
		}
		inForce[coverage.Jurisdiction().String()] = coverage
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("jurisdiction coverages in force: %w", err)
	}
	return inForce, nil
}

func (registry *JurisdictionCoverages) ListJurisdictionCoverages(
	ctx context.Context,
	tenant domain.TenantID,
	at time.Time,
	limit int,
) ([]ports.JurisdictionCoverageEntry, error) {
	if strings.TrimSpace(tenant.String()) == "" || at.IsZero() {
		return nil, fmt.Errorf("list jurisdiction coverages: the tenant or the instant is missing")
	}
	if limit <= 0 {
		return nil, fmt.Errorf("list jurisdiction coverages: limit must be positive, got %d", limit)
	}
	querier, err := registry.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("list jurisdiction coverages: %w", err)
	}
	// 生效的一版是起点不晚于 at 的各版里起点最晚的那一个；起点在 at 之后的是还没生效的新版，照列、不标生效。
	rows, err := querier.Query(ctx,
		`SELECT jurisdiction_ref, applies_from, countries, basis,
		        COALESCE(registered_by, ''), registered_at,
		        applies_from = max(applies_from) FILTER (WHERE applies_from <= $2) OVER (PARTITION BY jurisdiction_ref)
		   FROM customs_compliance.jurisdiction_coverage
		  WHERE tenant_id = $1
		  ORDER BY jurisdiction_ref, applies_from DESC
		  LIMIT $3`,
		tenant.String(), at, limit)
	if err != nil {
		return nil, fmt.Errorf("list jurisdiction coverages: %w", err)
	}
	defer rows.Close()
	entries := []ports.JurisdictionCoverageEntry{}
	for rows.Next() {
		var jurisdictionText, basis, registeredBy string
		var appliesFrom, registeredAt time.Time
		var countries []string
		var inForce *bool
		if err := rows.Scan(&jurisdictionText, &appliesFrom, &countries, &basis, &registeredBy, &registeredAt, &inForce); err != nil {
			return nil, fmt.Errorf("list jurisdiction coverages: %w", err)
		}
		coverage, err := rebuildJurisdictionCoverage(jurisdictionText, appliesFrom, countries, basis)
		if err != nil {
			return nil, fmt.Errorf("list jurisdiction coverages: %w", err)
		}
		entries = append(entries, ports.JurisdictionCoverageEntry{
			Coverage:     coverage,
			RegisteredBy: registeredBy,
			RegisteredAt: registeredAt,
			InForce:      inForce != nil && *inForce,
		})
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list jurisdiction coverages: %w", err)
	}
	return entries, nil
}

func scanJurisdictionCoverage(rows pgx.Rows) (domain.JurisdictionCoverage, error) {
	var jurisdictionText, basis string
	var appliesFrom time.Time
	var countries []string
	if err := rows.Scan(&jurisdictionText, &appliesFrom, &countries, &basis); err != nil {
		return domain.JurisdictionCoverage{}, err
	}
	return rebuildJurisdictionCoverage(jurisdictionText, appliesFrom, countries, basis)
}

func rebuildJurisdictionCoverage(jurisdictionText string, appliesFrom time.Time, countries []string, basis string) (domain.JurisdictionCoverage, error) {
	jurisdiction, err := domain.NewRegulatoryJurisdictionReference(jurisdictionText)
	if err != nil {
		return domain.JurisdictionCoverage{}, fmt.Errorf("rebuild jurisdiction coverage: %w", err)
	}
	coverage, err := domain.NewJurisdictionCoverage(jurisdiction, appliesFrom, countries, basis)
	if err != nil {
		return domain.JurisdictionCoverage{}, fmt.Errorf("rebuild jurisdiction coverage: %w", err)
	}
	return coverage, nil
}
