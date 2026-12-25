package postgres

import (
	"context"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// 本文件是实际履约段这一组查阅册的读面（ports.ActualFulfillmentSegmentPages 等四册）。与 ReviewCatalogue 其余各册同一条
// 纪律：照实转写，不经领域重建门；所有语句显式带租户条件。
//
// 几个派生词都在 SQL 里由同一组谓词算出：在场取 activeParticipationPredicate，有效取 effectiveParticipationPredicate，链尾取
// currentParticipationPredicate，各句的定义只有一处。四册都写成一段 WITH listed 再在 listed 上套筛选与键集——派生出来的列（段状况、服务动作的词、
// 承运商与采用的状况）才落得到筛选维上；listed 只被引用一次，PostgreSQL 会把它内联，按段号或对象点名的条件仍推得下去。

// receiverIntoSegment 是「交接单上写的、把货接进这一段的那一家」：声明进这一段的交接里最近一次成立的，取接收方；接收方是网点的不算。
// 货先从参与取，交接再按货找，走的都是主键前缀。写成子查询，只有列出的行与检索才算它，计数与分面不付这一笔。
const receiverIntoSegment = `(SELECT handover.received_by
	  FROM ` + handoversIntoSegments + ` AND joined.segment_ref = %s
	 ORDER BY handover.judged_at DESC, handover.handover_version DESC
	 LIMIT 1)`

// handoversIntoSegments 是「声明进各段的交接里此刻成立的」。一件货一行的派送清单检索时每行都要问一次接收方，拿它按段一次算齐，
// 不逐件重扫整段。
const handoversIntoSegments = `transport_fulfillment.fulfillment_participation AS joined
	  JOIN transport_fulfillment.transport_handover AS handover
	    ON handover.tenant_id = joined.tenant_id AND handover.object_ref = joined.object_ref
	   AND handover.declared_segment = joined.segment_ref AND handover.verdict = 'HANDED_OVER'
	   AND handover.received_by IS DISTINCT FROM COALESCE(handover.receiving_node, '')
	 WHERE joined.tenant_id = $1
	   AND NOT EXISTS (SELECT 1 FROM transport_fulfillment.transport_handover AS corrected
	                    WHERE corrected.tenant_id = handover.tenant_id AND corrected.object_ref = handover.object_ref
	                      AND corrected.scope_ref = handover.scope_ref AND corrected.corrects_version = handover.handover_version)`

// actualFulfillmentSegmentListed 是段册的取数来源：一段一行，带段内参与的汇总、当前一版承运商判断、最新一代采用与最新一代自营声明。
//
// 参与先在子查询里逐行算出有没有效、在不在场，外层再按它计数：两个谓词里都带一个 NOT EXISTS 子查询，放进聚合的 FILTER 里写法上不稳。
// objects 是段内出现过的对象标识拼成的一串，object_refs 是同一批的数组：前者给 q 查「哪一段载过这件包裹」，后者给按货点名，都不出现
// 在答复里。
//
// awaiting_closure_since 是待关段从何时起在等人关：有效参与里最晚的一次离场。被替代的旧版与改判失效的版本上也带着离场
// 时刻（失效版本承袭前一版的），不算——那件货的离场以更正后的为准，失效的货没走过这一段。只在待关段时给；段上没有一次
// 有效的离场（货全部被改判失效）时是空——那一段同样待关，只是说不出从哪一刻起。它不作可排维：可排维的列必须非空。
var actualFulfillmentSegmentListed = `WITH listed AS (
    SELECT segment.segment_ref,
           COALESCE(segment.service_action, '` + ports.SegmentServiceActionUndeclared + `') AS service_action,
           CASE WHEN segment.closed THEN '` + ports.SegmentStandingClosed + `'
                WHEN members.in_control > 0 THEN '` + ports.SegmentStandingInControl + `'
                ELSE '` + ports.SegmentStandingAwaitingClosure + `' END AS standing,
           COALESCE(members.established_at, segment.recorded_at) AS established_at,
           CASE WHEN NOT segment.closed AND members.in_control = 0 THEN members.last_left_at END AS awaiting_closure_since,
           CASE WHEN members.last_left_at IS NULL THEN '` + ports.SegmentDepartureNone + `' ELSE '` + ports.SegmentDepartureRecorded + `' END AS departure,
           CASE WHEN members.object_count > 0 THEN '` + ports.SegmentGoodsPresent + `' ELSE '` + ports.SegmentGoodsNone + `' END AS goods,
           members.object_count,
           members.in_control,
           members.objects,
           members.object_refs,
           segment.closed_at,
           COALESCE(segment.closed_by, '') AS closed_by,
           COALESCE(segment.closed_by_rule, 0) AS closed_by_rule,
           segment.recorded_at,
           COALESCE(` + fmt.Sprintf(receiverIntoSegment, "segment.segment_ref") + `, '') AS handed_to,
           judgment.sequence_no AS carrier_version,
           COALESCE(judgment.subject_kind, '') AS carrier_subject_kind,
           COALESCE(judgment.subject_ref, '') AS carrier_subject,
           COALESCE(judgment.pending_reason, '') AS carrier_pending_reason,
           judgment.business_time AS carrier_business_time,
           CASE WHEN judgment.sequence_no IS NULL THEN '` + ports.CarrierStandingNotFormed + `'
                WHEN judgment.pending_reason IS NULL THEN '` + ports.CarrierStandingIdentified + `'
                ELSE '` + ports.CarrierStandingPending + `' END AS carrier_standing,
           adoption.generation AS adoption_generation,
           COALESCE(adoption.commission_id, '') AS adoption_commission,
           ` + commissionNumberOf("adoption.commission_id") + ` AS adoption_number,
           COALESCE(adoption.provider_ref, '') AS adoption_provider,
           adoption.started_at AS adoption_started_at,
           withdrawal.generation IS NOT NULL AS adoption_withdrawn,
           self_run.generation AS self_generation,
           COALESCE(self_run.basis, '') AS self_basis,
           COALESCE(self_run.declared_by, '') AS self_declared_by,
           self_run.recorded_at AS self_recorded_at,
           COALESCE(self_run.withdrawn, false) AS self_withdrawn,
           CASE WHEN adoption.generation IS NOT NULL AND withdrawal.generation IS NULL THEN '` + ports.AdoptionStandingAdopted + `'
                WHEN self_run.generation IS NOT NULL AND NOT self_run.withdrawn THEN '` + ports.AdoptionStandingSelfPerformed + `'
                ELSE '` + ports.AdoptionStandingNotAdopted + `' END AS adoption_standing
      FROM transport_fulfillment.actual_fulfillment_segment AS segment
     CROSS JOIN LATERAL (
          SELECT min(member.entered_at) AS established_at,
                 count(DISTINCT member.object_ref) FILTER (WHERE member.effective)::bigint AS object_count,
                 count(*) FILTER (WHERE member.active)::bigint AS in_control,
                 max(member.ended_at) FILTER (WHERE member.effective) AS last_left_at,
                 COALESCE(string_agg(DISTINCT member.object_ref, ' '), '') AS objects,
                 COALESCE(array_agg(DISTINCT member.object_ref), '{}') AS object_refs
            FROM (
                SELECT participation.object_ref, participation.entered_at, participation.ended_at,
                       (` + effectiveParticipationPredicate + `) AS effective,
                       (` + activeParticipationPredicate + `) AS active
                  FROM transport_fulfillment.fulfillment_participation AS participation
                 WHERE participation.tenant_id = segment.tenant_id
                   AND participation.segment_ref = segment.segment_ref) AS member) AS members
      LEFT JOIN LATERAL (
          SELECT version.sequence_no, version.subject_kind, version.subject_ref, version.pending_reason, version.business_time
            FROM transport_fulfillment.actual_carrier_judgment_version AS version
           WHERE version.tenant_id = segment.tenant_id
             AND version.segment_ref = segment.segment_ref
           ORDER BY version.sequence_no DESC
           LIMIT 1) AS judgment ON TRUE
      LEFT JOIN LATERAL (
          SELECT latest.generation, latest.commission_id, latest.provider_ref, latest.started_at
            FROM transport_fulfillment.segment_commission_adoption AS latest
           WHERE latest.tenant_id = segment.tenant_id
             AND latest.segment_ref = segment.segment_ref
           ORDER BY latest.generation DESC
           LIMIT 1) AS adoption ON TRUE
      LEFT JOIN transport_fulfillment.segment_commission_adoption_withdrawal AS withdrawal
        ON withdrawal.tenant_id = segment.tenant_id
       AND withdrawal.segment_ref = segment.segment_ref
       AND withdrawal.generation = adoption.generation
      LEFT JOIN LATERAL (
          SELECT self_performance.generation, self_performance.basis, self_performance.declared_by, self_performance.recorded_at,
                 NOT ` + currentSelfPerformanceCondition + ` AS withdrawn
            FROM transport_fulfillment.segment_self_performance AS self_performance
           WHERE self_performance.tenant_id = segment.tenant_id
             AND self_performance.segment_ref = segment.segment_ref
           ORDER BY self_performance.generation DESC
           LIMIT 1) AS self_run ON TRUE
     WHERE segment.tenant_id = $1)`

// actualFulfillmentSegmentPages 把 ports.ActualFulfillmentSegmentPages 落到 listed 的列上。q 在段号、段内各对象、认出来的承运主体、
// 交接单上的接收方与最新一代采用的委托（标识与单据号）及其承运商上做字面包含。
var actualFulfillmentSegmentPages = ports.ActualFulfillmentSegmentPages.MustBind(cataloguepage.Columns{
	Sorts:    map[string]string{"establishedAt": "established_at", "segment": "segment_ref"},
	Identity: []string{"segment_ref"},
	Filters: map[string]string{
		"standing":          "standing",
		"serviceAction":     "service_action",
		"carrierStanding":   "carrier_standing",
		"adoptionStanding":  "adoption_standing",
		"departure":         "departure",
		"goods":             "goods",
		ports.SegmentFilter: "segment_ref",
		ports.ObjectFilter:  "object_refs",
	},
	MultiValued: []string{ports.ObjectFilter},
	Keyword:     []string{"segment_ref", "objects", "carrier_subject", "adoption_provider", "handed_to", "adoption_commission", "adoption_number"},
})

// ListActualFulfillmentSegments 上列实际履约段：缺省新成立的在前，同刻按段号倒序；分面数各段状况的段数。最新一代采用所引
// 委托的单据号只对切出的本页现读。
func (catalogue *ReviewCatalogue) ListActualFulfillmentSegments(
	ctx context.Context,
	tenant domain.TenantID, customers customerscope.Visibility,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.ActualFulfillmentSegmentCatalogueRow], error) {
	fail := func(err error) (cataloguepage.Result[ports.ActualFulfillmentSegmentCatalogueRow], error) {
		return cataloguepage.Result[ports.ActualFulfillmentSegmentCatalogueRow]{}, fmt.Errorf("list actual fulfillment segments: %w", err)
	}
	if limit < 1 {
		return fail(fmt.Errorf("limit must be positive, got %d", limit))
	}
	base, args := customers.Cut("", []any{tenant.String()},
		visibleSegment("listed.segment_ref"))
	plan, err := actualFulfillmentSegmentPages.Plan(query, base, args, limit)
	if err != nil {
		return fail(err)
	}
	querier, err := catalogue.db.ReadExecutor(ctx)
	if err != nil {
		return fail(err)
	}
	page, err := readCataloguePage(ctx, querier, query, plan, limit,
		actualFulfillmentSegmentListed+" "+plan.CountSQL("listed"),
		actualFulfillmentSegmentListed+" "+plan.PageSQL(
			`segment_ref, service_action, standing, carrier_standing, adoption_standing, established_at, object_count, in_control,
			 awaiting_closure_since, closed_at, closed_by, closed_by_rule, recorded_at, handed_to,
			 carrier_version, carrier_subject_kind, carrier_subject, carrier_pending_reason, carrier_business_time,
			 adoption_generation, adoption_commission, adoption_provider, adoption_started_at, adoption_withdrawn,
			 self_generation, self_basis, self_declared_by, self_recorded_at, self_withdrawn`, "listed"),
		scanActualFulfillmentSegmentRow, actualFulfillmentSegmentPosition)
	if err != nil {
		return fail(err)
	}
	if page, err = withListedFacets(ctx, querier, actualFulfillmentSegmentPages, actualFulfillmentSegmentListed, query, base, args, page); err != nil {
		return fail(err)
	}
	var commissions []string
	for _, row := range page.Rows {
		if row.Adoption != nil {
			commissions = append(commissions, row.Adoption.Commission)
		}
	}
	numbers, err := commissionDocumentNumberings(ctx, querier, tenant, commissions)
	if err != nil {
		return fail(err)
	}
	for index := range page.Rows {
		if adoption := page.Rows[index].Adoption; adoption != nil {
			adoption.CommissionDocumentNumber = referencedNumbering(numbers, adoption.Commission)
		}
	}
	return page, nil
}

