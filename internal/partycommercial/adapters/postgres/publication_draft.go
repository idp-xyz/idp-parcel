package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	versions "go.idp.xyz/idp-parcel/internal/platform/ruleversion/postgres"
)

// 待批准发布载体与审批职责规则的持久化面（0028；ADR-0126 Decision 三）。
//
// 载体表是本上下文唯一一张就地更新的表：`待批准`期间的修订替换行，批准与发布推进状态。每一次写都带条件——
// 修订只在库上仍是`待批准`且这次录入与库上那份不同时落，推进只在库上仍是前一格状态、且行与推进所依据的那一次
// 录入逐列相同时落——条件不满足时零行命中，读回既有行把它翻成一格答案（重放 / 内容已固定 / 已被替换），不盖过去。
//
// content_document 列是 jsonb：库上存的是归一化后的形状，不是摘要盖住的那份原字节。摘要与快照仍是一样东西的两面，
// 靠的是重建门（domain.RehydratePublicationDraft）把文档折回正文再算一遍与列上摘要比，而不是靠字节相等。0028 头注
// 写的「就是……的字节」以此处为准；已施加的迁移不改，改了会让 migrate 的校验和漂移门把它挡下。

// PublicationDrafts 实现 ports.PublicationDraftRegistry。
type PublicationDrafts struct {
	db *bentopg.DB
}

func NewPublicationDrafts(db *bentopg.DB) (*PublicationDrafts, error) {
	if db == nil {
		return nil, fmt.Errorf("party commercial postgres: db is nil")
	}
	return &PublicationDrafts{db: db}, nil
}

var (
	_ ports.PublicationDraftRegistry = (*PublicationDrafts)(nil)
	_ ports.PublicationDraftRead     = (*PublicationDrafts)(nil)
)

