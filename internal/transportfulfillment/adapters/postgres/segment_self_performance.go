package postgres

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// SegmentSelfPerformances 实现 ports.SegmentSelfPerformanceStore（迁移 TF 0066）。声明与解除都只有 INSERT 与读：解除另记一行、不改
// 声明那一行，这个适配器上没有任何 UPDATE 或 DELETE。
type SegmentSelfPerformances struct {
	db *bentopg.DB
}

var _ ports.SegmentSelfPerformanceStore = (*SegmentSelfPerformances)(nil)

func NewSegmentSelfPerformances(db *bentopg.DB) (*SegmentSelfPerformances, error) {
	if db == nil {
		return nil, fmt.Errorf("transport fulfillment postgres: db is nil")
	}
	return &SegmentSelfPerformances{db: db}, nil
}

// currentSelfPerformanceCondition 是「没有解除的那一代」的读法，按段读与段册、成本状况的派生共用这一句。
const currentSelfPerformanceCondition = `NOT EXISTS (
		        SELECT 1
		          FROM transport_fulfillment.segment_self_performance_withdrawal AS self_withdrawal
		         WHERE self_withdrawal.tenant_id = self_performance.tenant_id
		           AND self_withdrawal.segment_ref = self_performance.segment_ref
		           AND self_withdrawal.generation = self_performance.generation)`

// segmentSelfPerformedSQL 是「这一段此刻声明了本公司自营」，外层要有别名 segment。新一代只接在已解除的上一代之后（迁移的外键
// 守着），没解除的那一代必是最新一代，所以它与段册 SELF_PERFORMED 取最新一代看解没解除是同一个谓词。
const segmentSelfPerformedSQL = `EXISTS (
        SELECT 1 FROM transport_fulfillment.segment_self_performance AS self_performance
         WHERE self_performance.tenant_id = segment.tenant_id AND self_performance.segment_ref = segment.segment_ref
           AND ` + currentSelfPerformanceCondition + `)`

// FindLatestSelfPerformance 交这一段代次最大的那一代，连同它的解除。
func (repository *SegmentSelfPerformances) FindLatestSelfPerformance(
	ctx context.Context,
	key ports.SegmentSelfPerformanceKey,
) (ports.SegmentSelfPerformanceRecord, bool, error) {
	return repository.findSelfPerformance(ctx, key, ``)
}

// FindSelfPerformanceGeneration 交这一段那一代声明连同它的解除。
func (repository *SegmentSelfPerformances) FindSelfPerformanceGeneration(
	ctx context.Context,
	key ports.SegmentSelfPerformanceKey,
	generation int,
) (ports.SegmentSelfPerformanceRecord, bool, error) {
	return repository.findSelfPerformance(ctx, key, `AND self_performance.generation = $3`, generation)
}

func (repository *SegmentSelfPerformances) findSelfPerformance(
	ctx context.Context,
	key ports.SegmentSelfPerformanceKey,
	narrowing string,
	args ...any,
) (ports.SegmentSelfPerformanceRecord, bool, error) {
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return ports.SegmentSelfPerformanceRecord{}, false, fmt.Errorf("find segment self-performance: %w", err)
	}
	var generation int
	var basis, declaredBy, digest string
	var recordedAt time.Time
	var withdrawnBy *string
	var withdrawnAt *time.Time
	err = querier.QueryRow(ctx,
		`SELECT self_performance.generation, self_performance.basis, self_performance.declared_by,
		        self_performance.content_digest, self_performance.recorded_at,
		        self_withdrawal.withdrawn_by, self_withdrawal.recorded_at
		   FROM transport_fulfillment.segment_self_performance AS self_performance
		   LEFT JOIN transport_fulfillment.segment_self_performance_withdrawal AS self_withdrawal
		     ON self_withdrawal.tenant_id = self_performance.tenant_id
		    AND self_withdrawal.segment_ref = self_performance.segment_ref
		    AND self_withdrawal.generation = self_performance.generation
		  WHERE self_performance.tenant_id = $1
		    AND self_performance.segment_ref = $2
		    `+narrowing+`
		  ORDER BY self_performance.generation DESC
		  LIMIT 1`,
		append([]any{key.TenantID.String(), key.Segment.String()}, args...)...,
	).Scan(&generation, &basis, &declaredBy, &digest, &recordedAt, &withdrawnBy, &withdrawnAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return ports.SegmentSelfPerformanceRecord{}, false, nil
	}
	if err != nil {
		return ports.SegmentSelfPerformanceRecord{}, false, fmt.Errorf("find segment self-performance: %w", err)
	}
	declarant, err := domain.NewRegistrantReference(declaredBy)
	if err != nil {
		return ports.SegmentSelfPerformanceRecord{}, false, fmt.Errorf("find segment self-performance: %w", err)
	}
	declaration, err := domain.RehydrateSegmentSelfPerformance(domain.RehydrateSegmentSelfPerformanceSpec{
		TenantID: key.TenantID, Segment: key.Segment, Basis: basis, DeclaredBy: declarant,
	})
	if err != nil {
		return ports.SegmentSelfPerformanceRecord{}, false, fmt.Errorf("find segment self-performance: %w", err)
	}
	record := ports.SegmentSelfPerformanceRecord{
		Key: key, ContentDigest: digest, Declaration: declaration, RecordedAt: recordedAt.UTC(), Generation: generation,
	}
	if withdrawnBy != nil && withdrawnAt != nil {
		by, err := domain.NewRegistrantReference(*withdrawnBy)
		if err != nil {
			return ports.SegmentSelfPerformanceRecord{}, false, fmt.Errorf("find segment self-performance withdrawal: %w", err)
		}
		withdrawal, err := domain.RehydrateSegmentSelfPerformanceWithdrawal(key.TenantID, key.Segment, generation, by)
		if err != nil {
			return ports.SegmentSelfPerformanceRecord{}, false, fmt.Errorf("find segment self-performance withdrawal: %w", err)
		}
		record.Withdrawal = &ports.SegmentSelfPerformanceWithdrawalRecord{Key: key, Withdrawal: withdrawal, RecordedAt: withdrawnAt.UTC()}
	}
	return record, true, nil
}

