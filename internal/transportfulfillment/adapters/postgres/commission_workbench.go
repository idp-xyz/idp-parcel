package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// CommissionWorkbench 是运输委托签的读面。只读：采用、提交与发生项的形成各有自己的编排。
type CommissionWorkbench struct {
	db    *bentopg.DB
	limit int
}

func NewCommissionWorkbench(db *bentopg.DB) (*CommissionWorkbench, error) {
	if db == nil {
		return nil, fmt.Errorf("transport fulfillment postgres: db is nil")
	}
	return &CommissionWorkbench{db: db, limit: workbenchListLimit}, nil
}

var _ ports.CommissionWorkbenchRead = (*CommissionWorkbench)(nil)

// workbenchListLimit 是一次列出的段与委托各几条。这一签是工作清单不是档案：还没指定委托的段排在最前，余下的按新近列，
// 更早的点名或检索着看。列不全时读口同时交出总数，页面照实说还有多少没列出，不让截掉的那批悄悄消失。
const workbenchListLimit = 500

// workbenchAdoptionSQL 是「这一段此刻采用的那一代」：取最新一代、且这一代没被解除；解除之后还没再采用的段答没采用。
// 列段与数还没指定委托的段共用它，两边对「没指定」只有一种说法。
const workbenchAdoptionSQL = `
        SELECT adoption.commission_id, adoption.generation
          FROM transport_fulfillment.segment_commission_adoption AS adoption
         WHERE adoption.tenant_id = segment.tenant_id AND adoption.segment_ref = segment.segment_ref
           AND NOT EXISTS (SELECT 1 FROM transport_fulfillment.segment_commission_adoption_withdrawal AS withdrawal
                            WHERE withdrawal.tenant_id = adoption.tenant_id AND withdrawal.segment_ref = adoption.segment_ref
                              AND withdrawal.generation = adoption.generation)
           AND adoption.generation = (SELECT max(latest.generation)
                                        FROM transport_fulfillment.segment_commission_adoption AS latest
                                       WHERE latest.tenant_id = adoption.tenant_id AND latest.segment_ref = adoption.segment_ref)`

// workbenchSegmentScopeSQL 是这一签上列哪些段：声明了本公司自营的段不等委托，不是待办，不列也不数——留着它，签上就报着一件
// 并不存在的事。已采用的段照列：段册的采用状况也是已采用优先于自营，这里与它同一谓词。列段与数段共用这一句。
const workbenchSegmentScopeSQL = `segment.tenant_id = $1 AND (current.commission_id IS NOT NULL OR NOT ` + segmentSelfPerformedSQL + `)`

// workbenchVisible 把一句里 {segment} 与 {commission} 两格填成这位操作者看得见哪些段与委托，总数与列表同收。
func workbenchVisible(statement string, customers customerscope.Visibility, args ...any) (string, []any) {
	segment, bound := customers.Condition(args, visibleSegment("segment.segment_ref"))
	commission, _ := customers.Condition(args, customerscope.EachObject("ARRAY(SELECT jsonb_array_elements_text(commission.members))"))
	return strings.NewReplacer("{segment}", segment, "{commission}", commission).Replace(statement), bound
}

// workbenchCommissionScopeSQL 是这一次看哪些委托，列委托与数委托共用：$2 点名一份，$3 是检索词，$4 是点名的货。
const workbenchCommissionScopeSQL = `commission.tenant_id = $1 AND ($2 = '' OR commission.commission_id = $2)
   AND (($3 = '' AND cardinality($4::text[]) = 0)
        OR commission.members ?| $4::text[]
        OR ($3 <> '' AND concat_ws(' ', commission.commission_id, commission.document_number, commission.provider_ref,
                                   commission.agreement_object, commission.agreement_version, commission.members::text,
                                   (SELECT string_agg(revised.successor_version, ' ')
                                      FROM transport_fulfillment.transport_commission_agreement_revision AS revised
                                     WHERE revised.tenant_id = commission.tenant_id AND revised.commission_id = commission.commission_id),
                                   (SELECT string_agg(used.segment_ref, ' ')
                                      FROM transport_fulfillment.segment_commission_adoption AS used
                                     WHERE used.tenant_id = commission.tenant_id AND used.commission_id = commission.commission_id))
                         ILIKE '%' || $3 || '%'))`

const workbenchTotalsSQL = `
SELECT count(*), count(*) FILTER (WHERE current.commission_id IS NULL),
       (SELECT count(*) FROM transport_fulfillment.transport_commission AS commission WHERE ` + workbenchCommissionScopeSQL + ` AND {commission})
  FROM transport_fulfillment.actual_fulfillment_segment AS segment
  LEFT JOIN LATERAL (` + workbenchAdoptionSQL + `
       ) AS current ON true
 WHERE ` + workbenchSegmentScopeSQL + ` AND {segment}`

