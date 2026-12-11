package postgres

import (
	"context"
	"fmt"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// SegmentCostStandings 是段册、采用册、自营声明册与未形成册上「这件货走过的段在采购成本上走到哪一步」的只读口。有效参与的谓词与段册的
// 件数同一处（effectiveParticipationPredicate）：被更正掉、改判失效的参与不算走过那一段。
type SegmentCostStandings struct {
	db *bentopg.DB
}

func NewSegmentCostStandings(db *bentopg.DB) (*SegmentCostStandings, error) {
	if db == nil {
		return nil, fmt.Errorf("transport fulfillment postgres: db is nil")
	}
	return &SegmentCostStandings{db: db}, nil
}

// SegmentCostStandingsOfObjects 交回这几个对象各自的有效参与所在的段，按段、对象、入场时刻升序。一个对象在同一段里只有
// 一条有效参与（链尾且未失效）。
func (reader *SegmentCostStandings) SegmentCostStandingsOfObjects(
	ctx context.Context,
	tenant domain.TenantID,
	objects []string,
) ([]ports.SegmentCostStanding, error) {
	if len(objects) == 0 {
		return nil, nil
	}
	querier, err := reader.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("segment cost standings: %w", err)
	}
	rows, err := querier.Query(ctx, segmentCostStandingsSQL, tenant.String(), objects)
	if err != nil {
		return nil, fmt.Errorf("segment cost standings: %w", err)
	}
	defer rows.Close()
	standings := []ports.SegmentCostStanding{}
	for rows.Next() {
		var standing ports.SegmentCostStanding
		if err := rows.Scan(&standing.Segment, &standing.Object, &standing.EnteredAt,
			&standing.Commissioned, &standing.SelfPerformed, &standing.Closed, &standing.CostUnformed); err != nil {
			return nil, fmt.Errorf("segment cost standings: %w", err)
		}
		standing.EnteredAt = standing.EnteredAt.UTC()
		standings = append(standings, standing)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("segment cost standings: %w", err)
	}
	return standings, nil
}

// SegmentParticipants 交回一段里的全部有效参与，按对象升序。
func (reader *SegmentCostStandings) SegmentParticipants(
	ctx context.Context,
	tenant domain.TenantID,
	segment string,
) ([]ports.SegmentParticipant, error) {
	querier, err := reader.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("segment participants: %w", err)
	}
	rows, err := querier.Query(ctx,
		`SELECT participation.object_ref, participation.entered_at
		   FROM transport_fulfillment.fulfillment_participation AS participation
		  WHERE participation.tenant_id = $1 AND participation.segment_ref = $2
		    AND `+effectiveParticipationPredicate+`
		  ORDER BY participation.object_ref, participation.entered_at`,
		tenant.String(), segment)
	if err != nil {
		return nil, fmt.Errorf("segment participants: %w", err)
	}
	defer rows.Close()
	participants := []ports.SegmentParticipant{}
	for rows.Next() {
		var object string
		var entered time.Time
		if err := rows.Scan(&object, &entered); err != nil {
			return nil, fmt.Errorf("segment participants: %w", err)
		}
		participants = append(participants, ports.SegmentParticipant{Object: object, EnteredAt: entered.UTC()})
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("segment participants: %w", err)
	}
	return participants, nil
}

// 采用取每段最新的一代，有解除即没采用；自营声明同样取最新一代、没解除即自营（两句都与段册「采用状况」同一读法）；未形成只认还挂着
// 的那一格。
const segmentCostStandingsSQL = `
SELECT participation.segment_ref,
       participation.object_ref,
       participation.entered_at,
       COALESCE(adoption.generation IS NOT NULL AND withdrawal.generation IS NULL, false) AS commissioned,
       EXISTS (
           SELECT 1
             FROM transport_fulfillment.segment_self_performance AS self_performance
            WHERE self_performance.tenant_id = participation.tenant_id
              AND self_performance.segment_ref = participation.segment_ref
              AND ` + currentSelfPerformanceCondition + `) AS self_performed,
       segment.closed,
       EXISTS (
           SELECT 1
             FROM transport_fulfillment.actual_fulfillment_unformed AS unformed
            WHERE unformed.tenant_id = participation.tenant_id
              AND unformed.segment_ref = participation.segment_ref
              AND unformed.object_ref = participation.object_ref
              AND unformed.state = 'UNFORMED') AS cost_unformed
  FROM transport_fulfillment.fulfillment_participation AS participation
  JOIN transport_fulfillment.actual_fulfillment_segment AS segment
    ON segment.tenant_id = participation.tenant_id
   AND segment.segment_ref = participation.segment_ref
  LEFT JOIN LATERAL (
       SELECT latest.generation
         FROM transport_fulfillment.segment_commission_adoption AS latest
        WHERE latest.tenant_id = participation.tenant_id
          AND latest.segment_ref = participation.segment_ref
        ORDER BY latest.generation DESC
        LIMIT 1) AS adoption ON TRUE
  LEFT JOIN transport_fulfillment.segment_commission_adoption_withdrawal AS withdrawal
    ON withdrawal.tenant_id = participation.tenant_id
   AND withdrawal.segment_ref = participation.segment_ref
   AND withdrawal.generation = adoption.generation
 WHERE participation.tenant_id = $1
   AND participation.object_ref = ANY($2::text[])
   AND ` + effectiveParticipationPredicate + `
 ORDER BY participation.segment_ref, participation.object_ref, participation.entered_at`
