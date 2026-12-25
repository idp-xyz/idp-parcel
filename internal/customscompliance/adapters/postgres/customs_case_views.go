package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/customscompliance/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
)

type caseUnitDocument struct {
	Unit      string    `json:"unit"`
	Procedure string    `json:"procedure"`
	Members   []string  `json:"members"`
	FormedAt  time.Time `json:"formedAt"`
	Replaces  *string   `json:"replaces"`
	Handling  *struct {
		Kind      string    `json:"kind"`
		Agreement string    `json:"agreement"`
		Reason    string    `json:"reason"`
		StatedBy  string    `json:"statedBy"`
		StatedAt  time.Time `json:"statedAt"`
	} `json:"handling"`
	Charge *struct {
		Standing  string    `json:"standing"`
		Agreement string    `json:"agreement"`
		Released  bool      `json:"released"`
		JudgedAt  time.Time `json:"judgedAt"`
	} `json:"charge"`
	Readiness  *unitStatementDocument  `json:"readiness"`
	Authority  *unitStatementDocument  `json:"authority"`
	Versions   int                     `json:"versions"`
	Submission *caseSubmissionDocument `json:"submission"`
	Results    []caseResultDocument    `json:"results"`
}

type unitStatementDocument struct {
	Reference string     `json:"reference"`
	StatedAt  time.Time  `json:"statedAt"`
	RevokedBy *string    `json:"revokedBy"`
	RevokedAt *time.Time `json:"revokedAt"`
}

func (document *unitStatementDocument) record() *ports.UnitStatementRecord {
	if document == nil {
		return nil
	}
	return &ports.UnitStatementRecord{
		Reference: document.Reference, StatedAt: document.StatedAt.UTC(),
		RevokedBy: orEmpty(document.RevokedBy), RevokedAt: orZero(document.RevokedAt),
	}
}

type caseSubmissionDocument struct {
	Version        string          `json:"version"`
	Procedure      string          `json:"procedure"`
	ContentDigest  string          `json:"contentDigest"`
	Members        []string        `json:"members"`
	MemberWeights  json.RawMessage `json:"memberWeights"`
	Dossier        string          `json:"dossier"`
	Roles          string          `json:"roles"`
	ReadinessBasis string          `json:"readinessBasis"`
	Authority      string          `json:"authority"`
	FixedAt        time.Time       `json:"fixedAt"`
	CorrectedFrom  *string         `json:"correctedFrom"`
	Attempts       json.RawMessage `json:"attempts"`
}

func (document *caseSubmissionDocument) record(unit string) (*ports.SubmissionVersionRecord, error) {
	if document == nil {
		return nil, nil
	}
	weights, err := memberWeightRecords(document.MemberWeights)
	if err != nil {
		return nil, err
	}
	attempts, err := attemptRecords(document.Attempts)
	if err != nil {
		return nil, err
	}
	return &ports.SubmissionVersionRecord{
		Version: document.Version, Unit: unit, Procedure: document.Procedure, ContentDigest: document.ContentDigest,
		Members: document.Members, Dossier: document.Dossier, Roles: document.Roles, ReadinessBasis: document.ReadinessBasis,
		Authority: document.Authority, FixedAt: document.FixedAt.UTC(), IsCurrent: true,
		CorrectedFrom: orEmpty(document.CorrectedFrom), Attempts: attempts, MemberWeights: weights,
	}, nil
}

type caseResultDocument struct {
	Source            string               `json:"source"`
	Standing          ports.ResultStanding `json:"standing"`
	Layer             string               `json:"layer"`
	Role              string               `json:"role"`
	RawSemantics      string               `json:"rawSemantics"`
	Rule              string               `json:"rule"`
	SubmissionVersion string               `json:"submissionVersion"`
	ClaimedVersion    string               `json:"claimedVersion"`
	Scope             string               `json:"scope"`
	LayerConflict     bool                 `json:"layerConflict"`
	CorrectsSource    *string              `json:"correctsSource"`
	CorrectionInForce bool                 `json:"correctionInForce"`
	OccurredAt        *time.Time           `json:"occurredAt"`
	ReceivedAt        *time.Time           `json:"receivedAt"`
	RecordedAt        time.Time            `json:"recordedAt"`
	Release           *struct {
		Kind      string  `json:"kind"`
		Authority string  `json:"authority"`
		Scope     string  `json:"scope"`
		Condition *string `json:"condition"`
	} `json:"release"`
	EnteredBy *string `json:"enteredBy"`
	Original  *string `json:"original"`
}

