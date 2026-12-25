package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
)

// CaseReview 实现案件侧三张查阅页的伴生列表读端口（ports.TriageReviewRead、
// ports.CaseReviewRead、ports.ClaimsRecoveryReviewRead；ADR-0077，票
// admin-skeleton-closure-batch/06）。目录侧的列表读面在 catalogue_read.go，
// 本类型不触碰。
//
// 一个类型实现三组端口：三页共用同一读库与同一转写纪律，分设三个类型只会让装配点
// 看起来能只配一半。目录上列是照实转写，不经领域重建门：重建是写路与按键读回的
// 纪律（坏行要在那里响亮），检索列面把登记的字段原样透出。发作期行连同分诊结论
// 同键左联（0002 两表同笔提交）；索赔行按补充期限子表计版本数；追偿行按动作子表
// 各种类取最近节点——连、计、取末都是转写不是判断。
//
// 所有语句显式携带租户条件（ADR-0003）；读走 ReadExecutor，事务外用显式注入的
// 连接池。
type CaseReview struct {
	db *bentopg.DB
}

var _ ports.TriageReviewRead = (*CaseReview)(nil)
var _ ports.CaseReviewRead = (*CaseReview)(nil)
var _ ports.ClaimsRecoveryReviewRead = (*CaseReview)(nil)

func NewCaseReview(db *bentopg.DB) (*CaseReview, error) {
	if db == nil {
		return nil, fmt.Errorf("visibility exception postgres: db is nil")
	}
	return &CaseReview{db: db}, nil
}

// signalStepExpression 是 domain.SignalStep 在库里的判据：归到案件的往下看案件（规则说立了案而没记是哪件的也算，那件确实立过）；没归
// 的里头，影响已过去的不用再理，其余照分诊结论。
const signalStepExpression = `(CASE
	WHEN link.case_id IS NOT NULL OR c.outcome = 'AUTO_ESTABLISH' THEN 'ON_CASE'
	WHEN e.ended_at IS NOT NULL THEN 'OVER'
	WHEN c.outcome = 'ATTACH_TO_EXISTING' THEN 'ATTACH'
	WHEN c.outcome = 'NO_CASE' THEN 'WATCH'
	ELSE 'REVIEW' END)`

// customerNoticeExpression 是 domain.CustomerNoticeStage 在库里的判据。judged 是当前那一份披露决定，sent 是照它发出的通知；通知只看
// 最后一个节点——失败之后重发成功的算已发出。
const customerNoticeExpression = `(CASE
	WHEN judged.conclusion IS NULL THEN 'NOT_JUDGED'
	WHEN judged.conclusion = 'NOT_YET_DISCLOSABLE' THEN 'WITHHELD'
	WHEN judged.conclusion = 'AWAITING_AUTHORIZATION' THEN 'AWAITING_AUTHORIZATION'
	WHEN sent.notification_id IS NULL OR sent.milestones->-1->>'milestone' = 'GENERATED' THEN 'TO_SEND'
	WHEN sent.milestones->-1->>'milestone' = 'FAILED' THEN 'SEND_FAILED'
	WHEN sent.milestones->-1->>'milestone' = 'CUSTOMER_CONFIRMED' THEN 'CONFIRMED'
	ELSE 'SENT' END)`

// customerNoticeOf 把一条信号的当前披露决定与它的通知联上来，episode 是记着发作期的那张表的别名。同一条信号对同一个客户先后可有几份
// 决定（待授权，再到确认后的披露），取最晚的一份。
func customerNoticeOf(episode string) string {
	return `
		LEFT JOIN LATERAL (
			SELECT decision.tenant_id, decision.episode_id, decision.customer_ref, decision.decided_at, decision.disclosure_policy_ref,
			       decision.conclusion, decision.content_ref, decision.decided_by, decision.authorizes_decided_at
			  FROM visibility_exception.disclosure_decision AS decision
			 WHERE decision.tenant_id = ` + episode + `.tenant_id
			   AND decision.episode_id = ` + episode + `.episode_id
			 ORDER BY decision.decided_at DESC
			 LIMIT 1) AS judged ON true
		LEFT JOIN visibility_exception.customer_notification AS sent
		  ON sent.tenant_id = judged.tenant_id
		 AND sent.customer_ref = judged.customer_ref
		 AND sent.episode_id = judged.episode_id
		 AND sent.decided_at = judged.decided_at`
}

// signalEpisodePages 把 ports.SignalEpisodePages 落到列上。outcome 落在左联进来的分诊结论上，尚未分诊的发作期该列为空、不落
// 在任何一个词上；q 在发作期标识、包裹、信号种类与告诉客户的那几格上做字面包含，还没看过要不要告诉的那几格为空、不命中。
var signalEpisodePages = ports.SignalEpisodePages.MustBind(cataloguepage.Columns{
	Sorts:    map[string]string{"startedAt": "e.started_at", "lastHitAt": "e.last_hit_at", "parcel": "e.parcel_ref"},
	Identity: []string{"e.episode_id"},
	Filters: map[string]string{
		"outcome": "c.outcome", "step": signalStepExpression, "notice": customerNoticeExpression,
		"ongoing": "(e.ended_at IS NULL)::text",
		"parcel":  "e.parcel_ref", "kind": "e.kind_ref", "case": "link.case_id", "episode": "e.episode_id",
		"customer": "judged.customer_ref",
	},
	Keyword:   []string{"e.episode_id", "e.parcel_ref", "e.kind_ref", "judged.customer_ref", "sent.notification_id", "sent.channel_ref"},
	KeywordOr: "parcel",
})

// signalEpisodeSource 是信号册的取数来源：发作期、它的分诊结论、归到的案件，以及对客户走到哪一步。
var signalEpisodeSource = `visibility_exception.signal_episode e
		LEFT JOIN visibility_exception.triage_conclusion c
		  ON c.tenant_id = e.tenant_id
		 AND c.episode_id = e.episode_id
		LEFT JOIN visibility_exception.case_signal AS link
		  ON link.tenant_id = e.tenant_id
		 AND link.episode_id = e.episode_id` + customerNoticeOf("e")