func scanActualFulfillmentSegmentRow(scanned pgx.Row) (ports.ActualFulfillmentSegmentCatalogueRow, error) {
	var (
		row                 ports.ActualFulfillmentSegmentCatalogueRow
		awaitingSince       *time.Time
		closedAt            *time.Time
		carrierVersion      *int32
		carrierKind         string
		carrierSubject      string
		carrierPending      string
		carrierBusinessTime *time.Time
		adoptionGeneration  *int32
		adoptionCommission  string
		adoptionProvider    string
		adoptionStartedAt   *time.Time
		adoptionWithdrawn   bool
		selfGeneration      *int32
		selfBasis           string
		selfDeclaredBy      string
		selfRecordedAt      *time.Time
		selfWithdrawn       bool
	)
	if err := scanned.Scan(
		&row.Segment, &row.ServiceAction, &row.Standing, &row.CarrierStanding, &row.AdoptionStanding,
		&row.EstablishedAt, &row.ObjectCount, &row.InControl,
		&awaitingSince, &closedAt, &row.ClosedBy, &row.ClosedByRule, &row.RecordedAt, &row.HandedTo,
		&carrierVersion, &carrierKind, &carrierSubject, &carrierPending, &carrierBusinessTime,
		&adoptionGeneration, &adoptionCommission, &adoptionProvider, &adoptionStartedAt, &adoptionWithdrawn,
		&selfGeneration, &selfBasis, &selfDeclaredBy, &selfRecordedAt, &selfWithdrawn,
	); err != nil {
		return ports.ActualFulfillmentSegmentCatalogueRow{}, err
	}
	row.EstablishedAt = row.EstablishedAt.UTC()
	row.RecordedAt = row.RecordedAt.UTC()
	row.AwaitingClosureSince = utcPointer(awaitingSince)
	row.ClosedAt = utcPointer(closedAt)
	if carrierVersion != nil {
		head := &ports.SegmentCarrierHead{
			Version:       int(*carrierVersion),
			SubjectKind:   carrierKind,
			Subject:       carrierSubject,
			PendingReason: carrierPending,
		}
		if carrierBusinessTime != nil {
			head.BusinessTime = carrierBusinessTime.UTC()
		}
		row.Carrier = head
	}
	if adoptionGeneration != nil {
		head := &ports.SegmentAdoptionHead{
			Generation: int(*adoptionGeneration),
			Commission: adoptionCommission,
			Provider:   adoptionProvider,
			Withdrawn:  adoptionWithdrawn,
		}
		if adoptionStartedAt != nil {
			head.StartedAt = adoptionStartedAt.UTC()
		}
		row.Adoption = head
	}
	if selfGeneration != nil {
		head := &ports.SegmentSelfPerformanceHead{
			Generation: int(*selfGeneration),
			Basis:      selfBasis,
			DeclaredBy: selfDeclaredBy,
			Withdrawn:  selfWithdrawn,
		}
		if selfRecordedAt != nil {
			head.RecordedAt = selfRecordedAt.UTC()
		}
		row.SelfPerformance = head
	}
	return row, nil
}