func (document caseResultDocument) record() ports.ExternalResultViewRecord {
	record := ports.ExternalResultViewRecord{
		Source: document.Source, Standing: document.Standing, Layer: document.Layer, Role: document.Role,
		RawSemantics: document.RawSemantics, Rule: document.Rule, SubmissionVersion: document.SubmissionVersion,
		ClaimedVersion: document.ClaimedVersion, Scope: document.Scope, LayerConflict: document.LayerConflict,
		CorrectsSource: orEmpty(document.CorrectsSource), CorrectionInForce: document.CorrectionInForce,
		OccurredAt: orZero(document.OccurredAt), ReceivedAt: orZero(document.ReceivedAt), RecordedAt: document.RecordedAt.UTC(),
		EnteredBy: orEmpty(document.EnteredBy), Original: orEmpty(document.Original),
	}
	if release := document.Release; release != nil {
		record.Release = &ports.ExternalResultReleaseRecord{
			Kind: release.Kind, Authority: release.Authority, Scope: release.Scope, Condition: orEmpty(release.Condition),
		}
	}
	return record
}

type caseChecklistDocument struct {
	RegisteredAt time.Time                       `json:"registeredAt"`
	Items        []closureObligationItemDocument `json:"items"`
}

type caseClosureDocument struct {
	DecidedBy   string    `json:"decidedBy"`
	CutoffAt    time.Time `json:"cutoffAt"`
	VerifiedAt  time.Time `json:"verifiedAt"`
	ClosedAt    time.Time `json:"closedAt"`
	ItemCount   int       `json:"itemCount"`
	ReopenCount int       `json:"reopenCount"`
}

// contestedResults 先认出两种不能拿来当依据的海关结果，两份都很小：superseded 是被来源更正取代的；conflicting 是同一版、同一层、
// 同一范围上说得不一样的双方，成对判，口径同 domain.CheckLayerConsistency：放行看种类与先后，部分之后到全部是往前走，不是对不上；
// 过程决定只有同一时刻说两样才算；其余各层换一种说法就算；两份都声称更正同一条的也算。已被更正掉的一方不参与。真有矛盾的一对里至少
// 有一份带冲突标记，从带标记的那份找起。
const contestedResults = `superseded AS (
	SELECT e.corrects_source_id AS source_id
	  FROM customs_compliance.external_result AS e
	 WHERE e.tenant_id = $1 AND e.correction_in_force
), conflicting AS (
	SELECT DISTINCT side.source_id
	  FROM customs_compliance.external_result AS marked
	  JOIN customs_compliance.external_result AS other
	    ON other.tenant_id = marked.tenant_id AND other.submission_version = marked.submission_version AND other.source_id <> marked.source_id
	   AND other.result ->> 'layer' = marked.result ->> 'layer' AND other.result ->> 'scope' = marked.result ->> 'scope'
	  LEFT JOIN customs_compliance.release_outcome AS released
	    ON released.tenant_id = marked.tenant_id AND released.source_id = marked.source_id
	  LEFT JOIN customs_compliance.release_outcome AS released_other
	    ON released_other.tenant_id = other.tenant_id AND released_other.source_id = other.source_id
	 CROSS JOIN LATERAL (SELECT (marked.result ->> 'occurredAt')::timestamptz AS one, (other.result ->> 'occurredAt')::timestamptz AS two) AS at
	 CROSS JOIN LATERAL (VALUES (marked.source_id), (other.source_id)) AS side (source_id)
	 WHERE marked.tenant_id = $1 AND marked.layer_conflict
	   AND marked.source_id NOT IN (SELECT source_id FROM superseded)
	   AND other.source_id NOT IN (SELECT source_id FROM superseded)
	   AND (CASE WHEN released.kind IS NOT NULL AND released_other.kind IS NOT NULL
	                  THEN released.kind <> released_other.kind
	                       AND NOT (at.one > at.two AND released.kind = 'FULL')
	                       AND NOT (at.two > at.one AND released_other.kind = 'FULL')
	             WHEN marked.result ->> 'layer' = 'PROCESS_DECISION'
	                  THEN at.one = at.two AND marked.result ->> 'rawSemantics' <> other.result ->> 'rawSemantics'
	             ELSE marked.result ->> 'rawSemantics' <> other.result ->> 'rawSemantics' END
	        OR (marked.corrects_source_id = other.corrects_source_id AND marked.result ->> 'rawSemantics' <> other.result ->> 'rawSemantics'))
)`