// ListSignalEpisodes 上列信号发作期册，按查询的筛选、q 与排序取游标之后的一页；缺省是新近首启在前，同刻按发作期标识倒序。
// 0002 另立的到达序 seq 是 FindLatest 的并列裁决序，不是行标识，不进游标。
func (review *CaseReview) ListSignalEpisodes(
	ctx context.Context,
	tenant domain.TenantID, customers customerscope.Visibility,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.SignalEpisodeCatalogueRow], error) {
	page, err := readVisiblePage(ctx, review.db, signalEpisodePages, query, tenant, "e.tenant_id = $1", customers,
		customerscope.Parcel("e.parcel_ref"), limit,
		pageSources{
			count: signalEpisodeSource,
			page: signalEpisodeSource + `
				LEFT JOIN visibility_exception.exception_case AS held
				  ON held.tenant_id = link.tenant_id
				 AND held.case_id = link.case_id
				LEFT JOIN visibility_exception.notification_policy AS promised
				  ON promised.tenant_id = judged.tenant_id
				 AND promised.disclosure_policy_ref = judged.disclosure_policy_ref
				 AND judged.conclusion = 'DISCLOSE'`,
			selection: `e.episode_id, e.parcel_ref, e.kind_ref, e.causal_condition, e.fact_basis, e.rule_ref, e.confidence_ref,
				e.hits, e.started_at, e.last_hit_at,
				COALESCE(e.release_basis, ''), e.ended_at, COALESCE(e.ended_by, ''),
				COALESCE(e.prior_episode, ''),
				COALESCE(c.outcome, ''), COALESCE(c.rule_ref, ''), c.triaged_at,
				` + signalStepExpression + `,
				COALESCE(link.case_id, ''), COALESCE(held.document_number, ''), COALESCE(held.phase, ''),
				COALESCE(link.linkage, ''), COALESCE(link.grounds, ''), COALESCE(link.linked_by, ''), link.linked_at,
				` + customerNoticeExpression + `,
				COALESCE(judged.customer_ref, ''), COALESCE(judged.disclosure_policy_ref, ''), COALESCE(judged.content_ref, ''),
				COALESCE(judged.decided_by, ''), judged.decided_at, judged.authorizes_decided_at IS NOT NULL,
				COALESCE(sent.notification_id, ''), COALESCE(sent.channel_ref, promised.channel_ref, ''), COALESCE(sent.obligation_ref, ''),
				COALESCE(sent.deadline, judged.decided_at + promised.deadline_after),
				sent.milestones,
				(SELECT json_build_object(
				        'notifiedBy', manual.notified_by, 'method', manual.method,
				        'original', manual.original_ref, 'recordedAt', manual.recorded_at)
				   FROM visibility_exception.customer_notification_manual_record AS manual
				  WHERE manual.tenant_id = sent.tenant_id
				    AND manual.notification_id = sent.notification_id)`,
		},
		scanSignalEpisode, signalEpisodePosition)
	if err != nil {
		return cataloguepage.Result[ports.SignalEpisodeCatalogueRow]{}, fmt.Errorf("list signal episodes: %w", err)
	}
	return page, nil
}

func scanSignalEpisode(rows pgx.Rows) (ports.SignalEpisodeCatalogueRow, error) {
	var (
		row           ports.SignalEpisodeCatalogueRow
		held          ports.SignalCaseRow
		basisJSON     []byte
		hits          int32
		endedAt       *time.Time
		triagedAt     *time.Time
		linkedAt      *time.Time
		milestonesRaw []byte
		manualRaw     []byte
	)
	if err := rows.Scan(
		&row.EpisodeID, &row.Parcel, &row.Kind, &row.CausalCondition, &basisJSON, &row.Rule, &row.Confidence,
		&hits, &row.StartedAt, &row.LastHitAt,
		&row.ReleaseBasis, &endedAt, &row.EndedBy,
		&row.PriorEpisode,
		&row.Outcome, &row.OutcomeRule, &triagedAt,
		&row.Step,
		&held.CaseID, &held.DocumentNumber, &held.Phase, &held.Linkage, &held.Grounds, &held.LinkedBy, &linkedAt,
		&row.Notice.Stage, &row.Notice.Customer, &row.Notice.Policy, &row.Notice.Content,
		&row.Notice.DecidedBy, &row.Notice.DecidedAt, &row.Notice.Authorized,
		&row.Notice.NotificationID, &row.Notice.Channel, &row.Notice.Obligation, &row.Notice.Deadline,
		&milestonesRaw, &manualRaw,
	); err != nil {
		return ports.SignalEpisodeCatalogueRow{}, err
	}
	if linkedAt != nil {
		held.LinkedAt = linkedAt.UTC()
		row.OnCase = &held
	}
	var err error
	if row.Notice.Milestones, err = notificationMilestonesOf(milestonesRaw); err != nil {
		return ports.SignalEpisodeCatalogueRow{}, err
	}
	if row.Notice.ManualRecord, err = manualNotificationNoteOf(manualRaw); err != nil {
		return ports.SignalEpisodeCatalogueRow{}, err
	}
	row.Notice.DecidedAt, row.Notice.Deadline = utcOrNil(row.Notice.DecidedAt), utcOrNil(row.Notice.Deadline)
	row.Hits = int64(hits)
	var basis []signalFactBasisRow
	if err := json.Unmarshal(basisJSON, &basis); err != nil {
		return ports.SignalEpisodeCatalogueRow{}, fmt.Errorf("fact basis: %w", err)
	}
	row.FactBasis = make([]ports.SignalEpisodeFactBasisRow, 0, len(basis))
	for _, item := range basis {
		row.FactBasis = append(row.FactBasis, ports.SignalEpisodeFactBasisRow(item))
	}
	row.EndedAt, row.TriagedAt = utcOrNil(endedAt), utcOrNil(triagedAt)
	row.StartedAt = row.StartedAt.UTC()
	row.LastHitAt = row.LastHitAt.UTC()
	return row, nil
}