func actualFulfillmentSegmentPosition(row ports.ActualFulfillmentSegmentCatalogueRow, sortField string) cataloguepage.Position {
	value := cataloguepage.FormatInstant(row.EstablishedAt)
	if sortField == "segment" {
		value = row.Segment
	}
	return cataloguepage.Position{Value: value, Identity: []string{row.Segment}}
}

// fulfillmentParticipationListed 是参与册的取数来源：一行一版本，带派生的参与状况与所在段的服务动作、关段与否。
//
// 状况的判法先看在场（与写侧同一句），再看是不是链尾、有没有失效：被替代的旧版即使当时没离场也不算在场，失效版本没有当前控制。
const fulfillmentParticipationListed = `WITH listed AS (
    SELECT participation.segment_ref,
           participation.object_ref,
           participation.entry_kind,
           participation.entry_basis,
           participation.entered_at,
           COALESCE(participation.planned_ref, '') AS planned_ref,
           COALESCE(participation.end_kind, '') AS end_kind,
           COALESCE(participation.end_basis, '') AS end_basis,
           participation.ended_at,
           COALESCE(participation.terminated_by, '') AS terminated_by,
           COALESCE(participation.supersedes_entry_basis, '') AS supersedes,
           CASE WHEN ` + activeParticipationPredicate + ` THEN '` + ports.ParticipationStateInControl + `'
                WHEN NOT (` + currentParticipationPredicate + `) THEN '` + ports.ParticipationStateSuperseded + `'
                WHEN participation.voided THEN '` + ports.ParticipationStateVoided + `'
                ELSE '` + ports.ParticipationStateEnded + `' END AS state,
           COALESCE(segment.service_action, '` + ports.SegmentServiceActionUndeclared + `') AS service_action,
           segment.closed AS segment_closed,
           participation.recorded_at
      FROM transport_fulfillment.fulfillment_participation AS participation
      JOIN transport_fulfillment.actual_fulfillment_segment AS segment
        ON segment.tenant_id = participation.tenant_id
       AND segment.segment_ref = participation.segment_ref
     WHERE participation.tenant_id = $1)`