// SubmitDraft 录入一版一行。INSERT … ON CONFLICT DO UPDATE 带 WHERE：库上是`待批准`且这次录入与库上那份不同
// （摘要、壳或快照文档任一不同）才替换；RETURNING 用 xmax = 0 分辨插入与更新。快照文档也在比较之列，是因为摘要是
// 文档的派生、读得回的行两者必然相配：文档与摘要对不上的坏行，同内容重录据此能被改好，而同一次录入的重放（jsonb 归一化后
// 相等）仍一字不动。零行命中时读回既有行：同一次录入是重放，否则载体已过了`待批准`、内容固定。读回的既有行本构建折不回
// 正文时（读不回的两类成因见 domain.ErrPublicationDraftNotReadable），已过`待批准`的它不可能与这次录入是同一次录入
// （同一次录入的摘要本构建就算得出来），答内容固定；仍在`待批准`的它让修订落空，而修订条件已含文档，只可能是读回之前
// 行又被别的写者动过，按错误交回让事务重来。行本身坏了（重建门因行数据而拒）同样按错误交回。
func (repository *PublicationDrafts) SubmitDraft(
	ctx context.Context,
	draft domain.PublicationDraft,
) (ports.PublicationDraftSubmitOutcome, error) {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return ports.PublicationDraftSubmitOutcomeInvalid, fmt.Errorf("submit publication draft: %w", err)
	}
	if draft.Status() != domain.PublicationDraftPendingApproval {
		return ports.PublicationDraftSubmitOutcomeInvalid, fmt.Errorf("submit publication draft: only a pending draft can be submitted, got %s", draft.Status())
	}
	references, err := json.Marshal(referenceDocumentsOf(draft.DeclaredReferences()))
	if err != nil {
		return ports.PublicationDraftSubmitOutcomeInvalid, fmt.Errorf("submit publication draft: %w", err)
	}
	startsAt, endsAt := intervalColumns(draft.Effective())

	var inserted bool
	err = executor.QueryRow(ctx,
		`INSERT INTO party_commercial.publication_draft
			(tenant_id, object_kind, object_id, version_label,
			 scope_ref, effective_starts_at, effective_ends_at, declared_references,
			 content_canonicalization, content_digest, content_document,
			 submitter_ref, submitted_at, status)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
		 ON CONFLICT (tenant_id, object_kind, object_id, version_label) DO UPDATE
		    SET return_reason=NULL,returned_by=NULL,returned_at=NULL, scope_ref = EXCLUDED.scope_ref,
		        effective_starts_at = EXCLUDED.effective_starts_at,
		        effective_ends_at = EXCLUDED.effective_ends_at,
		        declared_references = EXCLUDED.declared_references,
		        content_canonicalization = EXCLUDED.content_canonicalization,
		        content_digest = EXCLUDED.content_digest,
		        content_document = EXCLUDED.content_document,
		        submitter_ref = EXCLUDED.submitter_ref,
		        submitted_at = EXCLUDED.submitted_at
		  WHERE publication_draft.status = $14
		    AND (publication_draft.content_digest <> EXCLUDED.content_digest
		         OR publication_draft.scope_ref <> EXCLUDED.scope_ref
		         OR publication_draft.effective_starts_at <> EXCLUDED.effective_starts_at
		         OR publication_draft.effective_ends_at IS DISTINCT FROM EXCLUDED.effective_ends_at
		         OR publication_draft.declared_references <> EXCLUDED.declared_references
		         OR publication_draft.content_document IS DISTINCT FROM EXCLUDED.content_document)
		 RETURNING (xmax = 0) AS inserted`,
		draft.Tenant().String(),
		uint8(draft.Kind()),
		draft.ObjectID().String(),
		draft.Version().String(),
		draft.Scope().String(),
		startsAt,
		endsAt,
		references,
		draft.Canonical().Canonicalization(),
		draft.Canonical().Digest().String(),
		draft.Canonical().Document(),
		draft.Submitter().String(),
		draft.SubmittedAt().UTC(),
		uint8(domain.PublicationDraftPendingApproval),
	).Scan(&inserted)
	switch {
	case err == nil && inserted:
		return ports.PublicationDraftSaved, nil
	case err == nil:
		return ports.PublicationDraftRevised, nil
	case !errors.Is(err, pgx.ErrNoRows):
		return ports.PublicationDraftSubmitOutcomeInvalid, fmt.Errorf("submit publication draft: %w", masterCodeRefusal(err))
	}

	// 零行命中：库上有这一版、且要么同一次录入要么已不在`待批准`。读回判哪一格。
	existing, found, err := repository.LoadDraft(ctx, draft.Tenant(), draft.Kind(), draft.ObjectID(), draft.Version())
	var unreadable *domain.UnreadablePublicationDraft
	if errors.As(err, &unreadable) && unreadable.Status() != domain.PublicationDraftPendingApproval {
		return ports.PublicationDraftContentFixed, nil
	}
	if err != nil {
		return ports.PublicationDraftSubmitOutcomeInvalid, fmt.Errorf("submit publication draft: %w", err)
	}
	if !found {
		return ports.PublicationDraftSubmitOutcomeInvalid, fmt.Errorf("submit publication draft: 撞键后读不回既有行")
	}
	if existing.ReturnReason() != "" {
		return ports.PublicationDraftUnchangedAfterReturn, nil
	}
	if existing.SameSubmissionAs(draft) {
		return ports.PublicationDraftReplayed, nil
	}
	return ports.PublicationDraftContentFixed, nil
}