func signalEpisodePosition(row ports.SignalEpisodeCatalogueRow, sortField string) cataloguepage.Position {
	value := row.Parcel
	switch sortField {
	case "startedAt":
		value = cataloguepage.FormatInstant(row.StartedAt)
	case "lastHitAt":
		value = cataloguepage.FormatInstant(row.LastHitAt)
	}
	return cataloguepage.Position{Value: value, Identity: []string{row.EpisodeID}}
}

// dispositionRequestPages 把 ports.DispositionRequestPages 落到列上。judgment 落在请求行自己的答复列上；q 里的案件单据号取自
// 左联进来的案件行，案件没有号或不在案件册上时那一列为空、不命中。
var dispositionRequestPages = ports.DispositionRequestPages.MustBind(cataloguepage.Columns{
	Sorts:    map[string]string{"sentAt": "r.sent_at"},
	Identity: []string{"r.request_id"},
	Filters:  map[string]string{"judgment": "r.judgment"},
	Keyword:  []string{"r.request_id", "r.case_id", "c.document_number", "r.action_ref"},
})

// ListDispositionRequests 上列处置请求册，按查询的筛选、q 与排序取游标之后的一页；缺省是新近发送在前，同刻按请求标识倒序。
// 被替代的行照列——替代不是删除，版本链在册面上完整可见。所属案件的单据号按（租户，案件标识）左联带出。
func (review *CaseReview) ListDispositionRequests(
	ctx context.Context,
	tenant domain.TenantID, customers customerscope.Visibility,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.DispositionRequestCatalogueRow], error) {
	const source = `visibility_exception.disposition_request r
		LEFT JOIN visibility_exception.exception_case c
		  ON c.tenant_id = r.tenant_id
		 AND c.case_id = r.case_id`
	page, err := readVisiblePage(ctx, review.db, dispositionRequestPages, query, tenant, "r.tenant_id = $1", customers,
		customerscope.Parcel("c.root_parcel"), limit,
		pageSources{
			count: source,
			page:  source,
			selection: `r.request_id, r.case_id, COALESCE(c.document_number, ''),
				r.target_context, r.action_ref, r.scope_ref,
				r.reason, r.evidence_ref, r.intent_version, r.sent_at, r.acceptance_window,
				COALESCE(r.judgment, ''), r.judged_at,
				COALESCE(r.cancellation, ''), COALESCE(r.superseded_by, '')`,
		},
		scanDispositionRequest, dispositionRequestPosition)
	if err != nil {
		return cataloguepage.Result[ports.DispositionRequestCatalogueRow]{}, fmt.Errorf("list disposition requests: %w", err)
	}
	return page, nil
}

func scanDispositionRequest(rows pgx.Rows) (ports.DispositionRequestCatalogueRow, error) {
	var (
		row              ports.DispositionRequestCatalogueRow
		intentVersion    int32
		acceptanceWindow *time.Time
		judgedAt         *time.Time
	)
	if err := rows.Scan(
		&row.RequestID, &row.CaseID, &row.CaseDocumentNumber, &row.TargetContext, &row.Action, &row.Scope,
		&row.Reason, &row.Evidence, &intentVersion, &row.SentAt, &acceptanceWindow,
		&row.Judgment, &judgedAt,
		&row.Cancellation, &row.SupersededBy,
	); err != nil {
		return ports.DispositionRequestCatalogueRow{}, err
	}
	row.IntentVersion = int64(intentVersion)
	if acceptanceWindow != nil {
		utc := acceptanceWindow.UTC()
		row.AcceptanceWindow = &utc
	}
	if judgedAt != nil {
		utc := judgedAt.UTC()
		row.JudgedAt = &utc
	}
	row.SentAt = row.SentAt.UTC()
	return row, nil
}

func dispositionRequestPosition(row ports.DispositionRequestCatalogueRow, _ string) cataloguepage.Position {
	return cataloguepage.Position{Value: cataloguepage.FormatInstant(row.SentAt), Identity: []string{row.RequestID}}
}

// caseParcelsExpression 是案件上的各件货：根包裹，和案件上每条信号的包裹。
const caseParcelsExpression = `(ARRAY[k.root_parcel] || ARRAY(
	SELECT carried.parcel_ref
	  FROM visibility_exception.case_signal AS placed
	  JOIN visibility_exception.signal_episode AS carried
	    ON carried.tenant_id = placed.tenant_id
	   AND carried.episode_id = placed.episode_id
	 WHERE placed.tenant_id = k.tenant_id
	   AND placed.case_id = k.case_id))`

// exceptionCasePages 把 ports.ExceptionCasePages 落到列上；phase 落在存词的 phase 列上，q 的单据号列可空，没有号的案件不命中它。
// kind 落在左联进来的那条信号上，没记是哪条信号立的案件该列为空、不落在任何一种上。
var exceptionCasePages = ports.ExceptionCasePages.MustBind(cataloguepage.Columns{
	Sorts:    map[string]string{"establishedAt": "k.established_at", "rootParcel": "k.root_parcel"},
	Identity: []string{"k.case_id"},
	Filters: map[string]string{
		"phase": "k.phase", "parcel": caseParcelsExpression, "case": "k.case_id", "main": "k.merged_into", "kind": "founding.kind_ref",
	},
	MultiValued: []string{"parcel"},
	Keyword:     []string{"k.case_id", "k.document_number", "k.root_parcel", "k.responsible_team"},
	KeywordOr:   "parcel",
})