// fulfillmentParticipationPages 把 ports.FulfillmentParticipationPages 落到 listed 的列上。q 在段、对象、入场依据与计划段
// 引用上做字面包含。
var fulfillmentParticipationPages = ports.FulfillmentParticipationPages.MustBind(cataloguepage.Columns{
	Sorts:    map[string]string{"enteredAt": "entered_at", "object": "object_ref"},
	Identity: []string{"segment_ref", "object_ref", "entry_basis"},
	Filters: map[string]string{
		"state":             "state",
		ports.SegmentFilter: "segment_ref",
		ports.ObjectFilter:  "object_ref",
	},
	Keyword: []string{"segment_ref", "object_ref", "entry_basis", "planned_ref"},
})

// ListFulfillmentParticipations 上列履约参与的各版本：缺省先入场的在前，同刻按（段，对象，入场依据）正序。
func (catalogue *ReviewCatalogue) ListFulfillmentParticipations(
	ctx context.Context,
	tenant domain.TenantID, customers customerscope.Visibility,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.FulfillmentParticipationCatalogueRow], error) {
	fail := func(err error) (cataloguepage.Result[ports.FulfillmentParticipationCatalogueRow], error) {
		return cataloguepage.Result[ports.FulfillmentParticipationCatalogueRow]{}, fmt.Errorf("list fulfillment participations: %w", err)
	}
	if limit < 1 {
		return fail(fmt.Errorf("limit must be positive, got %d", limit))
	}
	base, args := customers.Cut("", []any{tenant.String()},
		customerscope.Object("object_ref"))
	plan, err := fulfillmentParticipationPages.Plan(query, base, args, limit)
	if err != nil {
		return fail(err)
	}
	querier, err := catalogue.db.ReadExecutor(ctx)
	if err != nil {
		return fail(err)
	}
	page, err := readCataloguePage(ctx, querier, query, plan, limit,
		fulfillmentParticipationListed+" "+plan.CountSQL("listed"),
		fulfillmentParticipationListed+" "+plan.PageSQL(
			`segment_ref, object_ref, entry_kind, entry_basis, entered_at, planned_ref,
			 end_kind, end_basis, ended_at, terminated_by, supersedes, state, service_action, segment_closed, recorded_at`, "listed"),
		scanFulfillmentParticipationRow, fulfillmentParticipationPosition)
	if err != nil {
		return fail(err)
	}
	return page, nil
}