// LoadDraft 按版本身份点读。显式租户是键的一部分（ADR-0003/0040）；读回的行经 RehydratePublicationDraft 重建。
func (repository *PublicationDrafts) LoadDraft(
	ctx context.Context,
	tenant domain.TenantID,
	kind domain.CommercialObjectKind,
	objectID domain.CommercialObjectID,
	version domain.CommercialVersionLabel,
) (domain.PublicationDraft, bool, error) {
	none := domain.PublicationDraft{}
	if tenant.String() == "" || objectID.String() == "" || version.String() == "" {
		return none, false, fmt.Errorf("load publication draft: tenant and version identity are required")
	}
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return none, false, fmt.Errorf("load publication draft: %w", err)
	}

	var row scannedDraft
	err = querier.QueryRow(ctx,
		`SELECT scope_ref, effective_starts_at, effective_ends_at, declared_references,
		        content_canonicalization, content_digest, content_document,
		        submitter_ref, submitted_at, status, approver_ref, approved_at, published_at, return_reason
		   FROM party_commercial.publication_draft
		  WHERE tenant_id = $1 AND object_kind = $2 AND object_id = $3 AND version_label = $4`,
		tenant.String(), uint8(kind), objectID.String(), version.String(),
	).Scan(&row.scope, &row.startsAt, &row.endsAt, &row.references,
		&row.canonicalization, &row.digest, &row.document,
		&row.submitter, &row.submittedAt, &row.status, &row.approver, &row.approvedAt, &row.publishedAt, &row.returnReason)
	if errors.Is(err, pgx.ErrNoRows) {
		return none, false, nil
	}
	if err != nil {
		return none, false, fmt.Errorf("load publication draft: %w", err)
	}
	draft, err := row.draft(tenant, kind, objectID, version)
	if err != nil {
		return none, false, fmt.Errorf("load publication draft: %w", err)
	}
	return draft, true, nil
}

// ListOpenDrafts 照查询对象取一页租户名下还没发布的载体（`待批准`与`已批准`）；排序、筛选与 q 声明在
// ports.OpenPublicationDraftPages（ADR-0144），缺省录入时刻由新到旧，同刻按版本身份与排序同向收尾。
//
// 租户条件落在 SQL 上（ADR-0003 隔离边界）；每一行都经重建门读回。本构建折不回正文的行作为读不回一格带着库上的事实
// 留在页里：跳过它会让批准者以为列表就是全部，让整页答不出又会叫一行读不回的载体挡住租户全部在途工作。它照样计入总数、
// 照样占页里的位置，游标按列上的值编，翻页不因它重建失败而跳行。行本身坏了（重建门因行数据而拒）才让整次答案未形成。
func (repository *PublicationDrafts) ListOpenDrafts(
	ctx context.Context,
	tenant domain.TenantID,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.OpenPublicationDraft], error) {
	const operation = "list open publication drafts"
	if tenant.String() == "" {
		return cataloguepage.Result[ports.OpenPublicationDraft]{}, fmt.Errorf("%s: tenant is required", operation)
	}
	page, err := openDraftRead(tenant).page(ctx, repository.db, operation, limit, query, tenant.String())
	if err != nil {
		return cataloguepage.Result[ports.OpenPublicationDraft]{}, err
	}
	drafts := make([]ports.OpenPublicationDraft, len(page.Rows))
	for index, row := range page.Rows {
		drafts[index] = row.open
	}
	return cataloguepage.Result[ports.OpenPublicationDraft]{Rows: drafts, Next: page.Next, Total: page.Total}, nil
}

// openDraftListed 上列租户名下还没发布的载体。状态条件写成字面量而不绑参数：0047 那条部分索引的谓词是同一组字面量，
// 规划器要从语句本身推得出谓词才肯用它，绑参数的泛型计划推不出。码取自领域枚举而不手写数字，与 0028 的 CHECK 是同一组。
var openDraftListed = fmt.Sprintf(`WITH listed AS (
	SELECT object_kind, object_id, version_label,
	       scope_ref, effective_starts_at, effective_ends_at, declared_references,
	       content_canonicalization, content_digest, content_document,
	       submitter_ref, submitted_at, status, approver_ref, approved_at, published_at, return_reason
	  FROM party_commercial.publication_draft
	 WHERE tenant_id = $1 AND status IN (%d, %d)
)`, uint8(domain.PublicationDraftPendingApproval), uint8(domain.PublicationDraftApproved))

const openDraftSelection = `object_kind, object_id, version_label,
	scope_ref, effective_starts_at, effective_ends_at, declared_references,
	content_canonicalization, content_digest, content_document,
	submitter_ref, submitted_at, status, approver_ref, approved_at, published_at, return_reason`