// exceptionCaseSource 把案件连同它为之而立的那条信号联上来；一件案件只为一条信号而立（case_signal_one_founding_signal），行数不增。
const exceptionCaseSource = `visibility_exception.exception_case k
		LEFT JOIN visibility_exception.case_signal AS link
		  ON link.tenant_id = k.tenant_id
		 AND link.case_id = k.case_id
		 AND link.linkage <> 'ATTACHED'
		LEFT JOIN visibility_exception.signal_episode AS founding
		  ON founding.tenant_id = link.tenant_id
		 AND founding.episode_id = link.episode_id`

// ListExceptionCases 上列异常案件册，按查询的筛选、q 与排序取游标之后的一页；缺省是新近建立在前，同刻按案件标识倒序。
func (review *CaseReview) ListExceptionCases(
	ctx context.Context,
	tenant domain.TenantID, customers customerscope.Visibility,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.ExceptionCaseCatalogueRow], error) {
	page, err := readVisiblePage(ctx, review.db, exceptionCasePages, query, tenant, "k.tenant_id = $1", customers,
		customerscope.Parcel("k.root_parcel"), limit,
		pageSources{
			count: exceptionCaseSource,
			page: exceptionCaseSource + `
				LEFT JOIN visibility_exception.exception_case AS main
				  ON main.tenant_id = k.tenant_id
				 AND main.case_id = k.merged_into`,
			selection: `k.case_id, COALESCE(k.document_number, ''), COALESCE(k.document_number_absence, ''),
				k.root_parcel, k.impact_scope, k.responsible_team, k.phase,
				k.established_at, k.first_response, k.closed_at,
				COALESCE(k.conclusion, ''), COALESCE(k.merged_into, ''), COALESCE(main.document_number, ''),
				COALESCE(k.first_response_by, ''), COALESCE(k.closed_by, ''),
				COALESCE(founding.episode_id, ''), COALESCE(founding.kind_ref, ''), COALESCE(founding.confidence_ref, ''),
				founding.started_at, founding.ended_at,
				COALESCE(link.linkage, ''), COALESCE(link.grounds, ''), COALESCE(link.linked_by, ''),
				ARRAY(SELECT DISTINCT ` + customerNoticeExpression + `
				        FROM visibility_exception.case_signal AS noticed` + customerNoticeOf("noticed") + `
				       WHERE noticed.tenant_id = k.tenant_id AND noticed.case_id = k.case_id),
				(SELECT count(*) FROM visibility_exception.case_signal AS of_case
				  WHERE of_case.tenant_id = k.tenant_id AND of_case.case_id = k.case_id),
				(SELECT count(*) FROM visibility_exception.case_evidence AS cited
				  WHERE cited.tenant_id = k.tenant_id AND cited.case_id = k.case_id),
				(SELECT count(*) FROM visibility_exception.recovery_matter AS matter
				  WHERE matter.tenant_id = k.tenant_id AND matter.case_id = k.case_id),
				(SELECT count(*) FROM visibility_exception.disposition_request AS asked
				  WHERE asked.tenant_id = k.tenant_id AND asked.case_id = k.case_id),
				(SELECT count(*) FROM visibility_exception.exception_case AS merged
				  WHERE merged.tenant_id = k.tenant_id AND merged.merged_into = k.case_id)`,
		},
		scanExceptionCase, exceptionCasePosition)
	if err != nil {
		return cataloguepage.Result[ports.ExceptionCaseCatalogueRow]{}, fmt.Errorf("list exception cases: %w", err)
	}
	return page, nil
}

func scanExceptionCase(rows pgx.Rows) (ports.ExceptionCaseCatalogueRow, error) {
	var (
		row                           ports.ExceptionCaseCatalogueRow
		founding                      ports.CaseFoundingSignalRow
		number, documentNumberAbsence string
		signalStartedAt               *time.Time
	)
	if err := rows.Scan(
		&row.CaseID, &number, &documentNumberAbsence,
		&row.RootParcel, &row.ImpactScope, &row.ResponsibleTeam, &row.Phase,
		&row.EstablishedAt, &row.FirstResponse, &row.ClosedAt,
		&row.Conclusion, &row.MergedInto, &row.MergedIntoNumber,
		&row.FirstResponseBy, &row.ClosedBy,
		&founding.EpisodeID, &founding.Kind, &founding.Confidence, &signalStartedAt, &founding.EndedAt,
		&founding.Linkage, &founding.Grounds, &founding.LinkedBy,
		&row.Notices, &row.Signals, &row.Evidence, &row.Recoveries, &row.DispositionAsks, &row.MergedCases,
	); err != nil {
		return ports.ExceptionCaseCatalogueRow{}, err
	}
	var err error
	if row.DocumentNumber, row.DocumentNumberAbsence, err = documentNumberColumns(number, documentNumberAbsence); err != nil {
		return ports.ExceptionCaseCatalogueRow{}, fmt.Errorf("case %s: %w", row.CaseID, err)
	}
	if signalStartedAt != nil {
		founding.StartedAt, founding.EndedAt = signalStartedAt.UTC(), utcOrNil(founding.EndedAt)
		row.Founding = &founding
	}
	row.EstablishedAt, row.FirstResponse, row.ClosedAt = row.EstablishedAt.UTC(), utcOrNil(row.FirstResponse), utcOrNil(row.ClosedAt)
	return row, nil
}

