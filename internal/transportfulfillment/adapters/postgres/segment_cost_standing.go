package postgres

import (
	"context"
	"fmt"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// SegmentCostStandings 是段册、采用册、自营声明册、发生项册与未形成册上「这件货走过的段在采购成本上走到哪一步」的只读口。有效参与的谓词与段册的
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
	scopeUnits := []string{}
	for _, unit := range domain.ScopeCountingUnits() {
		scopeUnits = append(scopeUnits, unit.String())
	}
	rows, err := querier.Query(ctx, segmentCostStandingsSQL, tenant.String(), objects,
		domain.OccurrenceInvalidated.String(), domain.ActualFulfillmentOccurrence.String(), scopeUnits,
		[]string{domain.EndedByNextHandover.String(), domain.EndedByEffectiveDelivery.String()})
	if err != nil {
		return nil, fmt.Errorf("segment cost standings: %w", err)
	}
	defer rows.Close()
	standings := []ports.SegmentCostStanding{}
	for rows.Next() {
		var standing ports.SegmentCostStanding
		var facts costAnswerFacts
		if err := rows.Scan(&standing.Segment, &standing.Object, &standing.EnteredAt,
			&standing.Commissioned, &standing.SelfPerformed, &standing.Closed, &standing.Left,
			&facts.covered, &facts.unformed, &facts.notCharged, &facts.invalidated, &facts.formsItself); err != nil {
			return nil, fmt.Errorf("segment cost standings: %w", err)
		}
		standing.EnteredAt = standing.EnteredAt.UTC()
		standing.CostAnswer = facts.answer()
		standings = append(standings, standing)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("segment cost standings: %w", err)
	}
	return standings, nil
}

// costAnswerFacts 是判 SegmentCostAnswer 用的几件事实，每一件在 SQL 里各是一列。
type costAnswerFacts struct {
	covered, unformed, notCharged, invalidated, formsItself bool
}

// answer 按先后判：有一项仍有效的发生项盖住它就是答过了——人工登的那一项不会去了结未形成册，册上还挂着也不算缺；其次认还挂着的未形成；
// 再认协议说的不计费与运营判的失效；都没有，看系统会不会自己再算。
func (facts costAnswerFacts) answer() ports.SegmentCostAnswer {
	switch {
	case facts.covered:
		return ports.SegmentCostAnswered
	case facts.unformed:
		return ports.SegmentCostUnformed
	case facts.notCharged, facts.invalidated:
		return ports.SegmentCostAnswered
	case facts.formsItself:
		return ports.SegmentCostPending
	default:
		return ports.SegmentCostNotAsked
	}
}

// SegmentParticipants 交回进过一段的全部参与，按对象升序，含此后被更正、改判失效的：按段重算时，刚被更正掉的那一件正是答案变了的那
// 一件，只列此刻有效的就漏了它；多算一件没变的，答案不变。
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

// 采用取每段最新的一代，有解除即没采用；自营声明同样取最新一代、没解除即自营（两句都与段册「采用状况」同一读法）。
//
// 盖住这一件的实际履约发生项照 FindCovering 的判法认：范围就是这一段，按范围计的盖住整段，其余看成员里有没有它。人工登的与自动形成的
// 一样算。链头是失效版的不算盖住，但它失效之后这一段若没有再采用过委托，自动形成就不会把它长回来（登记用例的 keptInvalidated），那是运营
// 已经作过的决定。不计费只认此刻采用的这份委托答的：换了委托，要等新的那一份再答。
//
// end_recorded_at 空的离段登记在本册还不记它的时候，见 ports.SegmentCostNotAsked。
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
       participation.ended_at IS NOT NULL AS has_left,
       COALESCE(occurrence.covered, false) AS covered,
       COALESCE(register.state = 'UNFORMED', false) AS unformed,
       COALESCE(register.state = 'NOT_CHARGED' AND register.commission_id = adoption.commission_id, false) AS not_charged,
       COALESCE(occurrence.invalidated_at >= adoption.recorded_at, false) AS invalidated,
       COALESCE(participation.end_recorded_at IS NOT NULL AND participation.end_kind = ANY($6::text[]), false) AS forms_itself
  FROM transport_fulfillment.fulfillment_participation AS participation
  JOIN transport_fulfillment.actual_fulfillment_segment AS segment
    ON segment.tenant_id = participation.tenant_id
   AND segment.segment_ref = participation.segment_ref
  LEFT JOIN LATERAL (
       SELECT latest.generation, latest.commission_id, latest.recorded_at
         FROM transport_fulfillment.segment_commission_adoption AS latest
        WHERE latest.tenant_id = participation.tenant_id
          AND latest.segment_ref = participation.segment_ref
        ORDER BY latest.generation DESC
        LIMIT 1) AS adoption ON TRUE
  LEFT JOIN transport_fulfillment.segment_commission_adoption_withdrawal AS withdrawal
    ON withdrawal.tenant_id = participation.tenant_id
   AND withdrawal.segment_ref = participation.segment_ref
   AND withdrawal.generation = adoption.generation
  LEFT JOIN transport_fulfillment.actual_fulfillment_unformed AS register
    ON register.tenant_id = participation.tenant_id
   AND register.segment_ref = participation.segment_ref
   AND register.object_ref = participation.object_ref
  LEFT JOIN LATERAL (
       SELECT bool_or(head.revision_kind IS DISTINCT FROM $3) AS covered,
              max(head.recorded_at) FILTER (WHERE head.revision_kind = $3) AS invalidated_at
         FROM transport_fulfillment.transport_charge_occurrence AS head
        WHERE head.tenant_id = participation.tenant_id
          AND head.reason = $4
          AND head.scope_ref = participation.segment_ref
          AND ` + latestChargeOccurrenceVersion + `
          AND (head.unit_ref = ANY($5::text[])
               OR EXISTS (
                   SELECT 1
                     FROM transport_fulfillment.transport_charge_occurrence_member AS member
                    WHERE member.tenant_id = head.tenant_id
                      AND member.occurrence_ref = head.occurrence_ref
                      AND member.validity_version = head.validity_version
                      AND member.object_ref = participation.object_ref))) AS occurrence ON TRUE
 WHERE participation.tenant_id = $1
   AND participation.object_ref = ANY($2::text[])
   AND ` + effectiveParticipationPredicate + `
 ORDER BY participation.segment_ref, participation.object_ref, participation.entered_at`