// openDraftBinding 落列见 ports.OpenPublicationDraftPages。status 在库上存领域码，按词换码比；q 覆盖对象、版本、范围与
// 录入者、批准者的主体引用。
var openDraftBinding = ports.OpenPublicationDraftPages.MustBind(cataloguepage.Columns{
	Sorts:    map[string]string{"submittedAt": "submitted_at"},
	Identity: []string{"object_kind", "object_id", "version_label"},
	Filters:  map[string]string{"status": "status"},
	Codes:    map[string]func(string) (int64, error){"status": cataloguepage.Code[domain.PublicationDraftStatus]},
	Keyword:  []string{"object_id", "version_label", "scope_ref", "submitter_ref", "approver_ref"},
})

// openDraftRow 是载体列表的扫描行：一份载体（读得回或读不回）连同 ORDER BY 那几列在列上的原值，游标位置取它们而不取
// 载体里的副本（理由在 cataloguepage.Finish 头注）。
type openDraftRow struct {
	open        ports.OpenPublicationDraft
	kind        uint8
	objectID    string
	version     string
	submittedAt time.Time
}

// openDraftRead 每次按租户现组：扫描要把租户交给重建门；绑定、语句与选列是包级的同一份。
func openDraftRead(tenant domain.TenantID) catalogueRead[openDraftRow] {
	return catalogueRead[openDraftRow]{
		binding:   openDraftBinding,
		listed:    openDraftListed,
		selection: openDraftSelection,
		scan: func(rows pgx.Rows) (openDraftRow, error) {
			return scanOpenDraft(rows, tenant)
		},
		position: func(row openDraftRow, _ string) cataloguepage.Position {
			return cataloguepage.Position{
				Value:    cataloguepage.FormatInstant(row.submittedAt),
				Identity: []string{cataloguepage.FormatInteger(int64(row.kind)), row.objectID, row.version},
			}
		},
	}
}

func scanOpenDraft(rows pgx.Rows, tenant domain.TenantID) (openDraftRow, error) {
	var scanned openDraftRow
	var row scannedDraft
	if err := rows.Scan(&scanned.kind, &scanned.objectID, &scanned.version,
		&row.scope, &row.startsAt, &row.endsAt, &row.references,
		&row.canonicalization, &row.digest, &row.document,
		&row.submitter, &scanned.submittedAt, &row.status, &row.approver, &row.approvedAt, &row.publishedAt, &row.returnReason); err != nil {
		return openDraftRow{}, err
	}
	row.submittedAt = scanned.submittedAt
	object, err := domain.NewCommercialObjectID(scanned.objectID)
	if err != nil {
		return openDraftRow{}, err
	}
	label, err := domain.NewCommercialVersionLabel(scanned.version)
	if err != nil {
		return openDraftRow{}, err
	}
	draft, err := row.draft(tenant, domain.CommercialObjectKind(scanned.kind), object, label)
	var unreadable *domain.UnreadablePublicationDraft
	switch {
	case errors.As(err, &unreadable):
		scanned.open = ports.UnreadableOpenDraft(unreadable)
	case err != nil:
		return openDraftRow{}, err
	default:
		scanned.open = ports.ReadableOpenDraft(draft)
	}
	return scanned, nil
}