// resultStanding 是一份海关结果（别名 e）此刻的站位，要与 contestedResults 一起用。
var resultStanding = fmt.Sprintf(`CASE WHEN e.unattributable THEN '%s'
	            WHEN e.source_id IN (SELECT source_id FROM superseded) THEN '%s'
	            WHEN e.source_id IN (SELECT source_id FROM conflicting) THEN '%s'
	            ELSE '%s' END`,
	ports.ResultUnattributable, ports.ResultSuperseded, ports.ResultConflicting, ports.ResultInForce)

// 算下一步要逐张翻它的批次、版本与海关结果，所以只替用得上的那些单算：openCases 是还没关的，按步筛、按最近动静排与数各步件数时用；
// namedCases 是点了名的（$2 是清关单标识的数组），其余时候先取出这一页再算这几张。关掉的不用算：步就是已关闭，最近动静取关闭那一刻。
const (
	openCases = `NOT EXISTS (SELECT 1 FROM customs_compliance.case_closure AS closed
	                    WHERE closed.tenant_id = c.tenant_id AND closed.case_ref = c.case_id)`
	namedCases = `c.case_id = ANY($2::text[])`
)

// customsCasesListed 算出每张清关单轮到哪一步、最近什么时候动过，交出 listed；asked 说替哪些单算。
//
// 先按申报单元判，被别的单元替代了的不算；全部放行认范围就是这个单元的那一条（ADR-0226：范围只到单元），看哪一版上的都算，其余只看
// 当前那一版上说的是它的。海关的话取发生在最后的那一句：查验之后又受理了，就不再要人看。提交了没递出去就撤销了就绪或授权的，这个批次再也递不
// 出去，要换一个批次重报。单上还有包裹不在任何单元里的，也轮到申报。一张单取它各处里排在最前面的那一步。
func customsCasesListed(asked string) string {
	return fmt.Sprintf(`WITH `+contestedResults+`, asked AS (
	SELECT c.case_id, c.parcels FROM customs_compliance.customs_case AS c WHERE c.tenant_id = $1 AND `+asked+`
), unit_step AS (
	SELECT u.case_id,
	       CASE WHEN EXISTS (SELECT 1
	                           FROM customs_compliance.release_outcome AS released
	                           JOIN customs_compliance.external_result AS e ON e.tenant_id = released.tenant_id AND e.source_id = released.source_id
	                          WHERE released.tenant_id = $1 AND released.scope_ref = u.unit_id AND released.kind = 'FULL'
	                            AND `+resultStanding+` = '%[1]s') THEN '%[3]s'
	            WHEN s.version_id IS NULL THEN '%[4]s'
	            WHEN answer.conflicting OR answer.partly OR answer.last_layer IN ('PROCESS_DECISION', 'DISPOSITION_DECISION') THEN '%[5]s'
	            WHEN answer.last_layer IS NOT NULL THEN '%[6]s'
	            WHEN attempt.outcome = 'FAILED' THEN '%[5]s'
	            WHEN attempt.outcome IN ('ACKNOWLEDGED', 'PENDING_CONFIRMATION') THEN '%[6]s'
	            WHEN ready.revoked_at IS NOT NULL OR authority.revoked_at IS NOT NULL THEN '%[4]s'
	            ELSE '%[7]s' END AS step,
	       GREATEST(u.formed_at, ready.judged_at, ready.revoked_at, authority.granted_at, authority.revoked_at, s.fixed_at,
	                attempt.moved_at, answer.recorded_at,
	                (SELECT max(h.stated_at) FROM customs_compliance.declaration_handling AS h
	                  WHERE h.tenant_id = $1 AND h.unit_id = u.unit_id)) AS moved_at
	  FROM asked
	  JOIN customs_compliance.declaration_unit AS u ON u.tenant_id = $1 AND u.case_id = asked.case_id
	  LEFT JOIN customs_compliance.readiness_judgment AS ready ON ready.tenant_id = $1 AND ready.unit_id = u.unit_id
	  LEFT JOIN customs_compliance.submission_authority AS authority ON authority.tenant_id = $1 AND authority.unit_id = u.unit_id
	  LEFT JOIN customs_compliance.declaration_submission AS s
	    ON s.tenant_id = $1 AND s.unit_id = u.unit_id AND s.procedure_ref = u.procedure_ref AND s.is_current
	  LEFT JOIN LATERAL (
	       SELECT COALESCE(receipt.outcome, f.outcome, a.result) AS outcome, GREATEST(f.recorded_at, receipt.received_at) AS moved_at
	         FROM customs_compliance.submission_attempt AS a
	         LEFT JOIN customs_compliance.submission_send_fact AS f
	           ON f.tenant_id = a.tenant_id AND f.version_id = a.version_id AND f.sequence = a.sequence
	         LEFT JOIN LATERAL (
	              SELECT r.outcome, r.received_at
	                FROM customs_compliance.technical_receipt AS r
	               WHERE r.tenant_id = a.tenant_id AND r.version_id = a.version_id AND r.sequence = a.sequence
	               ORDER BY r.received_at DESC, r.source_id DESC LIMIT 1) AS receipt ON TRUE
	        WHERE a.tenant_id = $1 AND a.version_id = s.version_id
	        ORDER BY a.sequence DESC LIMIT 1) AS attempt ON TRUE
	  LEFT JOIN LATERAL (
	       SELECT bool_or(said.current AND said.standing = '%[2]s') AS conflicting,
	              bool_or(said.current AND said.standing = '%[1]s' AND said.released) AS partly,
	              (array_agg(said.layer ORDER BY said.occurred_at DESC, said.recorded_at DESC, said.source_id DESC)
	                  FILTER (WHERE said.current AND said.standing = '%[1]s'))[1] AS last_layer,
	              max(said.recorded_at) AS recorded_at
	         FROM (SELECT e.source_id, e.recorded_at, e.result ->> 'layer' AS layer, (e.result ->> 'occurredAt')::timestamptz AS occurred_at,
	                      reported.is_current AND e.result ->> 'scope' = u.unit_id AS current, `+resultStanding+` AS standing,
	                      e.result ->> 'layer' = 'RELEASE_RESULT' AS released
	                 FROM customs_compliance.declaration_submission AS reported
	                 JOIN customs_compliance.external_result AS e
	                   ON e.tenant_id = reported.tenant_id AND e.submission_version = reported.version_id
	                WHERE reported.tenant_id = $1 AND reported.unit_id = u.unit_id) AS said) AS answer ON TRUE
	 WHERE NOT EXISTS (SELECT 1 FROM customs_compliance.declaration_unit AS newer
	                    WHERE newer.tenant_id = $1 AND newer.replaces_unit_id = u.unit_id)
), course AS (
	SELECT asked.case_id, max(unit_step.moved_at) AS moved_at,
	       min(CASE WHEN EXISTS (SELECT 1 FROM jsonb_array_elements(asked.parcels) AS parcel
	                              WHERE NOT EXISTS (SELECT 1 FROM customs_compliance.declaration_unit AS u
	                                                 WHERE u.tenant_id = $1 AND u.case_id = asked.case_id AND u.members ? (parcel ->> 'parcel')
	                                                   AND NOT EXISTS (SELECT 1 FROM customs_compliance.declaration_unit AS newer
	                                                                    WHERE newer.tenant_id = $1 AND newer.replaces_unit_id = u.unit_id)))
	                THEN LEAST(array_position('{%[8]s}'::text[], unit_step.step), array_position('{%[8]s}'::text[], '%[4]s'))
	                ELSE array_position('{%[8]s}'::text[], unit_step.step) END) AS step
	  FROM asked
	  LEFT JOIN unit_step ON unit_step.case_id = asked.case_id
	 GROUP BY asked.case_id
), listed AS (
	SELECT c.*,
	       CASE WHEN closed.case_ref IS NOT NULL THEN '%[9]s'
	            ELSE COALESCE(('{%[8]s}'::text[])[course.step], '%[4]s') END AS next_step,
	       CASE WHEN closed.case_ref IS NOT NULL THEN GREATEST(c.established_at, closed.closed_at)
	            ELSE GREATEST(c.established_at, course.moved_at,
	                          (SELECT catalog.registered_at FROM customs_compliance.closure_obligation_catalog AS catalog
	                            WHERE catalog.tenant_id = $1 AND catalog.case_ref = c.case_id)) END AS last_moved_at
	  FROM customs_compliance.customs_case AS c
	  LEFT JOIN customs_compliance.case_closure AS closed ON closed.tenant_id = c.tenant_id AND closed.case_ref = c.case_id
	  LEFT JOIN course ON course.case_id = c.case_id
	 WHERE c.tenant_id = $1
)`, ports.ResultInForce, ports.ResultConflicting, ports.CaseClose, ports.CaseDeclare, ports.CaseReview, ports.CaseAwaitReceipt,
		ports.CaseLodge, strings.Join(ports.CaseSteps(), ","), ports.CaseClosed)
}

