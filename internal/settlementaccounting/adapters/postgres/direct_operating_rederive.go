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

// DirectOperatingRederives 是直接成本毛利的重算请求册（迁移 0076）。
type DirectOperatingRederives struct {
	db *bentopg.DB
}

func NewDirectOperatingRederives(db *bentopg.DB) (*DirectOperatingRederives, error) {
	if db == nil {
		return nil, fmt.Errorf("settlement accounting postgres: db is nil")
	}
	return &DirectOperatingRederives{db: db}, nil
}

var _ ports.DirectOperatingRederiveRequests = (*DirectOperatingRederives)(nil)

// RequestDirectOperatingRederive 一户一行：没有就记一行，有就整行重置回起点。派发进程正持着这一行重算某一批时，这一句等
// 那一批提交再改，于是那一批按旧口径算出的游标不会盖过这次重置。
func (requests *DirectOperatingRederives) RequestDirectOperatingRederive(ctx context.Context, tenant domain.TenantID, at time.Time) error {
	executor, err := requests.db.RequireExecutor(ctx)
	if err != nil {
		return fmt.Errorf("request direct operating rederive: %w", err)
	}
	if _, err := executor.Exec(ctx,
		`INSERT INTO settlement_accounting.direct_operating_rederive_request
		     (tenant_id, requested_at, state, phase)
		 VALUES ($1, $2, 'PENDING', 'PARCELS')
		 ON CONFLICT (tenant_id) DO UPDATE
		    SET requested_at = EXCLUDED.requested_at, state = 'PENDING', phase = 'PARCELS',
		        after_parcel = NULL, after_occurrence = NULL, after_occurrence_version = NULL,
		        rederived = 0, finished_at = NULL`,
		tenant.String(), at.UTC()); err != nil {
		return fmt.Errorf("request direct operating rederive: %w", err)
	}
	return nil
}

// ClaimDirectOperatingRederive 用 SKIP LOCKED 认领：两只派发进程同时拍，各领各的户，不会重算同一批。
func (requests *DirectOperatingRederives) ClaimDirectOperatingRederive(ctx context.Context) (ports.DirectOperatingRederiveClaim, bool, error) {
	executor, err := requests.db.RequireExecutor(ctx)
	if err != nil {
		return ports.DirectOperatingRederiveClaim{}, false, fmt.Errorf("claim direct operating rederive: %w", err)
	}
	var (
		tenant, phase                              string
		afterParcel, afterOccurrence, afterVersion *string
		claim                                      ports.DirectOperatingRederiveClaim
	)
	err = executor.QueryRow(ctx,
		`SELECT tenant_id, requested_at, phase, after_parcel, after_occurrence, after_occurrence_version, rederived
		   FROM settlement_accounting.direct_operating_rederive_request
		  WHERE state = 'PENDING'
		  ORDER BY requested_at, tenant_id
		  LIMIT 1
		  FOR UPDATE SKIP LOCKED`,
	).Scan(&tenant, &claim.RequestedAt, &phase, &afterParcel, &afterOccurrence, &afterVersion, &claim.Rederived)
	if errors.Is(err, pgx.ErrNoRows) {
		return ports.DirectOperatingRederiveClaim{}, false, nil
	}
	if err != nil {
		return ports.DirectOperatingRederiveClaim{}, false, fmt.Errorf("claim direct operating rederive: %w", err)
	}
	if claim.Tenant, err = domain.NewTenantID(tenant); err != nil {
		return ports.DirectOperatingRederiveClaim{}, false, fmt.Errorf("claim direct operating rederive: %w", err)
	}
	claim.Position = ports.DirectOperatingRederivePosition{Phase: ports.DirectOperatingRederivePhase(phase)}
	if afterParcel != nil {
		claim.Position.AfterParcel = *afterParcel
	}
	if afterOccurrence != nil && afterVersion != nil {
		claim.Position.AfterOccurrence, claim.Position.AfterVersion = *afterOccurrence, *afterVersion
	}
	return claim, true, nil
}

func (requests *DirectOperatingRederives) AdvanceDirectOperatingRederive(
	ctx context.Context,
	claim ports.DirectOperatingRederiveClaim,
	next ports.DirectOperatingRederivePosition,
	rederived int,
	finished bool,
	at time.Time,
) error {
	executor, err := requests.db.RequireExecutor(ctx)
	if err != nil {
		return fmt.Errorf("advance direct operating rederive: %w", err)
	}
	var finishedAt *time.Time
	state := "PENDING"
	if finished {
		moment := at.UTC()
		finishedAt, state = &moment, "DONE"
	}
	tag, err := executor.Exec(ctx,
		`UPDATE settlement_accounting.direct_operating_rederive_request
		    SET phase = $3, after_parcel = $4, after_occurrence = $5, after_occurrence_version = $6,
		        rederived = $7, state = $8, finished_at = $9
		  WHERE tenant_id = $1 AND requested_at = $2`,
		claim.Tenant.String(), claim.RequestedAt, string(next.Phase), nullableText(next.AfterParcel),
		nullableText(next.AfterOccurrence), nullableText(next.AfterVersion), rederived, state, finishedAt)
	if err != nil {
		return fmt.Errorf("advance direct operating rederive: %w", err)
	}
	if tag.RowsAffected() != 1 {
		// 认领的事务一直持着这一行，别处改不了它；到这里是调用方没在认领的那个事务里推。
		return fmt.Errorf("advance direct operating rederive: request of %s moved under the claim", claim.Tenant)
	}
	return nil
}