// AdvanceDraft 写回一份已在领域推进过状态的载体。UPDATE 带前态条件——`已批准`要求库上是`待批准`，`已发布`要求库上
// 是`已批准`——并要求行与这份载体所依据的那一次录入**逐列相同**：摘要、壳（范围、区间、指名引用）、录入者、录入时刻，
// 即 SubmitDraft 的修订会重写的每一列。只钉摘要不够：领域把换壳不换正文也定为修订（SameSubmissionAs），批准者读到与
// 写回之间录入者换范围重录，批准就会落在批准者没看过的壳上，自批门也是对旧录入者判的。零行命中时读回分「不在」与
// 「已被替换」。
func (repository *PublicationDrafts) AdvanceDraft(
	ctx context.Context,
	draft domain.PublicationDraft,
) (ports.PublicationDraftAdvanceOutcome, error) {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return ports.PublicationDraftAdvanceOutcomeInvalid, fmt.Errorf("advance publication draft: %w", err)
	}
	var prior domain.PublicationDraftStatus
	switch draft.Status() {
	case domain.PublicationDraftApproved:
		prior = domain.PublicationDraftPendingApproval
	case domain.PublicationDraftPublished:
		prior = domain.PublicationDraftApproved
	default:
		return ports.PublicationDraftAdvanceOutcomeInvalid, fmt.Errorf("advance publication draft: %s is not an advanced state", draft.Status())
	}
	approver, _ := draft.Approver()
	approvedAt, _ := draft.ApprovedAt()
	var publishedAt *time.Time
	if at, published := draft.PublishedAt(); published {
		utc := at.UTC()
		publishedAt = &utc
	}
	references, err := json.Marshal(referenceDocumentsOf(draft.DeclaredReferences()))
	if err != nil {
		return ports.PublicationDraftAdvanceOutcomeInvalid, fmt.Errorf("advance publication draft: %w", err)
	}
	startsAt, endsAt := intervalColumns(draft.Effective())

	tag, err := executor.Exec(ctx,
		`UPDATE party_commercial.publication_draft
		    SET publisher_ref=NULLIF($18,''), status = $5, approver_ref = $6, approved_at = $7, published_at = $8,
		        approval_revision = COALESCE(approval_revision, NULLIF($17::integer, 0))
		  WHERE tenant_id = $1 AND object_kind = $2 AND object_id = $3 AND version_label = $4
		    AND return_reason IS NULL AND status = $9 AND content_digest = $10
		    AND submitter_ref = $11 AND submitted_at = $12
		    AND scope_ref = $13 AND effective_starts_at = $14
		    AND effective_ends_at IS NOT DISTINCT FROM $15
		    AND declared_references = $16::jsonb`,
		draft.Tenant().String(), uint8(draft.Kind()), draft.ObjectID().String(), draft.Version().String(),
		uint8(draft.Status()), approver.String(), approvedAt.UTC(), publishedAt,
		uint8(prior), draft.Canonical().Digest().String(),
		draft.Submitter().String(), draft.SubmittedAt().UTC(),
		draft.Scope().String(), startsAt, endsAt, references, draft.ApprovalRevision(), draft.Publisher(),
	)
	if err != nil {
		return ports.PublicationDraftAdvanceOutcomeInvalid, fmt.Errorf("advance publication draft: %w", err)
	}
	if tag.RowsAffected() > 0 {
		return ports.PublicationDraftAdvanced, nil
	}

	var exists bool
	err = executor.QueryRow(ctx,
		`SELECT EXISTS (
		    SELECT 1 FROM party_commercial.publication_draft
		     WHERE tenant_id = $1 AND object_kind = $2 AND object_id = $3 AND version_label = $4)`,
		draft.Tenant().String(), uint8(draft.Kind()), draft.ObjectID().String(), draft.Version().String(),
	).Scan(&exists)
	if err != nil {
		return ports.PublicationDraftAdvanceOutcomeInvalid, fmt.Errorf("advance publication draft: %w", err)
	}
	if !exists {
		return ports.PublicationDraftAdvanceNotFound, nil
	}
	return ports.PublicationDraftAdvanceSuperseded, nil
}

type scannedDraft struct {
	returnReason     *string
	scope            string
	startsAt         time.Time
	endsAt           *time.Time
	references       []byte
	canonicalization string
	digest           string
	document         []byte
	submitter        string
	submittedAt      time.Time
	status           uint8
	approver         *string
	approvedAt       *time.Time
	publishedAt      *time.Time
}