var (
	openCasesListed  = customsCasesListed(openCases)
	namedCasesListed = customsCasesListed(namedCases)
)

// customsCasePages 把 ports.CustomsCasePages 落到列上。q 在案件标识、单据号、监管范围与义务、申报单元、关联包裹的包裹号上做字面
// 包含；包裹号只取 parcels 数组里 parcel 那一格，键名、客户与来源引用不进检索。各包裹号以单元分隔符拼起来再比：数组的
// JSON 文本里有引号、逗号与括号，q 会命中它们或跨两个包裹号命中，那不是字面包含。
var customsCasePages = ports.CustomsCasePages.MustBind(cataloguepage.Columns{
	Sorts:    map[string]string{"case": "c.case_id", "establishedAt": "c.established_at", "lastMovedAt": "c.last_moved_at"},
	Identity: []string{"c.case_id"},
	Filters: map[string]string{
		"case": "c.case_id", "direction": "c.direction", "jurisdiction": "c.jurisdiction_ref", "procedure": "c.procedure_ref",
		"parcel": "ARRAY(SELECT p ->> 'parcel' FROM jsonb_array_elements(c.parcels) AS p)", "nextStep": "c.next_step",
	},
	MultiValued: []string{"parcel"},
	Keyword: []string{
		"c.case_id", "c.document_number", "c.jurisdiction_ref", "c.procedure_ref", "c.obligation_ref",
		"(SELECT string_agg(p ->> 'parcel', chr(31)) FROM jsonb_array_elements(c.parcels) AS p)",
		"(SELECT string_agg(u.unit_id, chr(31)) FROM customs_compliance.declaration_unit AS u WHERE u.tenant_id = c.tenant_id AND u.case_id = c.case_id)",
	},
	KeywordOr: "parcel",
})

