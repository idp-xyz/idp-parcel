package postgres

import (
	"context"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// TrackingPulls 实现 ports.TrackingSourceEndpointRegistry 与 ports.TrackingPullLedger：轨迹源端点落
// transport_fulfillment.tracking_source_endpoint（只增修订），拉取进度落 transport_fulfillment.tracking_pull（覆盖写）。
//
// 一个类型担两个端口，是因为「此刻该问谁」是端点上的四样节拍参数、凭证登记册与拉取进度三处一起答的一问；装配处仍按端口
// 各自注入。
type TrackingPulls struct {
	db *bentopg.DB
}

func NewTrackingPulls(db *bentopg.DB) (*TrackingPulls, error) {
	if db == nil {
		return nil, fmt.Errorf("transport fulfillment postgres: db is nil")
	}
	return &TrackingPulls{db: db}, nil
}

var (
	_ ports.TrackingSourceEndpointRegistry = (*TrackingPulls)(nil)
	_ ports.TrackingPullLedger             = (*TrackingPulls)(nil)
)

// Register 落一条新修订：修订号取该源已有最大修订加一，同一条语句里算与写，并发两笔登记撞主键由一方重试。
func (repository *TrackingPulls) Register(ctx context.Context, endpoint domain.TrackingSourceEndpoint, registeredAt time.Time) (int64, error) {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return 0, fmt.Errorf("register tracking source endpoint: %w", err)
	}
	if registeredAt.IsZero() {
		return 0, fmt.Errorf("register tracking source endpoint: registered-at is required")
	}
	var revision int64
	if err := executor.QueryRow(ctx,
		`INSERT INTO transport_fulfillment.tracking_source_endpoint
		     (tenant_id, source_ref, revision, source_kind, endpoint, credential_var, timeout_ms, assigner_ref,
		      pull_interval_seconds, pull_window_seconds, max_subjects_per_beat, registered_at)
		 SELECT $1, $2, COALESCE(MAX(revision), 0) + 1, $3, $4, $5, $6, $7, $8, $9, $10, $11
		   FROM transport_fulfillment.tracking_source_endpoint
		  WHERE tenant_id = $1 AND source_ref = $2
		 RETURNING revision`,
		endpoint.Tenant().String(), endpoint.Source().String(), endpoint.Kind().String(), endpoint.Endpoint(),
		endpoint.CredentialVar(), endpoint.Timeout().Milliseconds(), endpoint.Assigner().String(),
		int64(endpoint.PullInterval()/time.Second), int64(endpoint.PullWindow()/time.Second), endpoint.MaxSubjectsPerBeat(),
		registeredAt.UTC(),
	).Scan(&revision); err != nil {
		return 0, fmt.Errorf("register tracking source endpoint: %w", err)
	}
	return revision, nil
}

const trackingSourceEndpointColumns = `tenant_id, source_ref, revision, source_kind, endpoint, credential_var, timeout_ms,
		        assigner_ref, pull_interval_seconds, pull_window_seconds, max_subjects_per_beat, registered_at`

// ListCurrent 列一个租户每个源的最新修订，按源排序。
func (repository *TrackingPulls) ListCurrent(ctx context.Context, tenant domain.TenantID) ([]ports.TrackingSourceEndpointRecord, error) {
	return repository.listEndpoints(ctx, "list tracking source endpoints",
		`SELECT DISTINCT ON (source_ref) `+trackingSourceEndpointColumns+`
		   FROM transport_fulfillment.tracking_source_endpoint
		  WHERE tenant_id = $1
		  ORDER BY source_ref, revision DESC`,
		tenant.String())
}

// ListEveryCurrent 跨租户列每个（租户，源）的最新修订。只给拉取节拍用。
func (repository *TrackingPulls) ListEveryCurrent(ctx context.Context) ([]ports.TrackingSourceEndpointRecord, error) {
	return repository.listEndpoints(ctx, "list every tracking source endpoint",
		`SELECT DISTINCT ON (tenant_id, source_ref) `+trackingSourceEndpointColumns+`
		   FROM transport_fulfillment.tracking_source_endpoint
		  ORDER BY tenant_id, source_ref, revision DESC`)
}

func (repository *TrackingPulls) listEndpoints(ctx context.Context, verb, sql string, args ...any) ([]ports.TrackingSourceEndpointRecord, error) {
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", verb, err)
	}
	rows, err := querier.Query(ctx, sql, args...)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", verb, err)
	}
	defer rows.Close()
	records := []ports.TrackingSourceEndpointRecord{}
	for rows.Next() {
		record, err := scanTrackingSourceEndpoint(rows)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", verb, err)
		}
		records = append(records, record)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("%s: %w", verb, err)
	}
	return records, nil
}