func (row scannedDraft) draft(
	tenant domain.TenantID,
	kind domain.CommercialObjectKind,
	objectID domain.CommercialObjectID,
	version domain.CommercialVersionLabel,
) (domain.PublicationDraft, error) {
	scope, err := domain.NewCommercialScopeReference(row.scope)
	if err != nil {
		return domain.PublicationDraft{}, err
	}
	effective, err := intervalFrom(row.startsAt, row.endsAt)
	if err != nil {
		return domain.PublicationDraft{}, err
	}
	var references []referenceDocument
	if err := json.Unmarshal(row.references, &references); err != nil {
		return domain.PublicationDraft{}, fmt.Errorf("declared references: %w", err)
	}
	referenceMap, err := referenceMapOf(references)
	if err != nil {
		return domain.PublicationDraft{}, err
	}
	digest, err := domain.NewCommercialContentDigest(row.digest)
	if err != nil {
		return domain.PublicationDraft{}, err
	}
	submitter, err := domain.NewOperatorSubjectReference(row.submitter)
	if err != nil {
		return domain.PublicationDraft{}, err
	}
	spec := domain.RehydratePublicationDraftSpec{
		Shell: domain.PublicationDraftShell{
			TenantID:   tenant,
			Kind:       kind,
			ObjectID:   objectID,
			Version:    version,
			Scope:      scope,
			Effective:  effective,
			References: referenceMap,
		},
		Canonicalization: row.canonicalization,
		Document:         row.document,
		Digest:           digest,
		Submitter:        submitter,
		SubmittedAt:      row.submittedAt,
		Status:           domain.PublicationDraftStatus(row.status),
	}
	if row.approver != nil {
		if spec.Approver, err = domain.NewOperatorSubjectReference(*row.approver); err != nil {
			return domain.PublicationDraft{}, err
		}
	}
	if row.approvedAt != nil {
		spec.ApprovedAt = *row.approvedAt
	}
	if row.publishedAt != nil {
		spec.PublishedAt = *row.publishedAt
	}
	draft, err := domain.RehydratePublicationDraft(spec)
	if row.returnReason != nil {
		draft = draft.WithReturnReason(*row.returnReason)
	}
	return draft, err
}

// referenceDocumentsOf 与 referenceMapOf 是壳上指名引用在 jsonb 列里的形状，键名与版本册快照里的 referenceDocument
// 同一份——同一样东西在两张表里不换形。
func referenceDocumentsOf(references []domain.DeclaredReference) []referenceDocument {
	documents := make([]referenceDocument, 0, len(references))
	for _, reference := range references {
		documents = append(documents, referenceDocument{Kind: uint8(reference.Kind()), ObjectID: reference.ObjectID().String()})
	}
	return documents
}

func referenceMapOf(documents []referenceDocument) (map[domain.CommercialObjectKind]domain.CommercialObjectID, error) {
	if len(documents) == 0 {
		return nil, nil
	}
	references := make(map[domain.CommercialObjectKind]domain.CommercialObjectID, len(documents))
	for _, document := range documents {
		objectID, err := domain.NewCommercialObjectID(document.ObjectID)
		if err != nil {
			return nil, fmt.Errorf("declared reference: %w", err)
		}
		references[domain.CommercialObjectKind(document.Kind)] = objectID
	}
	return references, nil
}

// ApprovalDutyRules 实现 ports.ApprovalDutyRuleRegistry：一租户一条审批职责规则（PAR-COM-18）。
//
// 写口撞键不覆盖（同内容重放、异内容冲突）；缺行即未登记，读口如实答 found=false——批准门据此答`未配置`。
type ApprovalDutyRules struct {
	db *bentopg.DB
}

func NewApprovalDutyRules(db *bentopg.DB) (*ApprovalDutyRules, error) {
	if db == nil {
		return nil, fmt.Errorf("party commercial postgres: db is nil")
	}
	return &ApprovalDutyRules{db: db}, nil
}

var (
	_ ports.ApprovalDutyRuleRegistry = (*ApprovalDutyRules)(nil)
	_ ports.ApprovalDutyRuleBook     = (*ApprovalDutyRules)(nil)
)