// ListCaseEvidence 交出一件案件引用的各项证据，先引的在前。先按案件的包裹核看不看得见：看不见的与不在册的同答一声没有。
func (review *CaseReview) ListCaseEvidence(
	ctx context.Context,
	tenant domain.TenantID, customers customerscope.Visibility,
	id domain.CaseID,
) ([]ports.CaseEvidenceRow, bool, error) {
	querier, err := review.db.ReadExecutor(ctx)
	if err != nil {
		return nil, false, fmt.Errorf("list case evidence: %w", err)
	}
	condition, args := customers.Cut("held.tenant_id = $1 AND held.case_id = $2",
		[]any{tenant.String(), id.String()}, customerscope.Parcel("held.root_parcel"))
	var visible bool
	if err := querier.QueryRow(ctx,
		`SELECT EXISTS (SELECT 1 FROM visibility_exception.exception_case AS held WHERE `+condition+`)`, args...).Scan(&visible); err != nil {
		return nil, false, fmt.Errorf("list case evidence: %w", err)
	}
	if !visible {
		return nil, false, nil
	}
	rows, err := querier.Query(ctx,
		`SELECT cited.evidence_id, cited.label, cited.cited_by, cited.cited_at,
		        item.provider_ref, item.content_digest, item.submitted_at,
		        item.appraisal, COALESCE(item.appraisal_basis, ''), COALESCE(item.appraised_by, ''), item.appraised_at,
		        (SELECT json_agg(json_build_object('scope', prepared.scope, 'redactedDigest', prepared.redacted_digest, 'preparedAt', prepared.prepared_at)
		                         ORDER BY prepared.prepared_at, prepared.scope)
		           FROM visibility_exception.evidence_disclosure_version AS prepared
		          WHERE prepared.tenant_id = cited.tenant_id AND prepared.evidence_id = cited.evidence_id)
		   FROM visibility_exception.case_evidence AS cited
		   JOIN visibility_exception.evidence_item AS item
		     ON item.tenant_id = cited.tenant_id AND item.evidence_id = cited.evidence_id
		  WHERE cited.tenant_id = $1 AND cited.case_id = $2
		  ORDER BY cited.cited_at, cited.evidence_id`,
		tenant.String(), id.String())
	if err != nil {
		return nil, false, fmt.Errorf("list case evidence: %w", err)
	}
	defer rows.Close()
	evidence := []ports.CaseEvidenceRow{}
	for rows.Next() {
		var (
			row         ports.CaseEvidenceRow
			preparedRaw []byte
		)
		if err := rows.Scan(
			&row.EvidenceID, &row.Label, &row.CitedBy, &row.CitedAt,
			&row.Provider, &row.ContentDigest, &row.SubmittedAt,
			&row.Appraisal, &row.AppraisalBasis, &row.AppraisedBy, &row.AppraisedAt, &preparedRaw,
		); err != nil {
			return nil, false, fmt.Errorf("list case evidence: %w", err)
		}
		row.CitedAt, row.SubmittedAt, row.AppraisedAt = row.CitedAt.UTC(), row.SubmittedAt.UTC(), utcOrNil(row.AppraisedAt)
		if row.Disclosures, err = evidenceDisclosuresOf(preparedRaw); err != nil {
			return nil, false, fmt.Errorf("list case evidence: %w", err)
		}
		evidence = append(evidence, row)
	}
	if err := rows.Err(); err != nil {
		return nil, false, fmt.Errorf("list case evidence: %w", err)
	}
	return evidence, true, nil
}

func evidenceDisclosuresOf(raw []byte) ([]ports.EvidenceDisclosureRow, error) {
	if len(raw) == 0 {
		return nil, nil
	}
	var prepared []struct {
		Scope          string    `json:"scope"`
		RedactedDigest string    `json:"redactedDigest"`
		PreparedAt     time.Time `json:"preparedAt"`
	}
	if err := json.Unmarshal(raw, &prepared); err != nil {
		return nil, fmt.Errorf("evidence disclosures: %w", err)
	}
	disclosures := make([]ports.EvidenceDisclosureRow, 0, len(prepared))
	for _, version := range prepared {
		disclosures = append(disclosures, ports.EvidenceDisclosureRow{
			Scope: version.Scope, RedactedDigest: version.RedactedDigest, PreparedAt: version.PreparedAt.UTC(),
		})
	}
	return disclosures, nil
}

func exceptionCasePosition(row ports.ExceptionCaseCatalogueRow, sortField string) cataloguepage.Position {
	value := row.RootParcel
	if sortField == "establishedAt" {
		value = cataloguepage.FormatInstant(row.EstablishedAt)
	}
	return cataloguepage.Position{Value: value, Identity: []string{row.CaseID}}
}

// customerNotificationPages 把 ports.CustomerNotificationPages 落到列上；q 在通知标识、客户、发作期与渠道上做字面包含。
var customerNotificationPages = ports.CustomerNotificationPages.MustBind(cataloguepage.Columns{
	Sorts:    map[string]string{"decidedAt": "decided_at"},
	Identity: []string{"notification_id"},
	Keyword:  []string{"notification_id", "customer_ref", "episode_id", "channel_ref"},
})

// ListCustomerNotifications 上列客户异常通知册，按查询的 q 与排序取游标之后的一页；缺省是新近决定在前，同刻按通知标识倒序。
// 过程节点整列照 milestones jsonb 转写（写侧 notificationMilestoneRow 的键形状，两侧共一份）。
func (review *CaseReview) ListCustomerNotifications(
	ctx context.Context,
	tenant domain.TenantID, customers customerscope.Visibility,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.CustomerNotificationCatalogueRow], error) {
	const source = "visibility_exception.customer_notification"
	page, err := readVisiblePage(ctx, review.db, customerNotificationPages, query, tenant, "tenant_id = $1", customers,
		customerscope.Account("customer_ref"), limit,
		pageSources{
			count: source,
			page:  source,
			selection: `notification_id, customer_ref, episode_id, decided_at,
				disclosure_policy_ref, content_ref, deadline,
				channel_ref, obligation_ref, milestones,
				(SELECT json_build_object(
				        'notifiedBy', manual.notified_by, 'method', manual.method,
				        'original', manual.original_ref, 'recordedAt', manual.recorded_at)
				   FROM visibility_exception.customer_notification_manual_record AS manual
				  WHERE manual.tenant_id = customer_notification.tenant_id
				    AND manual.notification_id = customer_notification.notification_id)`,
		},
		scanCustomerNotification, customerNotificationPosition)
	if err != nil {
		return cataloguepage.Result[ports.CustomerNotificationCatalogueRow]{}, fmt.Errorf("list customer notifications: %w", err)
	}
	return page, nil
}

