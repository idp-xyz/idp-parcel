package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// LabelChannelEndpoints 实现 ports.LabelChannelEndpointRegistry：渠道端点落 parcel_shipment.label_channel_endpoint，只增修订。
type LabelChannelEndpoints struct {
	db *bentopg.DB
}

func NewLabelChannelEndpoints(db *bentopg.DB) (*LabelChannelEndpoints, error) {
	if db == nil {
		return nil, fmt.Errorf("parcel shipment postgres: db is nil")
	}
	return &LabelChannelEndpoints{db: db}, nil
}

var _ ports.LabelChannelEndpointRegistry = (*LabelChannelEndpoints)(nil)

// Register 落一条新修订：修订号取该账号已有最大修订加一，同一事务里算与写，并发两笔登记撞主键由一方重试。
func (registry *LabelChannelEndpoints) Register(ctx context.Context, endpoint domain.LabelChannelEndpoint, registeredAt time.Time, registeredBy string) (int64, error) {
	executor, err := registry.db.RequireExecutor(ctx)
	if err != nil {
		return 0, fmt.Errorf("register label channel endpoint: %w", err)
	}
	if registeredBy == "" || registeredAt.IsZero() {
		return 0, fmt.Errorf("register label channel endpoint: registered-by and registered-at are required")
	}
	settings, err := json.Marshal(endpoint.Settings())
	if err != nil {
		return 0, fmt.Errorf("register label channel endpoint: %w", err)
	}
	var revision int64
	if err := executor.QueryRow(ctx,
		`INSERT INTO parcel_shipment.label_channel_endpoint
		     (tenant_id, channel_account, revision, channel_kind, endpoint, credential_var, timeout_ms, settings, registered_at, registered_by)
		 SELECT $1, $2, COALESCE(MAX(revision), 0) + 1, $3, $4, $5, $6, $7, $8, $9
		   FROM parcel_shipment.label_channel_endpoint
		  WHERE tenant_id = $1 AND channel_account = $2
		 RETURNING revision`,
		endpoint.Tenant().String(), endpoint.ChannelAccount().String(), endpoint.Kind().String(), endpoint.Endpoint(),
		endpoint.CredentialVar(), endpoint.Timeout().Milliseconds(), settings, registeredAt.UTC(), registeredBy,
	).Scan(&revision); err != nil {
		return 0, fmt.Errorf("register label channel endpoint: %w", err)
	}
	return revision, nil
}

const labelChannelEndpointColumns = `tenant_id, channel_account, revision, channel_kind, endpoint, credential_var, timeout_ms, settings, registered_at, registered_by`

// FindCurrent 取该账号最新一条修订。
func (registry *LabelChannelEndpoints) FindCurrent(ctx context.Context, tenant domain.TenantID, account domain.ChannelAccountReference) (ports.LabelChannelEndpointRecord, bool, error) {
	querier, err := registry.db.ReadExecutor(ctx)
	if err != nil {
		return ports.LabelChannelEndpointRecord{}, false, fmt.Errorf("find label channel endpoint: %w", err)
	}
	row := querier.QueryRow(ctx,
		`SELECT `+labelChannelEndpointColumns+`
		   FROM parcel_shipment.label_channel_endpoint
		  WHERE tenant_id = $1 AND channel_account = $2
		  ORDER BY revision DESC
		  LIMIT 1`,
		tenant.String(), account.String())
	record, err := scanLabelChannelEndpoint(row)
	if errors.Is(err, pgx.ErrNoRows) {
		return ports.LabelChannelEndpointRecord{}, false, nil
	}
	if err != nil {
		return ports.LabelChannelEndpointRecord{}, false, fmt.Errorf("find label channel endpoint: %w", err)
	}
	return record, true, nil
}

// ListCurrent 列本租户每个账号的最新修订，按账号排序。
func (registry *LabelChannelEndpoints) ListCurrent(ctx context.Context, tenant domain.TenantID) ([]ports.LabelChannelEndpointRecord, error) {
	querier, err := registry.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("list label channel endpoints: %w", err)
	}
	rows, err := querier.Query(ctx,
		`SELECT DISTINCT ON (channel_account) `+labelChannelEndpointColumns+`
		   FROM parcel_shipment.label_channel_endpoint
		  WHERE tenant_id = $1
		  ORDER BY channel_account, revision DESC`,
		tenant.String())
	if err != nil {
		return nil, fmt.Errorf("list label channel endpoints: %w", err)
	}
	defer rows.Close()
	records := []ports.LabelChannelEndpointRecord{}
	for rows.Next() {
		record, err := scanLabelChannelEndpoint(rows)
		if err != nil {
			return nil, fmt.Errorf("list label channel endpoints: %w", err)
		}
		records = append(records, record)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list label channel endpoints: %w", err)
	}
	return records, nil
}

type rowScanner interface {
	Scan(dest ...any) error
}

func scanLabelChannelEndpoint(row rowScanner) (ports.LabelChannelEndpointRecord, error) {
	var tenantValue, account, kind, endpoint, credential, registeredBy string
	var revision, timeoutMillis int64
	var settingsRaw []byte
	var registeredAt time.Time
	if err := row.Scan(&tenantValue, &account, &revision, &kind, &endpoint, &credential, &timeoutMillis, &settingsRaw, &registeredAt, &registeredBy); err != nil {
		return ports.LabelChannelEndpointRecord{}, err
	}
	tenant, err := domain.NewTenantID(tenantValue)
	if err != nil {
		return ports.LabelChannelEndpointRecord{}, err
	}
	channelAccount, err := domain.NewChannelAccountReference(account)
	if err != nil {
		return ports.LabelChannelEndpointRecord{}, err
	}
	channelKind, err := domain.NewLabelChannelKind(kind)
	if err != nil {
		return ports.LabelChannelEndpointRecord{}, err
	}
	settings := map[string]string{}
	if len(settingsRaw) > 0 {
		if err := json.Unmarshal(settingsRaw, &settings); err != nil {
			return ports.LabelChannelEndpointRecord{}, err
		}
	}
	value, err := domain.NewLabelChannelEndpoint(domain.LabelChannelEndpointSpec{
		Tenant: tenant, ChannelAccount: channelAccount, Kind: channelKind, Endpoint: endpoint,
		CredentialVar: credential, Timeout: time.Duration(timeoutMillis) * time.Millisecond, Settings: settings,
	})
	if err != nil {
		return ports.LabelChannelEndpointRecord{}, err
	}
	return ports.LabelChannelEndpointRecord{Endpoint: value, Revision: revision, RegisteredAt: registeredAt, RegisteredBy: registeredBy}, nil
}