func (repository *ApprovalDutyRules) LoadApprovalDutyRule(
	ctx context.Context,
	tenant domain.TenantID, at time.Time,
) (domain.ApprovalDutyRule, bool, error) {
	none := domain.ApprovalDutyRule{}
	if tenant.String() == "" {
		return none, false, fmt.Errorf("load approval duty rule: tenant is required")
	}
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return none, false, fmt.Errorf("load approval duty rule: %w", err)
	}
	if err := versions.LockDecision(ctx, querier, tenant.String()); err != nil {
		return none, false, err
	}
	var distinct, dedicated bool
	var revision int
	var level *string
	err = querier.QueryRow(ctx,
		`SELECT requires_distinct_subjects, required_approver_level, revision, jsonb_array_length(events) > 0
		   FROM party_commercial.publication_approval_duty_rule
		  WHERE tenant_id = $1 AND state = 'APPROVED' AND effective_at <= $2
     ORDER BY revision DESC LIMIT 1`,
		tenant.String(), at.UTC(),
	).Scan(&distinct, &level, &revision, &dedicated)
	if errors.Is(err, pgx.ErrNoRows) {
		return none, false, nil
	}
	if err != nil {
		return none, false, fmt.Errorf("load approval duty rule: %w", err)
	}
	rule, err := approvalDutyRuleFrom(tenant, distinct, level)
	if err != nil {
		return none, false, fmt.Errorf("load approval duty rule: %w", err)
	}
	return rule.WithRevision(revision, dedicated), true, nil
}

// ReadApprovalDutyRuleRecord 读册上那一条规则连同登记事实。登记人一格为空的行是受控命令登的，交回零值登记人。
func (repository *ApprovalDutyRules) ReadApprovalDutyRuleRecord(
	ctx context.Context,
	tenant domain.TenantID,
) (ports.ApprovalDutyRuleRecord, bool, error) {
	none := ports.ApprovalDutyRuleRecord{}
	if tenant.String() == "" {
		return none, false, fmt.Errorf("read approval duty rule record: tenant is required")
	}
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return none, false, fmt.Errorf("read approval duty rule record: %w", err)
	}
	var distinct, dedicated bool
	var revision int
	var level, registeredBy *string
	var registeredAt time.Time
	err = querier.QueryRow(ctx,
		`SELECT requires_distinct_subjects, required_approver_level, registered_at, registered_by, revision, jsonb_array_length(events) > 0
		   FROM party_commercial.active_publication_approval_duty_rule
		  WHERE tenant_id = $1`,
		tenant.String(),
	).Scan(&distinct, &level, &registeredAt, &registeredBy, &revision, &dedicated)
	if errors.Is(err, pgx.ErrNoRows) {
		return none, false, nil
	}
	if err != nil {
		return none, false, fmt.Errorf("read approval duty rule record: %w", err)
	}
	rule, err := approvalDutyRuleFrom(tenant, distinct, level)
	if err != nil {
		return none, false, fmt.Errorf("read approval duty rule record: %w", err)
	}
	record := ports.ApprovalDutyRuleRecord{Rule: rule.WithRevision(revision, dedicated), RegisteredAt: registeredAt}
	if registeredBy != nil {
		if record.Registrant, err = domain.NewOperatorSubjectReference(*registeredBy); err != nil {
			return none, false, fmt.Errorf("read approval duty rule record: %w", err)
		}
	}
	return record, true, nil
}

func (repository *ApprovalDutyRules) SaveApprovalDutyRule(
	ctx context.Context,
	rule domain.ApprovalDutyRule,
) (ports.ApprovalDutyRuleSaveOutcome, error) {
	return repository.saveRule(ctx, rule, "", false)
}

// RegisterApprovalDutyRule 是带登记人的登记口：判据与 SaveApprovalDutyRule 同一条，只多记一格是谁登的。登记人不进
// 重放与冲突的比较——同一条规则由另一个人再登一遍仍是重放，册上记着的还是头一个人。
func (repository *ApprovalDutyRules) RegisterApprovalDutyRule(
	ctx context.Context,
	rule domain.ApprovalDutyRule,
	registrant domain.OperatorSubjectReference,
) (ports.ApprovalDutyRuleSaveOutcome, error) {
	return repository.saveRule(ctx, rule, registrant.String(), true)
}

