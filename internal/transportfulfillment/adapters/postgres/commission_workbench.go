package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// CommissionWorkbench 是运输委托签的读面。只读：采用、提交与发生项的形成各有自己的编排。
type CommissionWorkbench struct {
	db *bentopg.DB
}

func NewCommissionWorkbench(db *bentopg.DB) (*CommissionWorkbench, error) {
	if db == nil {
		return nil, fmt.Errorf("transport fulfillment postgres: db is nil")
	}
	return &CommissionWorkbench{db: db}, nil
}

var _ ports.CommissionWorkbenchRead = (*CommissionWorkbench)(nil)

// workbenchListLimit 是一次列出的段与委托各几条。这一签是工作清单不是档案：最近的够运营指定委托用，更早的去各登记册查。
const workbenchListLimit = 500

// 当前采用取最新一代、且这一代没被解除；解除之后还没再采用的段答没采用。承运方取把货送进段的那次交接的接收方——
// 段由交接形成时，接收方就是在这一段上承担控制的一方。实际履约发生项的范围就是段（ADR-0209 决定二），按范围数。
const workbenchSegmentsSQL = `
SELECT segment.segment_ref, COALESCE(segment.service_action, ''), segment.closed,
       (SELECT handover.received_by FROM transport_fulfillment.transport_handover AS handover
         WHERE handover.tenant_id = segment.tenant_id AND handover.declared_segment = segment.segment_ref
           AND handover.verdict = 'HANDED_OVER'
         ORDER BY handover.judged_at LIMIT 1),
       COALESCE((SELECT jsonb_agg(DISTINCT participation.object_ref)
                   FROM transport_fulfillment.fulfillment_participation AS participation
                  WHERE participation.tenant_id = segment.tenant_id AND participation.segment_ref = segment.segment_ref
                    AND NOT participation.voided), '[]'::jsonb),
       (SELECT min(participation.entered_at) FROM transport_fulfillment.fulfillment_participation AS participation
         WHERE participation.tenant_id = segment.tenant_id AND participation.segment_ref = segment.segment_ref
           AND NOT participation.voided),
       current.commission_id, COALESCE(current.generation, 0),
       (SELECT count(DISTINCT occurrence.occurrence_ref) FROM transport_fulfillment.transport_charge_occurrence AS occurrence
         WHERE occurrence.tenant_id = segment.tenant_id AND occurrence.scope_ref = segment.segment_ref
           AND occurrence.reason = 'ACTUAL_FULFILLMENT'),
       (SELECT unformed.reason FROM transport_fulfillment.actual_fulfillment_unformed AS unformed
         WHERE unformed.tenant_id = segment.tenant_id AND unformed.segment_ref = segment.segment_ref
           AND unformed.state = 'UNFORMED'
         ORDER BY unformed.last_answered_at DESC LIMIT 1)
  FROM transport_fulfillment.actual_fulfillment_segment AS segment
  LEFT JOIN LATERAL (
        SELECT adoption.commission_id, adoption.generation
          FROM transport_fulfillment.segment_commission_adoption AS adoption
         WHERE adoption.tenant_id = segment.tenant_id AND adoption.segment_ref = segment.segment_ref
           AND NOT EXISTS (SELECT 1 FROM transport_fulfillment.segment_commission_adoption_withdrawal AS withdrawal
                            WHERE withdrawal.tenant_id = adoption.tenant_id AND withdrawal.segment_ref = adoption.segment_ref
                              AND withdrawal.generation = adoption.generation)
           AND adoption.generation = (SELECT max(latest.generation)
                                        FROM transport_fulfillment.segment_commission_adoption AS latest
                                       WHERE latest.tenant_id = adoption.tenant_id AND latest.segment_ref = adoption.segment_ref)
       ) AS current ON true
 WHERE segment.tenant_id = $1
 ORDER BY segment.recorded_at DESC, segment.segment_ref
 LIMIT $2`

const workbenchCommissionsSQL = `
SELECT commission_id, COALESCE(document_number, ''), provider_ref, COALESCE(agreement_object, ''), COALESCE(agreement_version, ''),
       members, submitted_at, started_at, cancelled_at IS NOT NULL
  FROM transport_fulfillment.transport_commission
 WHERE tenant_id = $1
 ORDER BY submitted_at DESC, commission_id
 LIMIT $2`

func (workbench *CommissionWorkbench) ReadCommissionWorkbench(
	ctx context.Context,
	tenant domain.TenantID,
) ([]ports.CommissionWorkbenchSegment, []ports.CommissionWorkbenchCommission, error) {
	querier, err := workbench.db.ReadExecutor(ctx)
	if err != nil {
		return nil, nil, err
	}
	rows, err := querier.Query(ctx, workbenchSegmentsSQL, tenant.String(), workbenchListLimit)
	if err != nil {
		return nil, nil, fmt.Errorf("读实际履约段：%w", err)
	}
	segments := []ports.CommissionWorkbenchSegment{}
	for rows.Next() {
		var row ports.CommissionWorkbenchSegment
		var carrier, commission, unformed *string
		var objects []byte
		var startedAt *time.Time
		if err := rows.Scan(&row.Segment, &row.ServiceAction, &row.Closed, &carrier, &objects, &startedAt,
			&commission, &row.Generation, &row.Occurrences, &unformed); err != nil {
			rows.Close()
			return nil, nil, fmt.Errorf("读实际履约段：%w", err)
		}
		if err := json.Unmarshal(objects, &row.Objects); err != nil {
			rows.Close()
			return nil, nil, fmt.Errorf("段 %s 的对象不成形：%w", row.Segment, err)
		}
		row.Carrier, row.Commission, row.Unformed = deref(carrier), deref(commission), deref(unformed)
		if startedAt != nil {
			row.StartedAt, row.HasStarted = *startedAt, true
		}
		segments = append(segments, row)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, nil, fmt.Errorf("读实际履约段：%w", err)
	}

	rows, err = querier.Query(ctx, workbenchCommissionsSQL, tenant.String(), workbenchListLimit)
	if err != nil {
		return nil, nil, fmt.Errorf("读运输委托：%w", err)
	}
	defer rows.Close()
	commissions := []ports.CommissionWorkbenchCommission{}
	for rows.Next() {
		var row ports.CommissionWorkbenchCommission
		var members []byte
		var startedAt *time.Time
		if err := rows.Scan(&row.Commission, &row.DocumentNumber, &row.Provider, &row.AgreementObject, &row.AgreementVersion,
			&members, &row.SubmittedAt, &startedAt, &row.Cancelled); err != nil {
			return nil, nil, fmt.Errorf("读运输委托：%w", err)
		}
		if err := json.Unmarshal(members, &row.Members); err != nil {
			return nil, nil, fmt.Errorf("委托 %s 的成员不成形：%w", row.Commission, err)
		}
		if startedAt != nil {
			row.StartedAt, row.HasStarted = *startedAt, true
		}
		commissions = append(commissions, row)
	}
	return segments, commissions, rows.Err()
}

func deref(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}