func scanCustomerNotification(rows pgx.Rows) (ports.CustomerNotificationCatalogueRow, error) {
	var (
		row           ports.CustomerNotificationCatalogueRow
		milestonesRaw []byte
		manualRaw     []byte
	)
	if err := rows.Scan(
		&row.NotificationID, &row.Customer, &row.Episode, &row.DecidedAt,
		&row.Policy, &row.Content, &row.Deadline,
		&row.Channel, &row.Obligation, &milestonesRaw, &manualRaw,
	); err != nil {
		return ports.CustomerNotificationCatalogueRow{}, err
	}
	var err error
	if row.ManualRecord, err = manualNotificationNoteOf(manualRaw); err != nil {
		return ports.CustomerNotificationCatalogueRow{}, err
	}
	if row.Milestones, err = notificationMilestonesOf(milestonesRaw); err != nil {
		return ports.CustomerNotificationCatalogueRow{}, err
	}
	row.DecidedAt = row.DecidedAt.UTC()
	row.Deadline = row.Deadline.UTC()
	return row, nil
}

// notificationMilestonesOf 把 milestones jsonb 转写成过程节点，键形状与写侧 notificationMilestoneRow 共一份；没有通知时那一列为空，
// 交回空切片。
func notificationMilestonesOf(raw []byte) ([]ports.NotificationMilestoneNode, error) {
	if len(raw) == 0 {
		return nil, nil
	}
	var nodes []notificationMilestoneRow
	if err := json.Unmarshal(raw, &nodes); err != nil {
		return nil, fmt.Errorf("notification milestones: %w", err)
	}
	milestones := make([]ports.NotificationMilestoneNode, 0, len(nodes))
	for _, node := range nodes {
		milestones = append(milestones, ports.NotificationMilestoneNode{Milestone: node.Milestone, RecordedAt: node.RecordedAt.UTC()})
	}
	return milestones, nil
}

func manualNotificationNoteOf(raw []byte) (*ports.ManualNotificationNote, error) {
	if len(raw) == 0 {
		return nil, nil
	}
	var manual struct {
		NotifiedBy string    `json:"notifiedBy"`
		Method     string    `json:"method"`
		Original   string    `json:"original"`
		RecordedAt time.Time `json:"recordedAt"`
	}
	if err := json.Unmarshal(raw, &manual); err != nil {
		return nil, fmt.Errorf("manual notification record: %w", err)
	}
	return &ports.ManualNotificationNote{
		NotifiedBy: manual.NotifiedBy, Method: manual.Method, Original: manual.Original, RecordedAt: manual.RecordedAt.UTC(),
	}, nil
}

func utcOrNil(at *time.Time) *time.Time {
	if at == nil {
		return nil
	}
	utc := at.UTC()
	return &utc
}

func customerNotificationPosition(row ports.CustomerNotificationCatalogueRow, _ string) cataloguepage.Position {
	return cataloguepage.Position{Value: cataloguepage.FormatInstant(row.DecidedAt), Identity: []string{row.NotificationID}}
}

// claimStageExpression 是 domain.ClaimItem.Stage 在库里的同一组判据，列表拿它筛、分面与上列。补充期限过没过看库里此刻的时间：过了
// 期限的要我方去办，没过的是在等客户，两种混在一格里，该办的就沉在等的底下。要的材料都有没撤销的收讫了，就回到待核资格。
const claimStageExpression = `(CASE
	WHEN i.withdrawn THEN 'WITHDRAWN'
	WHEN i.conclusion IN ('FULLY_ESTABLISHED', 'PARTIALLY_ESTABLISHED') AND NOT EXISTS (
		SELECT 1
		  FROM visibility_exception.claim_compensation_standing AS compensation
		 WHERE compensation.tenant_id = i.tenant_id
		   AND compensation.batch_ref = i.batch_ref
		   AND compensation.item_id = i.item_id
		   AND compensation.conclusion_version = i.conclusion_version) THEN 'AWAITING_COMPENSATION'
	WHEN i.conclusion IN ('NOT_ESTABLISHED', 'UNDETERMINABLE') AND EXISTS (
		SELECT 1
		  FROM visibility_exception.claim_compensation_standing AS compensation
		 WHERE compensation.tenant_id = i.tenant_id
		   AND compensation.batch_ref = i.batch_ref
		   AND compensation.item_id = i.item_id
		   AND compensation.total_minor > 0
		   AND compensation.conclusion_version <> i.conclusion_version) THEN 'AWAITING_COMPENSATION'
	WHEN i.conclusion IS NOT NULL THEN 'CONCLUDED'
	WHEN i.screen = 'INELIGIBLE' THEN 'INELIGIBLE'
	WHEN i.screen = 'ELIGIBLE' THEN 'AWAITING_CONCLUSION'
	WHEN i.screen = 'AWAITING_SUPPLEMENT' AND NOT EXISTS (
		SELECT 1
		  FROM unnest(string_to_array(i.missing_materials_ref, '` + domain.MissingMaterialsSeparator + `')) AS wanted(material_ref)
		 WHERE NOT EXISTS (
			SELECT 1
			  FROM visibility_exception.claim_material_receipt AS receipt
			 WHERE receipt.tenant_id = i.tenant_id
			   AND receipt.claim_batch_ref = i.batch_ref
			   AND receipt.claim_item_id = i.item_id
			   AND receipt.material_ref = wanted.material_ref
			   AND NOT EXISTS (
				SELECT 1
				  FROM visibility_exception.claim_material_receipt_revocation AS revocation
				 WHERE revocation.tenant_id = receipt.tenant_id
				   AND revocation.claim_batch_ref = receipt.claim_batch_ref
				   AND revocation.claim_item_id = receipt.claim_item_id
				   AND revocation.material_ref = receipt.material_ref
				   AND revocation.received_at = receipt.received_at))) THEN 'AWAITING_SCREEN'
	WHEN i.screen = 'AWAITING_SUPPLEMENT' AND i.supplement_deadline > now() THEN 'AWAITING_SUPPLEMENT'
	WHEN i.screen = 'AWAITING_SUPPLEMENT' THEN 'SUPPLEMENT_OVERDUE'
	ELSE 'AWAITING_SCREEN' END)`