// 当前采用见 workbenchAdoptionSQL。承运方取把货送进段的那次交接的接收方——
// 段由交接形成时，接收方就是在这一段上承担控制的一方。实际履约发生项的范围就是段（ADR-0209 决定二），按范围数。
// 链头是没有哪一版接在它后面的那一版：版本号是文本，按字面排到 V10 就错了，所以不取最大值。
//
// 列哪些段：$2 是没有点名时列几段（点名了的不另列），$3 是列出的那几份委托——采用它们的段一段不落，$4 是点名的那一段。
const workbenchSegmentsSQL = `
WITH placed AS (
     SELECT segment.segment_ref, current.commission_id, current.generation,
            row_number() OVER (ORDER BY current.commission_id IS NULL DESC, segment.recorded_at DESC, segment.segment_ref) AS place
       FROM transport_fulfillment.actual_fulfillment_segment AS segment
       LEFT JOIN LATERAL (` + workbenchAdoptionSQL + `
            ) AS current ON true
      WHERE ` + workbenchSegmentScopeSQL + ` AND {segment})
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
       EXISTS (SELECT 1 FROM transport_fulfillment.fulfillment_participation AS participation
                WHERE participation.tenant_id = segment.tenant_id AND participation.segment_ref = segment.segment_ref
                  AND ` + activeParticipationPredicate + `),
       current.commission_id, COALESCE(current.generation, 0),
       (SELECT count(DISTINCT occurrence.occurrence_ref) FROM transport_fulfillment.transport_charge_occurrence AS occurrence
         WHERE occurrence.tenant_id = segment.tenant_id AND occurrence.scope_ref = segment.segment_ref
           AND occurrence.reason = 'ACTUAL_FULFILLMENT'),
       COALESCE((SELECT jsonb_agg(jsonb_build_object(
                          'occurrence', head.occurrence_ref, 'version', head.validity_version, 'agreement', head.agreement_ref,
                          'journey', head.journey_ref, 'invalidated', head.revision_kind IS NOT DISTINCT FROM 'INVALIDATED',
                          'objects', COALESCE((SELECT jsonb_agg(member.object_ref ORDER BY member.object_ref)
                                                 FROM transport_fulfillment.transport_charge_occurrence_member AS member
                                                WHERE member.tenant_id = head.tenant_id AND member.occurrence_ref = head.occurrence_ref
                                                  AND member.validity_version = head.validity_version), '[]'::jsonb))
                        ORDER BY head.occurrence_ref)
                   FROM transport_fulfillment.transport_charge_occurrence AS head
                  WHERE head.tenant_id = segment.tenant_id AND head.scope_ref = segment.segment_ref
                    AND head.reason = 'ACTUAL_FULFILLMENT'
                    AND NOT EXISTS (SELECT 1 FROM transport_fulfillment.transport_charge_occurrence AS successor
                                     WHERE successor.tenant_id = head.tenant_id AND successor.occurrence_ref = head.occurrence_ref
                                       AND successor.corrects_version = head.validity_version)), '[]'::jsonb),
       (SELECT unformed.reason FROM transport_fulfillment.actual_fulfillment_unformed AS unformed
         WHERE unformed.tenant_id = segment.tenant_id AND unformed.segment_ref = segment.segment_ref
           AND unformed.state = 'UNFORMED'
         ORDER BY unformed.last_answered_at DESC LIMIT 1)
  FROM placed AS current
  JOIN transport_fulfillment.actual_fulfillment_segment AS segment
    ON segment.tenant_id = $1 AND segment.segment_ref = current.segment_ref
 WHERE current.place <= $2 OR current.commission_id = ANY($3::text[]) OR current.segment_ref = $4
 ORDER BY current.place`

const workbenchCommissionsSQL = `
SELECT commission.commission_id, COALESCE(commission.document_number, ''), commission.provider_ref,
       COALESCE(commission.agreement_object, ''), COALESCE(commission.agreement_version, ''),
       commission.members, commission.submitted_at, commission.started_at, commission.cancelled_at IS NOT NULL,
       COALESCE(revision.revision, 0), COALESCE(revision.successor_version, ''), revision.applies_from
  FROM transport_fulfillment.transport_commission AS commission
  LEFT JOIN LATERAL (
        SELECT latest.revision, latest.successor_version, latest.applies_from
          FROM transport_fulfillment.transport_commission_agreement_revision AS latest
         WHERE latest.tenant_id = commission.tenant_id AND latest.commission_id = commission.commission_id
         ORDER BY latest.revision DESC LIMIT 1
       ) AS revision ON true
 WHERE ` + workbenchCommissionScopeSQL + ` AND {commission}
 ORDER BY commission.submitted_at DESC, commission.commission_id
 LIMIT $5`