// customsCaseUnits 是一张清关单（别名 c）的各申报单元，连同两道陈述、当前那一版提交与海关结果：挂在它任何一版上的，和放行范围就是它的。
var customsCaseUnits = `(SELECT COALESCE(json_agg(json_build_object(
	                    'unit', u.unit_id, 'procedure', u.procedure_ref, 'members', u.members,
	                    'formedAt', u.formed_at, 'replaces', u.replaces_unit_id,
	                    'handling', (SELECT json_build_object(
	                                     'kind', h.kind, 'agreement', COALESCE(h.agreement_ref, ''), 'reason', h.reason,
	                                     'statedBy', h.stated_by, 'statedAt', h.stated_at)
	                                   FROM customs_compliance.declaration_handling AS h
	                                  WHERE h.tenant_id = u.tenant_id AND h.unit_id = u.unit_id
	                                  ORDER BY h.sequence DESC LIMIT 1),
	                    'charge', (SELECT json_build_object(
	                                   'standing', j.standing, 'agreement', COALESCE(j.agreement_ref, ''),
	                                   'released', j.release_ref IS NOT NULL, 'judgedAt', j.judged_at)
	                                 FROM customs_compliance.customs_charge_judgement AS j
	                                WHERE j.tenant_id = u.tenant_id AND j.unit_id = u.unit_id),
	                    'readiness', (SELECT json_build_object(
	                                      'reference', ready.basis_ref, 'statedAt', ready.judged_at,
	                                      'revokedBy', ready.revoked_by, 'revokedAt', ready.revoked_at)
	                                    FROM customs_compliance.readiness_judgment AS ready
	                                   WHERE ready.tenant_id = u.tenant_id AND ready.unit_id = u.unit_id),
	                    'authority', (SELECT json_build_object(
	                                      'reference', authority.authority_ref, 'statedAt', authority.granted_at,
	                                      'revokedBy', authority.revoked_by, 'revokedAt', authority.revoked_at)
	                                    FROM customs_compliance.submission_authority AS authority
	                                   WHERE authority.tenant_id = u.tenant_id AND authority.unit_id = u.unit_id),
	                    'versions', (SELECT count(*) FROM customs_compliance.declaration_submission AS s
	                                  WHERE s.tenant_id = u.tenant_id AND s.unit_id = u.unit_id),
	                    'submission', (SELECT json_build_object(
	                                       'version', s.version_id, 'procedure', s.procedure_ref, 'contentDigest', s.content_digest,
	                                       'members', s.members, 'memberWeights', s.member_weights, 'dossier', s.dossier_ref,
	                                       'roles', s.roles_ref, 'readinessBasis', s.readiness_basis, 'authority', s.authority_ref,
	                                       'fixedAt', s.fixed_at, 'correctedFrom', s.corrected_from,
	                                       'attempts', ` + submissionAttempts + `)
	                                     FROM customs_compliance.declaration_submission AS s
	                                    WHERE s.tenant_id = u.tenant_id AND s.unit_id = u.unit_id AND s.is_current
	                                    ORDER BY s.fixed_at DESC, s.version_id DESC LIMIT 1),
	                    'results', (SELECT COALESCE(json_agg(json_build_object(
	                                        'source', e.source_id, 'standing', ` + resultStanding + `,
	                                        'layer', e.result ->> 'layer', 'role', COALESCE(e.result ->> 'role', ''),
	                                        'rawSemantics', COALESCE(NULLIF(e.raw_semantics, ''), e.result ->> 'rawSemantics', ''),
	                                        'rule', COALESCE(e.result ->> 'rule', ''), 'submissionVersion', e.submission_version,
	                                        'claimedVersion', e.claimed_version, 'scope', COALESCE(e.result ->> 'scope', ''),
	                                        'layerConflict', e.layer_conflict, 'correctsSource', e.corrects_source_id,
	                                        'correctionInForce', e.correction_in_force,
	                                        'occurredAt', e.result ->> 'occurredAt', 'receivedAt', e.result ->> 'receivedAt',
	                                        'recordedAt', e.recorded_at,
	                                        'release', (SELECT json_build_object(
	                                                           'kind', r.kind, 'authority', r.authority_ref,
	                                                           'scope', r.scope_ref, 'condition', r.condition)
	                                                      FROM customs_compliance.release_outcome AS r
	                                                     WHERE r.tenant_id = e.tenant_id AND r.source_id = e.source_id),
	                                        'enteredBy', e.entered_by, 'original', e.original_ref)
	                                        ORDER BY e.recorded_at, e.source_id), '[]'::json)
	                                  FROM customs_compliance.external_result AS e
	                                 WHERE e.tenant_id = u.tenant_id AND e.source_id IN (
	                                       SELECT own.source_id
	                                         FROM customs_compliance.declaration_submission AS s
	                                         JOIN customs_compliance.external_result AS own
	                                           ON own.tenant_id = s.tenant_id AND own.submission_version = s.version_id
	                                        WHERE s.tenant_id = u.tenant_id AND s.unit_id = u.unit_id
	                                       UNION
	                                       SELECT released.source_id
	                                         FROM customs_compliance.release_outcome AS released
	                                        WHERE released.tenant_id = u.tenant_id AND released.scope_ref = u.unit_id)))
	                    ORDER BY u.unit_id), '[]'::json)
	           FROM customs_compliance.declaration_unit AS u
	          WHERE u.tenant_id = c.tenant_id AND u.case_id = c.case_id)`