// claimItemPages 把 ports.ClaimItemPages 落到列上。screen 与 conclusion 落在索赔项行自己的两判列上，尚未判的项该列为空、不落在
// 任何一个词上；q 的单据号列可空，没有号的项不命中它。
var claimItemPages = ports.ClaimItemPages.MustBind(cataloguepage.Columns{
	Sorts:    map[string]string{"submittedAt": "i.submitted_at"},
	Identity: []string{"i.batch_ref", "i.item_id"},
	Filters: map[string]string{
		"stage": claimStageExpression, "screen": "i.screen", "conclusion": "i.conclusion",
		"parcel": "i.target_ref", "customer": "i.customer_ref", "kind": "i.kind_ref",
	},
	Keyword:   []string{"i.batch_ref", "i.item_id", "i.document_number", "i.customer_ref", "i.target_ref", "i.kind_ref"},
	KeywordOr: "parcel",
})

// ListClaimItems 上列客户索赔项册，按查询的筛选、q 与排序取游标之后的一页；缺省是新近提交在前，同刻按（批次，项）倒序。
// 补充期限版本数按期限历史子表计——获批延期形成新版本原期限保留（0013），列面只计数不展开。
func (review *CaseReview) ListClaimItems(
	ctx context.Context,
	tenant domain.TenantID, customers customerscope.Visibility,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.ClaimItemCatalogueRow], error) {
	page, err := readVisiblePage(ctx, review.db, claimItemPages, query, tenant, "i.tenant_id = $1", customers,
		customerscope.Account("i.customer_ref"), limit,
		pageSources{
			count: "visibility_exception.claim_item i",
			page: `visibility_exception.claim_item i
				LEFT JOIN (
					SELECT tenant_id, batch_ref, item_id, COUNT(*)::bigint AS versions
					  FROM visibility_exception.claim_supplement_deadline
					 GROUP BY tenant_id, batch_ref, item_id
				) d
				  ON d.tenant_id = i.tenant_id
				 AND d.batch_ref = i.batch_ref
				 AND d.item_id = i.item_id
				LEFT JOIN visibility_exception.claim_compensation_standing paid
				  ON paid.tenant_id = i.tenant_id
				 AND paid.batch_ref = i.batch_ref
				 AND paid.item_id = i.item_id`,
			selection: `i.batch_ref, i.item_id,
				COALESCE(i.document_number, ''), COALESCE(i.document_number_absence, ''),
				i.customer_ref,
				COALESCE(i.applicant_ref, ''), i.contract_ref,
				i.target_ref, i.kind_ref, i.submitted_at, i.revision,
				COALESCE(i.screen, ''), COALESCE(i.screen_basis, ''),
				COALESCE(i.missing_materials_ref, ''),
				COALESCE(i.supplement_scope_ref, ''),
				COALESCE(i.supplement_notice_ref, ''),
				i.supplement_deadline,
				COALESCE(d.versions, 0),
				COALESCE(i.conclusion, ''), i.concluded_at, i.review_by,
				COALESCE(i.prior_conclusion, ''),
				i.withdrawn, i.withdrawn_at, ` + claimStageExpression + `,
				COALESCE(i.conclusion_version, 0),
				COALESCE(paid.currency, ''), COALESCE(paid.total_minor, 0)`,
		},
		scanClaimItem, claimItemPosition)
	if err != nil {
		return cataloguepage.Result[ports.ClaimItemCatalogueRow]{}, fmt.Errorf("list claim items: %w", err)
	}
	return page, nil
}

func scanClaimItem(rows pgx.Rows) (ports.ClaimItemCatalogueRow, error) {
	var (
		row                           ports.ClaimItemCatalogueRow
		number, documentNumberAbsence string
		supplementDeadline            *time.Time
		concludedAt                   *time.Time
		reviewBy                      *time.Time
		withdrawnAt                   *time.Time
	)
	if err := rows.Scan(
		&row.Batch, &row.ItemID, &number, &documentNumberAbsence,
		&row.Customer, &row.Applicant, &row.Contract,
		&row.Target, &row.Kind, &row.SubmittedAt, &row.Revision,
		&row.Screen, &row.ScreenBasis,
		&row.MissingMaterials, &row.SupplementScope, &row.SupplementNotice,
		&supplementDeadline,
		&row.DeadlineVersions,
		&row.Conclusion, &concludedAt, &reviewBy,
		&row.PriorConclusion,
		&row.Withdrawn, &withdrawnAt, &row.Stage,
		&row.ConclusionVersion,
		&row.CompensationCurrency, &row.CompensationMinor,
	); err != nil {
		return ports.ClaimItemCatalogueRow{}, err
	}
	var err error
	if row.DocumentNumber, row.DocumentNumberAbsence, err = documentNumberColumns(number, documentNumberAbsence); err != nil {
		return ports.ClaimItemCatalogueRow{}, fmt.Errorf("%s/%s: %w", row.Batch, row.ItemID, err)
	}
	if supplementDeadline != nil {
		utc := supplementDeadline.UTC()
		row.SupplementDeadline = &utc
	}
	if concludedAt != nil {
		utc := concludedAt.UTC()
		row.ConcludedAt = &utc
	}
	if reviewBy != nil {
		utc := reviewBy.UTC()
		row.ReviewBy = &utc
	}
	if withdrawnAt != nil {
		utc := withdrawnAt.UTC()
		row.WithdrawnAt = &utc
	}
	row.SubmittedAt = row.SubmittedAt.UTC()
	return row, nil
}