func (workbench *CommissionWorkbench) ReadCommissionWorkbench(
	ctx context.Context,
	tenant domain.TenantID, customers customerscope.Visibility,
	look ports.CommissionWorkbenchLook,
) (ports.CommissionWorkbench, error) {
	querier, err := workbench.db.ReadExecutor(ctx)
	if err != nil {
		return ports.CommissionWorkbench{}, err
	}
	var read ports.CommissionWorkbench
	narrowed := []any{tenant.String(), look.Commission, cataloguepage.LikeLiteral(look.Keyword), append([]string{}, look.Objects...)}
	statement, args := workbenchVisible(workbenchTotalsSQL, customers, narrowed...)
	if err := querier.QueryRow(ctx, statement, args...).
		Scan(&read.SegmentTotal, &read.AwaitingTotal, &read.CommissionTotal); err != nil {
		return ports.CommissionWorkbench{}, fmt.Errorf("数实际履约段与委托：%w", err)
	}
	read.Commissions = []ports.CommissionWorkbenchCommission{}
	if look.Segment == "" {
		statement, args = workbenchVisible(workbenchCommissionsSQL, customers, append(narrowed, workbench.limit)...)
		if read.Commissions, err = workbenchCommissions(ctx, querier, statement, args); err != nil {
			return ports.CommissionWorkbench{}, err
		}
	}
	listed := make([]string, 0, len(read.Commissions))
	for _, commission := range read.Commissions {
		listed = append(listed, commission.Commission)
	}
	recent := workbench.limit
	if look.Segment != "" || look.Commission != "" || look.Keyword != "" || len(look.Objects) > 0 {
		recent = 0
	}
	statement, args = workbenchVisible(workbenchSegmentsSQL, customers, tenant.String(), recent, listed, look.Segment)
	if read.Segments, err = workbenchSegments(ctx, querier, statement, args); err != nil {
		return ports.CommissionWorkbench{}, err
	}
	return read, nil
}

func workbenchSegments(ctx context.Context, querier bentopg.Querier, statement string, args []any) ([]ports.CommissionWorkbenchSegment, error) {
	rows, err := querier.Query(ctx, statement, args...)
	if err != nil {
		return nil, fmt.Errorf("读实际履约段：%w", err)
	}
	defer rows.Close()
	segments := []ports.CommissionWorkbenchSegment{}
	for rows.Next() {
		var row ports.CommissionWorkbenchSegment
		var carrier, commission, unformed *string
		var objects, heads []byte
		var startedAt *time.Time
		if err := rows.Scan(&row.Segment, &row.ServiceAction, &row.Closed, &carrier, &objects, &startedAt,
			&row.InControl, &commission, &row.Generation, &row.Occurrences, &heads, &unformed); err != nil {
			return nil, fmt.Errorf("读实际履约段：%w", err)
		}
		if err := json.Unmarshal(objects, &row.Objects); err != nil {
			return nil, fmt.Errorf("段 %s 的对象不成形：%w", row.Segment, err)
		}
		if row.Heads, err = workbenchHeads(heads); err != nil {
			return nil, fmt.Errorf("段 %s 的发生项链头不成形：%w", row.Segment, err)
		}
		row.Carrier, row.Commission, row.Unformed = deref(carrier), deref(commission), deref(unformed)
		if startedAt != nil {
			row.StartedAt, row.HasStarted = *startedAt, true
		}
		segments = append(segments, row)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("读实际履约段：%w", err)
	}
	return segments, nil
}

func workbenchCommissions(ctx context.Context, querier bentopg.Querier, statement string, args []any) ([]ports.CommissionWorkbenchCommission, error) {
	rows, err := querier.Query(ctx, statement, args...)
	if err != nil {
		return nil, fmt.Errorf("读运输委托：%w", err)
	}
	defer rows.Close()
	commissions := []ports.CommissionWorkbenchCommission{}
	for rows.Next() {
		var row ports.CommissionWorkbenchCommission
		var members []byte
		var startedAt, revisedFrom *time.Time
		if err := rows.Scan(&row.Commission, &row.DocumentNumber, &row.Provider, &row.AgreementObject, &row.AgreementVersion,
			&members, &row.SubmittedAt, &startedAt, &row.Cancelled, &row.Revision, &row.RevisedVersion, &revisedFrom); err != nil {
			return nil, fmt.Errorf("读运输委托：%w", err)
		}
		if err := json.Unmarshal(members, &row.Members); err != nil {
			return nil, fmt.Errorf("委托 %s 的成员不成形：%w", row.Commission, err)
		}
		if startedAt != nil {
			row.StartedAt, row.HasStarted = *startedAt, true
		}
		if revisedFrom != nil {
			row.RevisedFrom = *revisedFrom
		}
		commissions = append(commissions, row)
	}
	return commissions, rows.Err()
}

func workbenchHeads(document []byte) ([]ports.CommissionWorkbenchOccurrence, error) {
	var bodies []struct {
		Occurrence  string   `json:"occurrence"`
		Version     string   `json:"version"`
		Agreement   string   `json:"agreement"`
		Journey     string   `json:"journey"`
		Objects     []string `json:"objects"`
		Invalidated bool     `json:"invalidated"`
	}
	if err := json.Unmarshal(document, &bodies); err != nil {
		return nil, err
	}
	heads := make([]ports.CommissionWorkbenchOccurrence, 0, len(bodies))
	for _, body := range bodies {
		heads = append(heads, ports.CommissionWorkbenchOccurrence(body))
	}
	return heads, nil
}

func deref(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}