// SaveSelfPerformance 写下这一段的 record.Generation 那一代：只在最后一代已解除（或从没声明过）且恰是这一代时落行，写法同采用册的
// Save。这一段还有当前声明、或另一笔并发首交先落了同一代，都答`已登记`。只认主键那一种冲突：外键不满足（段不在册）是编排核过之后
// 的违约，照实报错。
func (repository *SegmentSelfPerformances) SaveSelfPerformance(
	ctx context.Context,
	record ports.SegmentSelfPerformanceRecord,
) (ports.SelfPerformanceSaveOutcome, error) {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return ports.SelfPerformanceSaveOutcomeInvalid, fmt.Errorf("save segment self-performance: %w", err)
	}
	declaration := record.Declaration
	if record.Key.TenantID != declaration.TenantID() || record.Key.Segment != declaration.Segment() || record.Generation < 1 {
		return ports.SelfPerformanceSaveOutcomeInvalid, errors.New("save segment self-performance: record key disagrees with the declaration it carries")
	}
	tag, err := executor.Exec(ctx,
		`INSERT INTO transport_fulfillment.segment_self_performance
			(tenant_id, segment_ref, generation, previous_generation, basis, declared_by, content_digest, recorded_at)
		 SELECT $1::text, $2::text, COALESCE(latest.generation, 0) + 1, latest.generation,
		        $3::text, $4::text, $5::text, $6::timestamptz
		   FROM (SELECT 1) AS anchor
		   LEFT JOIN LATERAL (
		        SELECT self_performance.generation, NOT `+currentSelfPerformanceCondition+` AS withdrawn
		          FROM transport_fulfillment.segment_self_performance AS self_performance
		         WHERE self_performance.tenant_id = $1
		           AND self_performance.segment_ref = $2
		         ORDER BY self_performance.generation DESC
		         LIMIT 1) AS latest ON true
		  WHERE (latest.generation IS NULL OR latest.withdrawn)
		    AND COALESCE(latest.generation, 0) + 1 = $7::integer
		 ON CONFLICT ON CONSTRAINT segment_self_performance_pkey DO NOTHING`,
		record.Key.TenantID.String(),
		record.Key.Segment.String(),
		declaration.Basis(),
		declaration.DeclaredBy().String(),
		record.ContentDigest,
		record.RecordedAt.UTC(),
		record.Generation,
	)
	if err != nil {
		return ports.SelfPerformanceSaveOutcomeInvalid, fmt.Errorf("save segment self-performance: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return ports.SelfPerformanceAlreadyRegistered, nil
	}
	return ports.SelfPerformanceSaved, nil
}

// SaveSelfPerformanceWithdrawal 写下一次解除。同段同代已有解除答`已登记`；外键不满足（那一代声明不在册）照实报错。
func (repository *SegmentSelfPerformances) SaveSelfPerformanceWithdrawal(
	ctx context.Context,
	record ports.SegmentSelfPerformanceWithdrawalRecord,
) (ports.SelfPerformanceSaveOutcome, error) {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return ports.SelfPerformanceSaveOutcomeInvalid, fmt.Errorf("save segment self-performance withdrawal: %w", err)
	}
	withdrawal := record.Withdrawal
	if record.Key.TenantID != withdrawal.TenantID() || record.Key.Segment != withdrawal.Segment() {
		return ports.SelfPerformanceSaveOutcomeInvalid, errors.New("save segment self-performance withdrawal: record key disagrees with the withdrawal it carries")
	}
	tag, err := executor.Exec(ctx,
		`INSERT INTO transport_fulfillment.segment_self_performance_withdrawal
			(tenant_id, segment_ref, generation, withdrawn_by, recorded_at)
		 VALUES ($1, $2, $3, $4, $5)
		 ON CONFLICT ON CONSTRAINT segment_self_performance_withdrawal_pkey DO NOTHING`,
		record.Key.TenantID.String(),
		record.Key.Segment.String(),
		withdrawal.Generation(),
		withdrawal.WithdrawnBy().String(),
		record.RecordedAt.UTC(),
	)
	if err != nil {
		return ports.SelfPerformanceSaveOutcomeInvalid, fmt.Errorf("save segment self-performance withdrawal: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return ports.SelfPerformanceAlreadyRegistered, nil
	}
	return ports.SelfPerformanceSaved, nil
}