func claimItemPosition(row ports.ClaimItemCatalogueRow, _ string) cataloguepage.Position {
	return cataloguepage.Position{
		Value:    cataloguepage.FormatInstant(row.SubmittedAt),
		Identity: []string{row.Batch, row.ItemID},
	}
}

// withoutDeadline 是没有期限的追偿在 dueAt 这一维上取的值：游标的位置不能是空，取一个比任何期限都晚的时刻，它们就都排在最后。
var withoutDeadline = time.Date(9999, 12, 31, 0, 0, 0, 0, time.UTC)

// recoveryMatterPages 把 ports.RecoveryMatterPages 落到列上；q 里的案件与索赔单据号取自左联进来的两行，没有号时不命中。
var recoveryMatterPages = ports.RecoveryMatterPages.MustBind(cataloguepage.Columns{
	Sorts: map[string]string{
		"openedAt": "m.opened_at", "stageSince": "m.stage_since",
		"dueAt": "COALESCE(m.next_deadline_at, '" + cataloguepage.FormatInstant(withoutDeadline) + "'::timestamptz)",
	},
	Identity:  []string{"m.matter_id"},
	Filters:   map[string]string{"stage": "m.stage", "parcel": "m.parcel_ref", "counterparty": "m.counterparty_ref", "kind": "m.claim_kind_ref"},
	Keyword:   []string{"m.matter_id", "m.parcel_ref", "m.counterparty_ref", "c.document_number", "i.document_number"},
	KeywordOr: "parcel",
})

// ListRecoveryMatters 上列追偿事项册，按查询的筛选、q 与排序取游标之后的一页；缺省是新近立项在前，同刻按事项标识倒序。
func (review *CaseReview) ListRecoveryMatters(
	ctx context.Context,
	tenant domain.TenantID, customers customerscope.Visibility,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.RecoveryMatterCatalogueRow], error) {
	const matters = `visibility_exception.recovery_matter m
		LEFT JOIN visibility_exception.exception_case c
		  ON c.tenant_id = m.tenant_id
		 AND c.case_id = m.case_id
		LEFT JOIN visibility_exception.claim_item i
		  ON i.tenant_id = m.tenant_id
		 AND i.batch_ref = m.claim_batch_ref
		 AND i.item_id = m.claim_item_id`
	page, err := readVisiblePage(ctx, review.db, recoveryMatterPages, query, tenant, "m.tenant_id = $1", customers,
		customerscope.Parcel("m.parcel_ref"), limit,
		pageSources{
			count: matters,
			page:  matters,
			selection: `m.matter_id, m.parcel_ref, m.claim_kind_ref, m.counterparty_ref,
				COALESCE(m.agreement_ref, ''), COALESCE(m.grounds, ''), m.legal_entity_ref,
				COALESCE(m.case_id, ''), COALESCE(c.document_number, ''),
				COALESCE(m.claim_batch_ref, ''), COALESCE(m.claim_item_id, ''), COALESCE(i.document_number, ''),
				m.opened_by, m.opened_at, m.stage, m.stage_since,
				COALESCE(m.next_deadline_kind, ''), m.next_deadline_at,
				COALESCE(m.amount_currency, ''), COALESCE(m.amount_minor, 0), m.accepted_minor, m.collected_minor`,
		},
		scanRecoveryMatter, recoveryMatterPosition)
	if err != nil {
		return cataloguepage.Result[ports.RecoveryMatterCatalogueRow]{}, fmt.Errorf("list recovery matters: %w", err)
	}
	return page, nil
}

func scanRecoveryMatter(rows pgx.Rows) (ports.RecoveryMatterCatalogueRow, error) {
	var row ports.RecoveryMatterCatalogueRow
	if err := rows.Scan(
		&row.MatterID, &row.Parcel, &row.Kind, &row.Counterparty,
		&row.Agreement, &row.Grounds, &row.LegalEntity,
		&row.CaseID, &row.CaseDocumentNumber,
		&row.ClaimBatch, &row.ClaimItem, &row.ClaimDocumentNumber,
		&row.OpenedBy, &row.OpenedAt, &row.Stage, &row.StageSince,
		&row.NextDeadlineKind, &row.NextDeadline,
		&row.AmountCurrency, &row.AmountMinor, &row.AcceptedMinor, &row.CollectedMinor,
	); err != nil {
		return ports.RecoveryMatterCatalogueRow{}, err
	}
	row.OpenedAt, row.StageSince = row.OpenedAt.UTC(), row.StageSince.UTC()
	if row.NextDeadline != nil {
		utc := row.NextDeadline.UTC()
		row.NextDeadline = &utc
	}
	return row, nil
}

func recoveryMatterPosition(row ports.RecoveryMatterCatalogueRow, field string) cataloguepage.Position {
	at := row.OpenedAt
	switch field {
	case "stageSince":
		at = row.StageSince
	case "dueAt":
		if at = withoutDeadline; row.NextDeadline != nil {
			at = *row.NextDeadline
		}
	}
	return cataloguepage.Position{Value: cataloguepage.FormatInstant(at), Identity: []string{row.MatterID}}
}

// documentNumberColumns 把库里单据号两格转写成读行的两格：有号交号；没号交无号原因——两格都空的旧行说成「上线前开立」，
// 这一层约定只在领域的 RehydrateDocumentNumber 一处，读面经它转写，不另写一份。
func documentNumberColumns(number, documentNumberAbsence string) (string, string, error) {
	documentNumber, err := domain.RehydrateDocumentNumber(number, documentNumberAbsence)
	if err != nil {
		return "", "", err
	}
	assigned, _ := documentNumber.Number()
	return assigned, string(documentNumber.Absence()), nil
}