func scanFulfillmentParticipationRow(scanned pgx.Row) (ports.FulfillmentParticipationCatalogueRow, error) {
	var (
		row     ports.FulfillmentParticipationCatalogueRow
		endedAt *time.Time
	)
	if err := scanned.Scan(
		&row.Segment, &row.Object, &row.EntryKind, &row.EntryBasis, &row.EnteredAt, &row.Planned,
		&row.EndKind, &row.EndBasis, &endedAt, &row.TerminatedBy, &row.Supersedes, &row.State,
		&row.ServiceAction, &row.SegmentClosed, &row.RecordedAt,
	); err != nil {
		return ports.FulfillmentParticipationCatalogueRow{}, err
	}
	row.EnteredAt = row.EnteredAt.UTC()
	row.RecordedAt = row.RecordedAt.UTC()
	row.EndedAt = utcPointer(endedAt)
	return row, nil
}

func fulfillmentParticipationPosition(row ports.FulfillmentParticipationCatalogueRow, sortField string) cataloguepage.Position {
	value := cataloguepage.FormatInstant(row.EnteredAt)
	if sortField == "object" {
		value = row.Object
	}
	return cataloguepage.Position{Value: value, Identity: []string{row.Segment, row.Object, row.EntryBasis}}
}

// actualCarrierJudgmentPages 把 ports.ActualCarrierJudgmentPages 落到判断版本表的列上。q 在段与承运主体上做字面包含。
var actualCarrierJudgmentPages = ports.ActualCarrierJudgmentPages.MustBind(cataloguepage.Columns{
	Sorts:    map[string]string{"formedAt": "formed_at", "segment": "segment_ref"},
	Identity: []string{"segment_ref", "sequence_no"},
	Filters:  map[string]string{ports.SegmentFilter: "segment_ref"},
	Keyword:  []string{"segment_ref", "COALESCE(subject_ref, '')"},
})