var _ ports.SegmentRederiveRequests = (*DirectOperatingRederives)(nil)

// RequestSegmentRederive 一段一行：没有就记一行，有就只把请求时刻挪到这一次。派发进程正持着这一行重算时，这一句等那一笔
// 提交——那一笔删了这一行，这一句就另记一行，那一笔没看见的这次变化下一拍再算。
func (requests *DirectOperatingRederives) RequestSegmentRederive(
	ctx context.Context,
	tenant domain.TenantID,
	segment string,
	at time.Time,
) error {
	executor, err := requests.db.RequireExecutor(ctx)
	if err != nil {
		return fmt.Errorf("request segment rederive: %w", err)
	}
	if _, err := executor.Exec(ctx,
		`INSERT INTO settlement_accounting.direct_operating_rederive_segment (tenant_id, segment_ref, requested_at)
		 VALUES ($1, $2, $3)
		 ON CONFLICT (tenant_id, segment_ref) DO UPDATE SET requested_at = EXCLUDED.requested_at`,
		tenant.String(), segment, at.UTC()); err != nil {
		return fmt.Errorf("request segment rederive: %w", err)
	}
	return nil
}

// ClaimSegmentRederive 同整户请求一样用 SKIP LOCKED 认领，两只派发进程各领各的段。
func (requests *DirectOperatingRederives) ClaimSegmentRederive(ctx context.Context) (ports.SegmentRederiveClaim, bool, error) {
	executor, err := requests.db.RequireExecutor(ctx)
	if err != nil {
		return ports.SegmentRederiveClaim{}, false, fmt.Errorf("claim segment rederive: %w", err)
	}
	var tenant, segment string
	err = executor.QueryRow(ctx,
		`SELECT tenant_id, segment_ref
		   FROM settlement_accounting.direct_operating_rederive_segment
		  ORDER BY requested_at, tenant_id, segment_ref
		  LIMIT 1
		  FOR UPDATE SKIP LOCKED`,
	).Scan(&tenant, &segment)
	if errors.Is(err, pgx.ErrNoRows) {
		return ports.SegmentRederiveClaim{}, false, nil
	}
	if err != nil {
		return ports.SegmentRederiveClaim{}, false, fmt.Errorf("claim segment rederive: %w", err)
	}
	claim := ports.SegmentRederiveClaim{Segment: segment}
	if claim.Tenant, err = domain.NewTenantID(tenant); err != nil {
		return ports.SegmentRederiveClaim{}, false, fmt.Errorf("claim segment rederive: %w", err)
	}
	return claim, true, nil
}

func (requests *DirectOperatingRederives) FinishSegmentRederive(ctx context.Context, claim ports.SegmentRederiveClaim) error {
	executor, err := requests.db.RequireExecutor(ctx)
	if err != nil {
		return fmt.Errorf("finish segment rederive: %w", err)
	}
	if _, err := executor.Exec(ctx,
		`DELETE FROM settlement_accounting.direct_operating_rederive_segment WHERE tenant_id = $1 AND segment_ref = $2`,
		claim.Tenant.String(), claim.Segment); err != nil {
		return fmt.Errorf("finish segment rederive: %w", err)
	}
	return nil
}

func nullableText(value string) *string {
	if value == "" {
		return nil
	}
	return &value
}

// directParcelUnion 是直接记在包裹上的金额落到的包裹：有客户费用的逐件与按票销售评价、承运商调整成本。$1 是租户。
const directParcelUnion = `SELECT parcel_id
	   FROM settlement_accounting.sell_evaluation_request
	  WHERE tenant_id = $1 AND customer_charge_id IS NOT NULL
	 UNION
	 SELECT unnest(member_ids)
	   FROM settlement_accounting.shipment_sell_evaluation_request
	  WHERE tenant_id = $1 AND customer_charge_id IS NOT NULL
	 UNION
	 SELECT unnest(parcel_ids)
	   FROM settlement_accounting.supplier_cost_adjustment
	  WHERE tenant_id = $1`

var _ ports.DirectOperatingRederiveSource = (*ParcelDirectFacts)(nil)