func (views *OperationsRecordViews) ListCustomsCases(
	ctx context.Context,
	tenant domain.TenantID, customers customerscope.Visibility,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.CustomsCaseRecord], error) {
	fail := func(err error) (cataloguepage.Result[ports.CustomsCaseRecord], error) {
		return cataloguepage.Result[ports.CustomsCaseRecord]{}, fmt.Errorf("list customs cases: %w", err)
	}
	const listed = "listed AS c"
	base, args := customers.Cut("c.tenant_id = $1", []any{tenant.String()}, visibleCase("c"))
	prefix, source, course := "", "customs_compliance.customs_case AS c", "''::text, NULL::timestamptz"
	if len(query.Filters["nextStep"]) > 0 || query.Sort.Field == "lastMovedAt" {
		prefix, source, course = openCasesListed, listed, "c.next_step, c.last_moved_at"
	}
	page, err := openListed(ctx, views.db, customsCasePages, query, limit, prefix, source, base, args...)
	if err != nil {
		return fail(err)
	}
	records, err := customsCaseRecords(ctx, page, tenant, course, source, limit)
	if err != nil {
		return fail(err)
	}
	result, err := cataloguepage.Finish(query, records, limit, page.total, customsCasePosition)
	if err != nil {
		return fail(err)
	}
	page.prefix = openCasesListed
	if result.Facets, err = page.facets(ctx, customsCasePages, query, listed, base, args...); err != nil {
		return fail(err)
	}
	return result, nil
}