// ListActualCarrierJudgmentVersions 上列实际承运商判断的各版本：缺省新形成的在前，同刻按（段，版本序号）倒序。
func (catalogue *ReviewCatalogue) ListActualCarrierJudgmentVersions(
	ctx context.Context,
	tenant domain.TenantID, customers customerscope.Visibility,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.ActualCarrierJudgmentVersionRow], error) {
	fail := func(err error) (cataloguepage.Result[ports.ActualCarrierJudgmentVersionRow], error) {
		return cataloguepage.Result[ports.ActualCarrierJudgmentVersionRow]{}, fmt.Errorf("list actual carrier judgment versions: %w", err)
	}
	if limit < 1 {
		return fail(fmt.Errorf("limit must be positive, got %d", limit))
	}
	base, args := customers.Cut("tenant_id = $1", []any{tenant.String()},
		visibleSegment("actual_carrier_judgment_version.segment_ref"))
	plan, err := actualCarrierJudgmentPages.Plan(query, base, args, limit)
	if err != nil {
		return fail(err)
	}
	querier, err := catalogue.db.ReadExecutor(ctx)
	if err != nil {
		return fail(err)
	}
	const source = "transport_fulfillment.actual_carrier_judgment_version"
	page, err := readCataloguePage(ctx, querier, query, plan, limit, plan.CountSQL(source), plan.PageSQL(
		`segment_ref, sequence_no, COALESCE(subject_kind, ''), COALESCE(subject_ref, ''), COALESCE(pending_reason, ''),
		 business_time, formed_at, recorded_at`, source),
		scanActualCarrierJudgmentVersionRow, actualCarrierJudgmentVersionPosition)
	if err != nil {
		return fail(err)
	}
	return page, nil
}

func scanActualCarrierJudgmentVersionRow(scanned pgx.Row) (ports.ActualCarrierJudgmentVersionRow, error) {
	var (
		row     ports.ActualCarrierJudgmentVersionRow
		version int32
	)
	if err := scanned.Scan(
		&row.Segment, &version, &row.SubjectKind, &row.Subject, &row.PendingReason,
		&row.BusinessTime, &row.FormedAt, &row.RecordedAt,
	); err != nil {
		return ports.ActualCarrierJudgmentVersionRow{}, err
	}
	row.Version = int(version)
	row.BusinessTime = row.BusinessTime.UTC()
	row.FormedAt = row.FormedAt.UTC()
	row.RecordedAt = row.RecordedAt.UTC()
	return row, nil
}