// DirectParcelsAfter 按包裹标识的字节序取 after 之后的下一批。比较与排序都写明 C 排序规则：游标是上一批末尾那一件的原样，
// 换了库的语言排序规则也接得上。
func (reader *ParcelDirectFacts) DirectParcelsAfter(
	ctx context.Context,
	tenant domain.TenantID,
	after string,
	limit int,
) ([]domain.ParcelReference, error) {
	return reader.parcels(ctx,
		`SELECT parcel_id FROM (`+directParcelUnion+`) AS touched
		  WHERE parcel_id COLLATE "C" > $2
		  ORDER BY parcel_id COLLATE "C"
		  LIMIT $3`,
		tenant.String(), after, limit)
}

func (reader *ParcelDirectFacts) CostOccurrencesAfter(
	ctx context.Context,
	tenant domain.TenantID,
	afterOccurrence, afterVersion string,
	limit int,
) ([]ports.CostOccurrenceKey, error) {
	querier, err := reader.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("cost occurrences after: %w", err)
	}
	rows, err := querier.Query(ctx,
		`SELECT occurrence_id, occurrence_version
		   FROM settlement_accounting.supplier_expected_cost
		  WHERE tenant_id = $1
		    AND (occurrence_id COLLATE "C", occurrence_version COLLATE "C") > ($2, $3)
		  GROUP BY occurrence_id, occurrence_version
		  ORDER BY occurrence_id COLLATE "C", occurrence_version COLLATE "C"
		  LIMIT $4`,
		tenant.String(), afterOccurrence, afterVersion, limit)
	if err != nil {
		return nil, fmt.Errorf("cost occurrences after: %w", err)
	}
	defer rows.Close()
	var keys []ports.CostOccurrenceKey
	for rows.Next() {
		var occurrence, version string
		if err := rows.Scan(&occurrence, &version); err != nil {
			return nil, fmt.Errorf("cost occurrences after: %w", err)
		}
		key := ports.CostOccurrenceKey{}
		if key.Occurrence, err = domain.NewChargeOccurrenceID(occurrence); err != nil {
			return nil, fmt.Errorf("cost occurrences after: %w", err)
		}
		if key.Version, err = domain.NewOccurrenceVersion(version); err != nil {
			return nil, fmt.Errorf("cost occurrences after: %w", err)
		}
		keys = append(keys, key)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("cost occurrences after: %w", err)
	}
	return keys, nil
}

// WithoutDirectParcels 逐支只查点名的这几件，不把整户的直接金额都列一遍。
func (reader *ParcelDirectFacts) WithoutDirectParcels(
	ctx context.Context,
	tenant domain.TenantID,
	parcels []domain.ParcelReference,
) ([]domain.ParcelReference, error) {
	if len(parcels) == 0 {
		return nil, nil
	}
	raw := make([]string, 0, len(parcels))
	for _, parcel := range parcels {
		raw = append(raw, parcel.String())
	}
	return reader.parcels(ctx,
		`SELECT candidate FROM (
		     SELECT unnest($2::text[]) AS candidate
		     EXCEPT
		     SELECT parcel_id
		       FROM settlement_accounting.sell_evaluation_request
		      WHERE tenant_id = $1 AND customer_charge_id IS NOT NULL AND parcel_id = ANY($2)
		     EXCEPT
		     SELECT unnest(member_ids)
		       FROM settlement_accounting.shipment_sell_evaluation_request
		      WHERE tenant_id = $1 AND customer_charge_id IS NOT NULL AND member_ids && $2::text[]
		     EXCEPT
		     SELECT unnest(parcel_ids)
		       FROM settlement_accounting.supplier_cost_adjustment
		      WHERE tenant_id = $1 AND parcel_ids && $2::text[]
		 ) AS outside
		 ORDER BY candidate COLLATE "C"`,
		tenant.String(), raw)
}

// PendingDirectOperatingRederive 答这一户此刻有没有还没走完的重算请求。
func (catalogue *OperatingCatalogue) PendingDirectOperatingRederive(
	ctx context.Context,
	tenant domain.TenantID,
) (ports.DirectOperatingRederiveStanding, bool, error) {
	querier, err := catalogue.db.ReadExecutor(ctx)
	if err != nil {
		return ports.DirectOperatingRederiveStanding{}, false, fmt.Errorf("pending direct operating rederive: %w", err)
	}
	var standing ports.DirectOperatingRederiveStanding
	err = querier.QueryRow(ctx,
		`SELECT requested_at, rederived
		   FROM settlement_accounting.direct_operating_rederive_request
		  WHERE tenant_id = $1 AND state = 'PENDING'`,
		tenant.String(),
	).Scan(&standing.RequestedAt, &standing.Rederived)
	if errors.Is(err, pgx.ErrNoRows) {
		return ports.DirectOperatingRederiveStanding{}, false, nil
	}
	if err != nil {
		return ports.DirectOperatingRederiveStanding{}, false, fmt.Errorf("pending direct operating rederive: %w", err)
	}
	return standing, true, nil
}