func (repository *ApprovalDutyRules) saveRule(
	ctx context.Context,
	rule domain.ApprovalDutyRule,
	registrant string,
	registrantRequired bool,
) (ports.ApprovalDutyRuleSaveOutcome, error) {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return ports.ApprovalDutyRuleSaveOutcomeInvalid, fmt.Errorf("save approval duty rule: %w", err)
	}
	if rule.Tenant().String() == "" {
		return ports.ApprovalDutyRuleSaveOutcomeInvalid, fmt.Errorf("save approval duty rule: %w", domain.ErrInvalidApprovalDutyRule)
	}
	var registeredBy *string
	if registrantRequired {
		if registrant == "" {
			return ports.ApprovalDutyRuleSaveOutcomeInvalid, fmt.Errorf("save approval duty rule: registrant is required")
		}
		registeredBy = &registrant
	}
	var level *string
	if required, ok := rule.RequiredApproverLevel(); ok {
		value := required.String()
		level = &value
	}

	tag, err := executor.Exec(ctx,
		`INSERT INTO party_commercial.publication_approval_duty_rule
			(tenant_id, requires_distinct_subjects, required_approver_level, registered_by)
		 VALUES ($1, $2, $3, $4)
		 ON CONFLICT DO NOTHING`,
		rule.Tenant().String(), rule.RequiresDistinctSubjects(), level, registeredBy,
	)
	if err != nil {
		return ports.ApprovalDutyRuleSaveOutcomeInvalid, fmt.Errorf("save approval duty rule: %w", err)
	}
	if tag.RowsAffected() > 0 {
		return ports.ApprovalDutyRuleSaved, nil
	}

	var existingDistinct, dedicated bool
	var existingLevel *string
	err = executor.QueryRow(ctx,
		`SELECT requires_distinct_subjects, required_approver_level, jsonb_array_length(events) > 0
		   FROM party_commercial.publication_approval_duty_rule
		  WHERE tenant_id = $1
          ORDER BY (state='APPROVED' AND effective_at <= statement_timestamp()) DESC, revision DESC LIMIT 1`,
		rule.Tenant().String(),
	).Scan(&existingDistinct, &existingLevel, &dedicated)
	if errors.Is(err, pgx.ErrNoRows) {
		return ports.ApprovalDutyRuleSaveOutcomeInvalid, fmt.Errorf("save approval duty rule: 撞键后读不回既有行")
	}
	if err != nil {
		return ports.ApprovalDutyRuleSaveOutcomeInvalid, fmt.Errorf("save approval duty rule: %w", err)
	}
	if !dedicated && existingDistinct == rule.RequiresDistinctSubjects() && sameOptionalString(existingLevel, level) {
		return ports.ApprovalDutyRuleAlreadyRegistered, nil
	}
	return ports.ApprovalDutyRuleContentConflict, nil
}

func approvalDutyRuleFrom(tenant domain.TenantID, distinct bool, level *string) (domain.ApprovalDutyRule, error) {
	var required domain.AuthorityLevel
	if level != nil {
		var err error
		if required, err = domain.NewAuthorityLevel(*level); err != nil {
			return domain.ApprovalDutyRule{}, err
		}
	}
	return domain.NewApprovalDutyRule(tenant, distinct, required)
}

func (r *PublicationDrafts) ReturnDraft(ctx context.Context, d domain.PublicationDraft, actor, reason string, at time.Time) (bool, error) {
	exec, err := r.db.RequireExecutor(ctx)
	if err != nil {
		return false, err
	}
	references, err := json.Marshal(referenceDocumentsOf(d.DeclaredReferences()))
	if err != nil {
		return false, err
	}
	start, end := intervalColumns(d.Effective())
	tag, err := exec.Exec(ctx, `UPDATE party_commercial.publication_draft SET return_reason=$1,returned_by=$2,returned_at=$3
  WHERE tenant_id=$4 AND object_kind=$15 AND object_id=$5 AND version_label=$6 AND status=$7
  AND return_reason IS NULL AND content_digest=$8 AND submitted_at=$9 AND submitter_ref=$10
 AND scope_ref=$11 AND effective_starts_at=$12 AND effective_ends_at IS NOT DISTINCT FROM $13 AND declared_references=$14::jsonb`, reason, actor, at, d.Tenant().String(), d.ObjectID().String(), d.Version().String(), uint8(domain.PublicationDraftPendingApproval), d.Canonical().Digest().String(), d.SubmittedAt(), d.Submitter().String(), d.Scope().String(), start, end, references, uint8(d.Kind()))
	return tag.RowsAffected() == 1, err
}