func actualCarrierJudgmentVersionPosition(row ports.ActualCarrierJudgmentVersionRow, sortField string) cataloguepage.Position {
	value := cataloguepage.FormatInstant(row.FormedAt)
	if sortField == "segment" {
		value = row.Segment
	}
	return cataloguepage.Position{Value: value, Identity: []string{row.Segment, cataloguepage.FormatInteger(int64(row.Version))}}
}

// segmentCommissionAdoptionListed 是采用册的取数来源：一代一行，解除按（段，代）挂上。
const segmentCommissionAdoptionListed = `WITH listed AS (
    SELECT adoption.segment_ref,
           adoption.generation,
           adoption.commission_id,
           adoption.provider_ref,
           adoption.start_basis,
           adoption.started_at,
           COALESCE(adoption.adopted_by, '') AS adopted_by,
           adoption.recorded_at,
           withdrawal.generation IS NOT NULL AS withdrawn,
           COALESCE(withdrawal.withdrawn_by, '') AS withdrawn_by,
           COALESCE(withdrawal.start_change, '') AS start_change,
           COALESCE(withdrawal.start_before_basis, '') AS start_before_basis,
           withdrawal.start_before_at,
           COALESCE(withdrawal.start_after_basis, '') AS start_after_basis,
           withdrawal.start_after_at,
           withdrawal.recorded_at AS withdrawn_at
      FROM transport_fulfillment.segment_commission_adoption AS adoption
      LEFT JOIN transport_fulfillment.segment_commission_adoption_withdrawal AS withdrawal
        ON withdrawal.tenant_id = adoption.tenant_id
       AND withdrawal.segment_ref = adoption.segment_ref
       AND withdrawal.generation = adoption.generation
     WHERE adoption.tenant_id = $1)`

// segmentCommissionAdoptionPages 把 ports.SegmentCommissionAdoptionPages 落到 listed 的列上。q 在段、委托与服务方上做字面包含。
var segmentCommissionAdoptionPages = ports.SegmentCommissionAdoptionPages.MustBind(cataloguepage.Columns{
	Sorts:    map[string]string{"recordedAt": "recorded_at", "segment": "segment_ref"},
	Identity: []string{"segment_ref", "generation"},
	Filters:  map[string]string{ports.SegmentFilter: "segment_ref"},
	Keyword:  []string{"segment_ref", "commission_id", "provider_ref"},
})

// ListSegmentCommissionAdoptions 上列段采用委托的各代：缺省新登记的在前，同刻按（段，代）倒序。所引委托的单据号只对切出的
// 本页现读。
func (catalogue *ReviewCatalogue) ListSegmentCommissionAdoptions(
	ctx context.Context,
	tenant domain.TenantID, customers customerscope.Visibility,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.SegmentCommissionAdoptionCatalogueRow], error) {
	fail := func(err error) (cataloguepage.Result[ports.SegmentCommissionAdoptionCatalogueRow], error) {
		return cataloguepage.Result[ports.SegmentCommissionAdoptionCatalogueRow]{}, fmt.Errorf("list segment commission adoptions: %w", err)
	}
	if limit < 1 {
		return fail(fmt.Errorf("limit must be positive, got %d", limit))
	}
	base, args := customers.Cut("", []any{tenant.String()},
		visibleSegment("listed.segment_ref"))
	plan, err := segmentCommissionAdoptionPages.Plan(query, base, args, limit)
	if err != nil {
		return fail(err)
	}
	querier, err := catalogue.db.ReadExecutor(ctx)
	if err != nil {
		return fail(err)
	}
	page, err := readCataloguePage(ctx, querier, query, plan, limit,
		segmentCommissionAdoptionListed+" "+plan.CountSQL("listed"),
		segmentCommissionAdoptionListed+" "+plan.PageSQL(
			`segment_ref, generation, commission_id, provider_ref, start_basis, started_at, adopted_by, recorded_at,
			 withdrawn, withdrawn_by, start_change, start_before_basis, start_before_at, start_after_basis, start_after_at,
			 withdrawn_at`, "listed"),
		scanSegmentCommissionAdoptionRow, segmentCommissionAdoptionPosition)
	if err != nil {
		return fail(err)
	}
	commissions := make([]string, 0, len(page.Rows))
	for _, row := range page.Rows {
		commissions = append(commissions, row.Commission)
	}
	numbers, err := commissionDocumentNumberings(ctx, querier, tenant, commissions)
	if err != nil {
		return fail(err)
	}
	for index := range page.Rows {
		page.Rows[index].CommissionDocumentNumber = referencedNumbering(numbers, page.Rows[index].Commission)
	}
	return page, nil
}