// customsCaseRecords 先取这一页是哪几张，再照标识把这几张读全。第一句已经算出步与最近动静的（照它筛过、排过），行上就用那一份：
// 两句之间有人动过这张单，行也不会与自己所在的队、所在的次序对不上。
func customsCaseRecords(ctx context.Context, page openedPage, tenant domain.TenantID, course, source string, limit int) ([]ports.CustomsCaseRecord, error) {
	type picked struct {
		at    int
		step  string
		moved *time.Time
	}
	rows, err := page.rows(ctx, "c.case_id, "+course, source)
	if err != nil {
		return nil, err
	}
	order := make(map[string]picked, limit+1)
	names := make([]string, 0, limit+1)
	var (
		name string
		next picked
	)
	if _, err := pgx.ForEachRow(rows, []any{&name, &next.step, &next.moved}, func() error {
		next.at = len(names)
		order[name], names = next, append(names, name)
		return nil
	}); err != nil {
		return nil, err
	}
	if len(names) == 0 {
		return []ports.CustomsCaseRecord{}, nil
	}

	rows, err = page.querier.Query(ctx, namedCasesListed+`
		SELECT c.case_id, c.document_number, c.document_number_absence,
		        c.jurisdiction_ref, c.direction, c.procedure_ref, c.obligation_ref,
		        c.established_at, c.next_step, c.last_moved_at, c.parcels, c.roles,
		        `+customsCaseUnits+`,
		        (SELECT json_build_object(
		                    'decidedBy', cl.decided_by, 'cutoffAt', cl.cutoff_at,
		                    'verifiedAt', cl.verified_at, 'closedAt', cl.closed_at,
		                    'itemCount', jsonb_array_length(cl.items),
		                    'reopenCount', jsonb_array_length(cl.reopenings))
		           FROM customs_compliance.case_closure AS cl
		          WHERE cl.tenant_id = c.tenant_id AND cl.case_ref = c.case_id),
		        (SELECT json_build_object('registeredAt', catalog.registered_at, 'items', `+closureObligationItems+`)
		           FROM customs_compliance.closure_obligation_catalog AS catalog
		          WHERE catalog.tenant_id = c.tenant_id AND catalog.case_ref = c.case_id)
		   FROM listed AS c WHERE c.case_id = ANY($2::text[])`, tenant.String(), names)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	records := make([]ports.CustomsCaseRecord, len(names))
	found := 0
	for rows.Next() {
		var (
			record                                            ports.CustomsCaseRecord
			number, absence                                   *string
			parcelsRaw, rolesRaw, unitsRaw, closed, checklist []byte
		)
		if err := rows.Scan(&record.Case, &number, &absence, &record.Jurisdiction, &record.Direction, &record.Procedure,
			&record.Obligation, &record.EstablishedAt, &record.NextStep, &record.LastMovedAt,
			&parcelsRaw, &rolesRaw, &unitsRaw, &closed, &checklist); err != nil {
			return nil, err
		}
		place := order[record.Case]
		if place.moved != nil {
			record.NextStep, record.LastMovedAt = ports.CaseStep(place.step), *place.moved
		}
		record.DocumentNumber, record.DocumentNumberAbsence = caseNumberRecord(number, absence)
		record.EstablishedAt = record.EstablishedAt.UTC()
		record.LastMovedAt = record.LastMovedAt.UTC()
		var parcels []caseParcelRow
		if err := json.Unmarshal(parcelsRaw, &parcels); err != nil {
			return nil, fmt.Errorf("parcels: %w", err)
		}
		for _, parcel := range parcels {
			record.Parcels = append(record.Parcels, ports.CaseParcelRecord(parcel))
		}
		var roles []caseRoleRow
		if err := json.Unmarshal(rolesRaw, &roles); err != nil {
			return nil, fmt.Errorf("roles: %w", err)
		}
		for _, role := range roles {
			record.Roles = append(record.Roles, ports.CaseRoleRecord(role))
		}
		if record.Units, err = caseUnitRecords(unitsRaw); err != nil {
			return nil, err
		}
		if len(closed) > 0 {
			var closure caseClosureDocument
			if err := json.Unmarshal(closed, &closure); err != nil {
				return nil, fmt.Errorf("closure: %w", err)
			}
			record.Closure = &ports.CaseClosureRecord{
				DecidedBy: closure.DecidedBy, CutoffAt: closure.CutoffAt.UTC(), VerifiedAt: closure.VerifiedAt.UTC(),
				ClosedAt: closure.ClosedAt.UTC(), ItemCount: closure.ItemCount, ReopenCount: closure.ReopenCount,
			}
		}
		if len(checklist) > 0 {
			var document caseChecklistDocument
			if err := json.Unmarshal(checklist, &document); err != nil {
				return nil, fmt.Errorf("checklist: %w", err)
			}
			record.Checklist = &ports.CaseChecklistRecord{RegisteredAt: document.RegisteredAt.UTC()}
			for _, item := range document.Items {
				record.Checklist.Items = append(record.Checklist.Items, ports.CaseChecklistItemRecord{
					Obligation: item.Obligation, Scope: item.Scope, State: item.State, Basis: item.Basis,
					HandedTo: orEmpty(item.HandedTo), ConflictsWith: item.ConflictsWith,
					AppliesFrom: item.AppliesFrom.UTC(), AppliesUntil: orZero(item.AppliesUntil),
				})
			}
		}
		records[place.at] = record
		found++
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if found != len(names) {
		// 清关单只立不删：第一句取到的，第二句不该读不回。
		return nil, fmt.Errorf("%d of %d customs cases could not be read back", len(names)-found, len(names))
	}
	return records, nil
}

func caseUnitRecords(raw []byte) ([]ports.DeclarationUnitRecord, error) {
	var documents []caseUnitDocument
	if err := json.Unmarshal(raw, &documents); err != nil {
		return nil, fmt.Errorf("units: %w", err)
	}
	units := make([]ports.DeclarationUnitRecord, 0, len(documents))
	for _, unit := range documents {
		entry := ports.DeclarationUnitRecord{
			Unit: unit.Unit, Procedure: unit.Procedure, Members: unit.Members, FormedAt: unit.FormedAt.UTC(),
			ReplacesUnit: orEmpty(unit.Replaces), Readiness: unit.Readiness.record(), Authority: unit.Authority.record(),
			Versions: unit.Versions,
		}
		if handling := unit.Handling; handling != nil {
			entry.Handling = &ports.UnitHandlingRecord{
				Kind: handling.Kind, Agreement: handling.Agreement, Reason: handling.Reason,
				StatedBy: handling.StatedBy, StatedAt: handling.StatedAt.UTC(),
			}
		}
		if charge := unit.Charge; charge != nil {
			entry.Charge = &ports.UnitChargeRecord{
				Standing: charge.Standing, Agreement: charge.Agreement, Released: charge.Released, JudgedAt: charge.JudgedAt.UTC(),
			}
		}
		submission, err := unit.Submission.record(unit.Unit)
		if err != nil {
			return nil, err
		}
		entry.Submission = submission
		for _, result := range unit.Results {
			entry.Results = append(entry.Results, result.record())
		}
		units = append(units, entry)
	}
	return units, nil
}

// customsCasePosition 取的是扫描出来的 case_id、established_at 与 last_moved_at 三列。
func customsCasePosition(record ports.CustomsCaseRecord, sortField string) cataloguepage.Position {
	value := record.Case
	switch sortField {
	case "establishedAt":
		value = cataloguepage.FormatInstant(record.EstablishedAt)
	case "lastMovedAt":
		value = cataloguepage.FormatInstant(record.LastMovedAt)
	}
	return cataloguepage.Position{Value: value, Identity: []string{record.Case}}
}

// caseNumberRecord 转述单据号两列：两列皆空是迁移之前建立的旧行，转述成「上线前开立」——查阅面不重建领域对象，
// 这一格的读法与案件库的 rebuildCustomsCase 是同一句话。
func caseNumberRecord(number, absence *string) (string, string) {
	switch {
	case number != nil:
		return *number, ""
	case absence != nil:
		return "", *absence
	default:
		return "", domain.IssuedBeforeNumbering.String()
	}
}