// scanTrackingSourceEndpoint 把一行装回端点：逐列走各自的构造门，再过端点自己的构造门。
func scanTrackingSourceEndpoint(rows pgx.Rows) (ports.TrackingSourceEndpointRecord, error) {
	none := ports.TrackingSourceEndpointRecord{}
	var tenantID, sourceRef, kind, endpoint, credentialVar, assignerRef string
	var revision, timeoutMillis, intervalSeconds, windowSeconds int64
	var maxSubjects int
	var registeredAt time.Time
	if err := rows.Scan(&tenantID, &sourceRef, &revision, &kind, &endpoint, &credentialVar, &timeoutMillis,
		&assignerRef, &intervalSeconds, &windowSeconds, &maxSubjects, &registeredAt); err != nil {
		return none, err
	}
	spec := domain.TrackingSourceEndpointSpec{
		Endpoint: endpoint, CredentialVar: credentialVar, Timeout: time.Duration(timeoutMillis) * time.Millisecond,
		PullInterval: time.Duration(intervalSeconds) * time.Second, PullWindow: time.Duration(windowSeconds) * time.Second,
		MaxSubjectsPerBeat: maxSubjects,
	}
	var err error
	if spec.Tenant, err = domain.NewTenantID(tenantID); err != nil {
		return none, err
	}
	if spec.Source, err = domain.NewTrackingSourceReference(sourceRef); err != nil {
		return none, err
	}
	if spec.Kind, err = domain.NewTrackingSourceKind(kind); err != nil {
		return none, err
	}
	if spec.Assigner, err = domain.NewCredentialAssignerReference(assignerRef); err != nil {
		return none, err
	}
	value, err := domain.NewTrackingSourceEndpoint(spec)
	if err != nil {
		return none, err
	}
	return ports.TrackingSourceEndpointRecord{Endpoint: value, Revision: revision, RegisteredAt: registeredAt.UTC()}, nil
}

// DueCredentials 见端口注释。条件与 ExternalCarrierCredentials.ResolveCredential 认一份凭证的那几道是同一组（当前版、
// 适用中、适用范围盖住此刻、标识的是载运对象）：节拍只问收编执行器此刻认得的凭证，问来的素材才不会全落进留痕册。
func (repository *TrackingPulls) DueCredentials(
	ctx context.Context,
	endpoint domain.TrackingSourceEndpoint,
	now time.Time,
) ([]domain.ExternalCarrierCredentialReference, error) {
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("list due tracking credentials: %w", err)
	}
	now = now.UTC()
	rows, err := querier.Query(ctx,
		`SELECT current.credential_ref
		   FROM transport_fulfillment.external_carrier_credential AS current
		   LEFT JOIN transport_fulfillment.tracking_pull AS pull
		     ON pull.tenant_id = current.tenant_id
		    AND pull.source_ref = $2
		    AND pull.credential_ref = current.credential_ref
		  WHERE current.tenant_id = $1
		    AND current.assigner_ref = $3
		    AND current.identified_kind = $4
		    AND current.standing = $5
		    AND current.effective_from <= $6
		    AND (current.effective_until IS NULL OR current.effective_until > $6)
		    AND current.effective_from > $7
		    AND (pull.pulled_at IS NULL OR pull.pulled_at <= $8)
		    AND NOT EXISTS (
		        SELECT 1 FROM transport_fulfillment.external_carrier_credential AS successor
		         WHERE successor.tenant_id = current.tenant_id
		           AND successor.credential_ref = current.credential_ref
		           AND successor.supersedes_version = current.version)
		  ORDER BY pull.pulled_at NULLS FIRST, current.credential_ref
		  LIMIT $9`,
		endpoint.Tenant().String(), endpoint.Source().String(), endpoint.Assigner().String(),
		domain.IdentifiesCarriedObject.String(), domain.CredentialApplicable.String(),
		now, now.Add(-endpoint.PullWindow()), now.Add(-endpoint.PullInterval()), endpoint.MaxSubjectsPerBeat(),
	)
	if err != nil {
		return nil, fmt.Errorf("list due tracking credentials: %w", err)
	}
	defer rows.Close()
	var due []domain.ExternalCarrierCredentialReference
	for rows.Next() {
		var raw string
		if err := rows.Scan(&raw); err != nil {
			return nil, fmt.Errorf("list due tracking credentials: %w", err)
		}
		credential, err := domain.NewExternalCarrierCredentialReference(raw)
		if err != nil {
			return nil, fmt.Errorf("list due tracking credentials: %w", err)
		}
		due = append(due, credential)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list due tracking credentials: %w", err)
	}
	return due, nil
}

// RecordPull 记一份凭证在一个源上最近一次被问。覆盖写：这一行是进度，不是事实。
func (repository *TrackingPulls) RecordPull(ctx context.Context, record ports.TrackingPullRecord) error {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return fmt.Errorf("record tracking pull: %w", err)
	}
	if record.PulledAt.IsZero() || record.Disposition.String() == "" {
		return fmt.Errorf("record tracking pull: pulled-at and a named disposition are required")
	}
	if _, err := executor.Exec(ctx,
		`INSERT INTO transport_fulfillment.tracking_pull
		     (tenant_id, source_ref, credential_ref, pulled_at, disposition, materials)
		 VALUES ($1, $2, $3, $4, $5, $6)
		 ON CONFLICT (tenant_id, source_ref, credential_ref)
		 DO UPDATE SET pulled_at = EXCLUDED.pulled_at, disposition = EXCLUDED.disposition, materials = EXCLUDED.materials`,
		record.Tenant.String(), record.Source.String(), record.Credential.String(), record.PulledAt.UTC(),
		record.Disposition.String(), record.Materials,
	); err != nil {
		return fmt.Errorf("record tracking pull: %w", err)
	}
	return nil
}