func scanSegmentCommissionAdoptionRow(scanned pgx.Row) (ports.SegmentCommissionAdoptionCatalogueRow, error) {
	var (
		row              ports.SegmentCommissionAdoptionCatalogueRow
		generation       int32
		withdrawn        bool
		withdrawal       ports.SegmentAdoptionWithdrawalRow
		startBeforeAt    *time.Time
		startAfterAt     *time.Time
		withdrawalLogged *time.Time
	)
	if err := scanned.Scan(
		&row.Segment, &generation, &row.Commission, &row.Provider, &row.StartBasis, &row.StartedAt, &row.AdoptedBy,
		&row.RecordedAt,
		&withdrawn, &withdrawal.WithdrawnBy, &withdrawal.StartChange, &withdrawal.StartBeforeBasis, &startBeforeAt,
		&withdrawal.StartAfterBasis, &startAfterAt, &withdrawalLogged,
	); err != nil {
		return ports.SegmentCommissionAdoptionCatalogueRow{}, err
	}
	row.Generation = int(generation)
	row.StartedAt = row.StartedAt.UTC()
	row.RecordedAt = row.RecordedAt.UTC()
	if withdrawn {
		if startBeforeAt != nil {
			withdrawal.StartBeforeAt = startBeforeAt.UTC()
		}
		if withdrawalLogged != nil {
			withdrawal.RecordedAt = withdrawalLogged.UTC()
		}
		withdrawal.StartAfterAt = utcPointer(startAfterAt)
		row.Withdrawal = &withdrawal
	}
	return row, nil
}

func segmentCommissionAdoptionPosition(row ports.SegmentCommissionAdoptionCatalogueRow, sortField string) cataloguepage.Position {
	value := cataloguepage.FormatInstant(row.RecordedAt)
	if sortField == "segment" {
		value = row.Segment
	}
	return cataloguepage.Position{Value: value, Identity: []string{row.Segment, cataloguepage.FormatInteger(int64(row.Generation))}}
}

// utcPointer 把可空时刻换成 UTC；空的仍是空。
func utcPointer(at *time.Time) *time.Time {
	if at == nil {
		return nil
	}
	utc := at.UTC()
	return &utc
}

// withListedFacets 把本册点名的分面计数补进已经切好的一页（ADR-0378 决定五）。listed 是取页用的同一段 WITH，导出名是 listed；
// args 是这段已经占用的参数。没点名分面的册一句都不发。
func withListedFacets[Row any](
	ctx context.Context,
	querier bentopg.Querier,
	binding *cataloguepage.Binding,
	listed string,
	query cataloguepage.Query,
	base string,
	args []any,
	page cataloguepage.Result[Row],
) (cataloguepage.Result[Row], error) {
	plans, err := binding.FacetPlans(query, base, args)
	if err != nil || len(plans) == 0 {
		return page, err
	}
	facets := make(cataloguepage.Facets, len(plans))
	for _, plan := range plans {
		found, err := facetValueCounts(ctx, querier, listed+" "+plan.SQL("listed"), plan.Args)
		if err != nil {
			return cataloguepage.Result[Row]{}, err
		}
		facets[plan.Dimension] = plan.Counts(found)
	}
	page.Facets = facets
	return page, nil
}

func facetValueCounts(ctx context.Context, querier bentopg.Querier, statement string, args []any) (map[string]int64, error) {
	rows, err := querier.Query(ctx, statement, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	found := make(map[string]int64)
	for rows.Next() {
		var value string
		var count int64
		if err := rows.Scan(&value, &count); err != nil {
			return nil, err
		}
		found[value] = count
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return found, nil
}
