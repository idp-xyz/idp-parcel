package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
)

// OperationsCatalogue 实现 ports.CatalogueListRead：VE 规则与策略目录的列表读面（票
// admin-web-page-wiring-frontier/02；异常披露规则与冲突信号规则两册随票
// ve-disclosure-policy-view/03 加入）。命名循 parcelpricing / partycommercial 的同名
// 适配器：同一上下文的目录查阅端点共享这一只读适配器，读的仍是 CatalogRegistrar
// 写口背后的那些表。
//
// 租户随每次调用到达（端口签名如此）——本读面给多租户装配（`cmd/parcel-api`）消费，
// 与本包五个装载视图「租户钉在装配期」的形状刻意不同：装载视图伺候单租户编排的判断
// 输入，这里伺候运营查阅，没有一个装配期可钉的租户。
//
// 区间型目录的「版本 + 整版条目」一条语句取回，不分两次：ReadExecutor 不保证两条
// 语句同一快照，分次取会拼出从未同时存在的父子状态——尤其登记与读并发时，可能读到
// 「新版抬头 + 旧版条目集」这种库里从没存在过的组合。条目族走相关子查询 json_agg
// 各聚各的（形状循 partycommercial ListAcceptanceRulePackages 的教训注释：多族
// LEFT JOIN 会互相做笛卡尔积），这里每父只有一族条目，用子查询同样是为了第二族
// 挂上来时不必重走那个坑。
type OperationsCatalogue struct {
	db *bentopg.DB
}

func NewOperationsCatalogue(db *bentopg.DB) (*OperationsCatalogue, error) {
	if db == nil {
		return nil, fmt.Errorf("visibility exception postgres: db is nil")
	}
	return &OperationsCatalogue{db: db}, nil
}

var _ ports.CatalogueListRead = (*OperationsCatalogue)(nil)

// 目录各册的落列。版本册按生效起点排、版本列作标识，q 在版本与批准人上；声明册的键既是可排维也是标识，q 在键与版本或渠道上。
// 条目随相关子查询聚进本行，数总数与取页同一张抬头表。
var (
	milestoneMappingCataloguePages = ports.MilestoneMappingCataloguePages.MustBind(
		versionCatalogueColumns("version.mapping_version"))
	triageRuleCataloguePages = ports.TriageRuleCataloguePages.MustBind(
		versionCatalogueColumns("version.rule_version"))
	disclosurePolicyCataloguePages = ports.DisclosurePolicyCataloguePages.MustBind(
		versionCatalogueColumns("version.policy_version"))
	exceptionDisclosureRuleCataloguePages = ports.ExceptionDisclosureRuleCataloguePages.MustBind(
		versionCatalogueColumns("version.rule_version"))
	notificationPolicyCataloguePages = ports.NotificationPolicyCataloguePages.MustBind(cataloguepage.Columns{
		Sorts:    map[string]string{"policy": "policy.disclosure_policy_ref"},
		Identity: []string{"policy.disclosure_policy_ref"},
		Keyword:  []string{"policy.disclosure_policy_ref", "policy.channel_ref"},
	})
	claimEligibilityCataloguePages = ports.ClaimEligibilityCataloguePages.MustBind(cataloguepage.Columns{
		Sorts:    map[string]string{"contract": "declaration.contract_scope_ref"},
		Identity: []string{"declaration.contract_scope_ref"},
		Keyword:  []string{"declaration.contract_scope_ref", "declaration.rule_version"},
	})
	claimAuthorizationCataloguePages = ports.ClaimAuthorizationCataloguePages.MustBind(cataloguepage.Columns{
		Sorts:    map[string]string{"customer": "catalogue.customer_ref"},
		Identity: []string{"catalogue.customer_ref"},
		Keyword:  []string{"catalogue.customer_ref", "catalogue.rule_version"},
	})
	conflictSignalRuleCataloguePages = ports.ConflictSignalRuleCataloguePages.MustBind(cataloguepage.Columns{
		Sorts:    map[string]string{"signalKind": "rule.signal_kind"},
		Identity: []string{"rule.signal_kind"},
		Keyword:  []string{"rule.signal_kind", "rule.rule_version"},
	})
	departureGateSignalRuleCataloguePages = ports.DepartureGateSignalRuleCataloguePages.MustBind(cataloguepage.Columns{
		Sorts:    map[string]string{"signalKind": "rule.signal_kind"},
		Identity: []string{"rule.signal_kind"},
		Keyword:  []string{"rule.signal_kind", "rule.rule_version"},
	})
)

func versionCatalogueColumns(versionColumn string) cataloguepage.Columns {
	return cataloguepage.Columns{
		Sorts:    map[string]string{"effectiveFrom": "version.effective_from"},
		Identity: []string{versionColumn},
		Keyword:  []string{versionColumn, "version.approved_by"},
	}
}

// versionPosition 与 keyPosition 取的都是扫描时照列读回的原值：生效起点与版本、或键本身。
func versionPosition(effectiveFrom time.Time, version string) cataloguepage.Position {
	return cataloguepage.Position{Value: cataloguepage.FormatInstant(effectiveFrom), Identity: []string{version}}
}

func keyPosition(key string) cataloguepage.Position {
	return cataloguepage.Position{Value: key, Identity: []string{key}}
}

// ListMilestoneMappings 上列里程碑映射版本连同整版条目（`PAR-VIS-01`），按查询的 q 与排序取游标之后的一页。缺省新版在前
// （effective_from 降序，同刻按版本倒序）：查阅的第一问是「现在适用哪版」。
func (catalogue *OperationsCatalogue) ListMilestoneMappings(
	ctx context.Context,
	tenant domain.TenantID,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.MilestoneMappingCatalogueRow], error) {
	const source = "visibility_exception.milestone_mapping_version AS version"
	page, err := readPage(ctx, catalogue.db, milestoneMappingCataloguePages, query, tenant, "version.tenant_id = $1", limit,
		pageSources{
			count: source,
			page:  source,
			selection: `version.mapping_version, version.effective_from, version.effective_to,
				version.approved_by,
				(SELECT COALESCE(
				            json_agg(
				                json_build_object(
				                    'source',    entry.source_context,
				                    'factKind',  entry.source_fact_kind,
				                    'milestone', entry.milestone_ref
				                )
				                ORDER BY entry.source_context, entry.source_fact_kind
				            ),
				            '[]'::json
				        )
				   FROM visibility_exception.milestone_mapping_entry AS entry
				  WHERE entry.tenant_id       = version.tenant_id
				    AND entry.mapping_version = version.mapping_version)`,
		},
		func(rows pgx.Rows) (ports.MilestoneMappingCatalogueRow, error) {
			var row ports.MilestoneMappingCatalogueRow
			var effectiveTo *time.Time
			var entriesJSON []byte
			if err := rows.Scan(
				&row.Version, &row.EffectiveFrom, &effectiveTo, &row.ApprovedBy, &entriesJSON,
			); err != nil {
				return ports.MilestoneMappingCatalogueRow{}, err
			}
			if effectiveTo != nil {
				row.EffectiveTo = *effectiveTo
				row.HasEffectiveTo = true
			}
			if err := json.Unmarshal(entriesJSON, &row.Entries); err != nil {
				return ports.MilestoneMappingCatalogueRow{}, fmt.Errorf("条目集解码：%w", err)
			}
			return row, nil
		},
		func(row ports.MilestoneMappingCatalogueRow, _ string) cataloguepage.Position {
			return versionPosition(row.EffectiveFrom, row.Version)
		})
	if err != nil {
		return cataloguepage.Result[ports.MilestoneMappingCatalogueRow]{}, fmt.Errorf("list milestone mappings: %w", err)
	}
	return page, nil
}

// ListTriageRules 上列分诊规则版本连同整版条目（`PAR-VIS-05`），次序同 ListMilestoneMappings。
func (catalogue *OperationsCatalogue) ListTriageRules(
	ctx context.Context,
	tenant domain.TenantID,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.TriageRuleCatalogueRow], error) {
	const source = "visibility_exception.triage_rule_version AS version"
	page, err := readPage(ctx, catalogue.db, triageRuleCataloguePages, query, tenant, "version.tenant_id = $1", limit,
		pageSources{
			count: source,
			page:  source,
			selection: `version.rule_version, version.effective_from, version.effective_to,
				version.approved_by,
				(SELECT COALESCE(
				            json_agg(
				                json_build_object(
				                    'signalKind', entry.signal_kind,
				                    'confidence', entry.confidence_ref,
				                    'outcome',    entry.outcome,
				                    'team',       COALESCE(entry.responsible_team, '')
				                )
				                ORDER BY entry.signal_kind, entry.confidence_ref
				            ),
				            '[]'::json
				        )
				   FROM visibility_exception.triage_rule_entry AS entry
				  WHERE entry.tenant_id    = version.tenant_id
				    AND entry.rule_version = version.rule_version)`,
		},
		func(rows pgx.Rows) (ports.TriageRuleCatalogueRow, error) {
			var row ports.TriageRuleCatalogueRow
			var effectiveTo *time.Time
			var entriesJSON []byte
			if err := rows.Scan(
				&row.Version, &row.EffectiveFrom, &effectiveTo, &row.ApprovedBy, &entriesJSON,
			); err != nil {
				return ports.TriageRuleCatalogueRow{}, err
			}
			if effectiveTo != nil {
				row.EffectiveTo = *effectiveTo
				row.HasEffectiveTo = true
			}
			if err := json.Unmarshal(entriesJSON, &row.Entries); err != nil {
				return ports.TriageRuleCatalogueRow{}, fmt.Errorf("条目集解码：%w", err)
			}
			return row, nil
		},
		func(row ports.TriageRuleCatalogueRow, _ string) cataloguepage.Position {
			return versionPosition(row.EffectiveFrom, row.Version)
		})
	if err != nil {
		return cataloguepage.Result[ports.TriageRuleCatalogueRow]{}, fmt.Errorf("list triage rules: %w", err)
	}
	return page, nil
}

// ListNotificationPolicies 上列通知策略（`PAR-VIS-07`），按策略引用正序。deadline_after 以 interval
// 的文本词形转写（如 "72:00:00"）——相对量照库的口径交出，不折回 Go Duration（月与
// 日的进位语义在库那套里，折算就是改写）。
func (catalogue *OperationsCatalogue) ListNotificationPolicies(
	ctx context.Context,
	tenant domain.TenantID,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.NotificationPolicyCatalogueRow], error) {
	const source = "visibility_exception.notification_policy AS policy"
	page, err := readPage(ctx, catalogue.db, notificationPolicyCataloguePages, query, tenant, "policy.tenant_id = $1", limit,
		pageSources{
			count: source,
			page:  source,
			selection: `policy.disclosure_policy_ref, policy.channel_ref,
				policy.deadline_after::text, policy.obligation_ref, policy.approved_by`,
		},
		func(rows pgx.Rows) (ports.NotificationPolicyCatalogueRow, error) {
			var row ports.NotificationPolicyCatalogueRow
			err := rows.Scan(&row.Policy, &row.Channel, &row.DeadlineAfter, &row.Obligation, &row.ApprovedBy)
			return row, err
		},
		func(row ports.NotificationPolicyCatalogueRow, _ string) cataloguepage.Position {
			return keyPosition(row.Policy)
		})
	if err != nil {
		return cataloguepage.Result[ports.NotificationPolicyCatalogueRow]{}, fmt.Errorf("list notification policies: %w", err)
	}
	return page, nil
}

// ListClaimEligibilities 上列索赔资格声明连同承担的索赔类型（`PAR-VIS-08` 合同覆盖角），按合同责任范围正序。
func (catalogue *OperationsCatalogue) ListClaimEligibilities(
	ctx context.Context,
	tenant domain.TenantID,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.ClaimEligibilityCatalogueRow], error) {
	const source = "visibility_exception.claim_contract_scope AS declaration"
	page, err := readPage(ctx, catalogue.db, claimEligibilityCataloguePages, query, tenant, "declaration.tenant_id = $1", limit,
		pageSources{
			count: source,
			page:  source,
			selection: `declaration.contract_scope_ref, declaration.customer_ref, declaration.rule_version,
				declaration.approved_by, declaration.registered_at,
				(SELECT COALESCE(json_agg(json_build_object(
				            'version', earlier.rule_version, 'approvedBy', earlier.approved_by,
				            'items', earlier.covered_kinds, 'replacedAt', earlier.replaced_at)
				          ORDER BY earlier.replaced_at DESC, earlier.rule_version), '[]'::json)
				   FROM visibility_exception.claim_contract_scope_earlier AS earlier
				  WHERE earlier.tenant_id          = declaration.tenant_id
				    AND earlier.contract_scope_ref = declaration.contract_scope_ref),
				(SELECT COALESCE(json_agg(kind.claim_kind_ref ORDER BY kind.claim_kind_ref), '[]'::json)
				   FROM visibility_exception.claim_covered_kind AS kind
				  WHERE kind.tenant_id          = declaration.tenant_id
				    AND kind.contract_scope_ref = declaration.contract_scope_ref)`,
		},
		func(rows pgx.Rows) (ports.ClaimEligibilityCatalogueRow, error) {
			var row ports.ClaimEligibilityCatalogueRow
			var kindsJSON, earlierJSON []byte
			var registeredAt *time.Time
			if err := rows.Scan(&row.Contract, &row.Customer, &row.Version, &row.ApprovedBy, &registeredAt, &earlierJSON, &kindsJSON); err != nil {
				return ports.ClaimEligibilityCatalogueRow{}, err
			}
			if registeredAt != nil {
				row.RegisteredAt = *registeredAt
			}
			earlier, err := decodeEarlierVersions(earlierJSON)
			if err != nil {
				return ports.ClaimEligibilityCatalogueRow{}, err
			}
			for _, version := range earlier {
				row.Earlier = append(row.Earlier, ports.ClaimEligibilityEarlierVersion{
					Version: version.Version, ApprovedBy: version.ApprovedBy, CoveredKinds: version.Items, ReplacedAt: version.ReplacedAt,
				})
			}
			if err := json.Unmarshal(kindsJSON, &row.CoveredKinds); err != nil {
				return ports.ClaimEligibilityCatalogueRow{}, fmt.Errorf("覆盖集解码：%w", err)
			}
			return row, nil
		},
		func(row ports.ClaimEligibilityCatalogueRow, _ string) cataloguepage.Position {
			return keyPosition(row.Contract)
		})
	if err != nil {
		return cataloguepage.Result[ports.ClaimEligibilityCatalogueRow]{}, fmt.Errorf("list claim eligibilities: %w", err)
	}
	return page, nil
}

// ListClaimAuthorizations 上列申请人授权目录连同名单（`PAR-VIS-08` 申请人授权角），按客户正序。
// 空名单如实交回空集合——「目录在场、当前不授权任何人」是一次已作出的授权决定
// （0018），不是没登记。
func (catalogue *OperationsCatalogue) ListClaimAuthorizations(
	ctx context.Context,
	tenant domain.TenantID,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.ClaimAuthorizationCatalogueRow], error) {
	const source = "visibility_exception.claim_authorization_catalogue AS catalogue"
	page, err := readPage(ctx, catalogue.db, claimAuthorizationCataloguePages, query, tenant, "catalogue.tenant_id = $1", limit,
		pageSources{
			count: source,
			page:  source,
			selection: `catalogue.customer_ref, catalogue.rule_version, catalogue.approved_by, catalogue.registered_at,
				(SELECT COALESCE(json_agg(json_build_object(
				            'version', earlier.rule_version, 'approvedBy', earlier.approved_by,
				            'items', earlier.applicants, 'replacedAt', earlier.replaced_at)
				          ORDER BY earlier.replaced_at DESC, earlier.rule_version), '[]'::json)
				   FROM visibility_exception.claim_authorization_earlier AS earlier
				  WHERE earlier.tenant_id    = catalogue.tenant_id
				    AND earlier.customer_ref = catalogue.customer_ref),
				(SELECT COALESCE(json_agg(member.applicant_ref ORDER BY member.applicant_ref), '[]'::json)
				   FROM visibility_exception.claim_authorized_applicant AS member
				  WHERE member.tenant_id    = catalogue.tenant_id
				    AND member.customer_ref = catalogue.customer_ref)`,
		},
		func(rows pgx.Rows) (ports.ClaimAuthorizationCatalogueRow, error) {
			var row ports.ClaimAuthorizationCatalogueRow
			var applicantsJSON, earlierJSON []byte
			var registeredAt *time.Time
			if err := rows.Scan(&row.Customer, &row.Version, &row.ApprovedBy, &registeredAt, &earlierJSON, &applicantsJSON); err != nil {
				return ports.ClaimAuthorizationCatalogueRow{}, err
			}
			if registeredAt != nil {
				row.RegisteredAt = *registeredAt
			}
			earlier, err := decodeEarlierVersions(earlierJSON)
			if err != nil {
				return ports.ClaimAuthorizationCatalogueRow{}, err
			}
			for _, version := range earlier {
				row.Earlier = append(row.Earlier, ports.ClaimAuthorizationEarlierVersion{
					Version: version.Version, ApprovedBy: version.ApprovedBy, Applicants: version.Items, ReplacedAt: version.ReplacedAt,
				})
			}
			if err := json.Unmarshal(applicantsJSON, &row.Applicants); err != nil {
				return ports.ClaimAuthorizationCatalogueRow{}, fmt.Errorf("名单解码：%w", err)
			}
			return row, nil
		},
		func(row ports.ClaimAuthorizationCatalogueRow, _ string) cataloguepage.Position {
			return keyPosition(row.Customer)
		})
	if err != nil {
		return cataloguepage.Result[ports.ClaimAuthorizationCatalogueRow]{}, fmt.Errorf("list claim authorizations: %w", err)
	}
	return page, nil
}

// earlierVersionDocument 是两本索赔前置册的历史版在 json_agg 里的临时词形；items 是可赔类型或代提名单。
type earlierVersionDocument struct {
	Version    string    `json:"version"`
	ApprovedBy string    `json:"approvedBy"`
	Items      []string  `json:"items"`
	ReplacedAt time.Time `json:"replacedAt"`
}

func decodeEarlierVersions(raw []byte) ([]earlierVersionDocument, error) {
	var versions []earlierVersionDocument
	if err := json.Unmarshal(raw, &versions); err != nil {
		return nil, fmt.Errorf("历史版解码：%w", err)
	}
	return versions, nil
}

// disclosureCellDocument 是披露条目一维在 json_agg 里的临时词形。content 用指针收
// NULL：非展示维的内容列是 NULL（0012 的 shape 约束），译回空串——空串在读口不歧义，
// 端口注释记明「Content 只在 SHOWN 时非空」。
type disclosureCellDocument struct {
	State   string  `json:"state"`
	Content *string `json:"content"`
}

func (document disclosureCellDocument) cell() ports.DisclosureDimensionCell {
	cell := ports.DisclosureDimensionCell{State: document.State}
	if document.Content != nil {
		cell.Content = *document.Content
	}
	return cell
}

type disclosureEntryDocument struct {
	Customer   string                 `json:"customer"`
	Milestones disclosureCellDocument `json:"milestones"`
	ETA        disclosureCellDocument `json:"eta"`
	Final      disclosureCellDocument `json:"final"`
	Note       disclosureCellDocument `json:"note"`
}

// ListDisclosurePolicies 上列披露策略版本连同整版条目（`PAR-VIS-09`），次序同 ListMilestoneMappings。
func (catalogue *OperationsCatalogue) ListDisclosurePolicies(
	ctx context.Context,
	tenant domain.TenantID,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.DisclosurePolicyCatalogueRow], error) {
	const source = "visibility_exception.disclosure_policy_version AS version"
	page, err := readPage(ctx, catalogue.db, disclosurePolicyCataloguePages, query, tenant, "version.tenant_id = $1", limit,
		pageSources{
			count: source,
			page:  source,
			selection: `version.policy_version, version.effective_from, version.effective_to,
				version.approved_by,
				(SELECT COALESCE(
				            json_agg(
				                json_build_object(
				                    'customer', entry.customer_account_ref,
				                    'milestones', json_build_object(
				                        'state', entry.milestones_state, 'content', entry.milestones_content),
				                    'eta', json_build_object(
				                        'state', entry.eta_state, 'content', entry.eta_content),
				                    'final', json_build_object(
				                        'state', entry.final_state, 'content', entry.final_content),
				                    'note', json_build_object(
				                        'state', entry.note_state, 'content', entry.note_content)
				                )
				                ORDER BY entry.customer_account_ref
				            ),
				            '[]'::json
				        )
				   FROM visibility_exception.disclosure_policy_entry AS entry
				  WHERE entry.tenant_id      = version.tenant_id
				    AND entry.policy_version = version.policy_version)`,
		},
		func(rows pgx.Rows) (ports.DisclosurePolicyCatalogueRow, error) {
			var row ports.DisclosurePolicyCatalogueRow
			var effectiveTo *time.Time
			var entriesJSON []byte
			if err := rows.Scan(
				&row.Version, &row.EffectiveFrom, &effectiveTo, &row.ApprovedBy, &entriesJSON,
			); err != nil {
				return ports.DisclosurePolicyCatalogueRow{}, err
			}
			if effectiveTo != nil {
				row.EffectiveTo = *effectiveTo
				row.HasEffectiveTo = true
			}
			var documents []disclosureEntryDocument
			if err := json.Unmarshal(entriesJSON, &documents); err != nil {
				return ports.DisclosurePolicyCatalogueRow{}, fmt.Errorf("条目集解码：%w", err)
			}
			row.Entries = make([]ports.DisclosurePolicyEntryRow, 0, len(documents))
			for _, document := range documents {
				row.Entries = append(row.Entries, ports.DisclosurePolicyEntryRow{
					Customer:   document.Customer,
					Milestones: document.Milestones.cell(),
					ETA:        document.ETA.cell(),
					Final:      document.Final.cell(),
					Note:       document.Note.cell(),
				})
			}
			return row, nil
		},
		func(row ports.DisclosurePolicyCatalogueRow, _ string) cataloguepage.Position {
			return versionPosition(row.EffectiveFrom, row.Version)
		})
	if err != nil {
		return cataloguepage.Result[ports.DisclosurePolicyCatalogueRow]{}, fmt.Errorf("list disclosure policies: %w", err)
	}
	return page, nil
}

// exceptionDisclosureRuleEntryDocument 是异常披露规则条目在 json_agg 里的临时词形。content
// 用指针收 NULL：不披露条目的内容列是 NULL（0023 的成对约束），译回空串——端口注释记明
// 「Content 只在 Disclosable 时非空」。
type exceptionDisclosureRuleEntryDocument struct {
	Customer    string  `json:"customer"`
	SignalKind  string  `json:"signalKind"`
	Confidence  string  `json:"confidence"`
	Disclosable bool    `json:"disclosable"`
	AutoRelease bool    `json:"autoRelease"`
	Content     *string `json:"content"`
}

// ListExceptionDisclosureRules 上列异常披露规则版本连同整版条目（`PAR-VIS-07` 的披露与
// 自动发布范围半边，0023；票 ve-disclosure-policy-view/03）。次序同 ListMilestoneMappings，
// 条目按（客户 + 信号类型 + 可信度）——与登记键同序。
func (catalogue *OperationsCatalogue) ListExceptionDisclosureRules(
	ctx context.Context,
	tenant domain.TenantID,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.ExceptionDisclosureRuleCatalogueRow], error) {
	const source = "visibility_exception.exception_disclosure_rule_version AS version"
	page, err := readPage(ctx, catalogue.db, exceptionDisclosureRuleCataloguePages, query, tenant, "version.tenant_id = $1", limit,
		pageSources{
			count: source,
			page:  source,
			selection: `version.rule_version, version.effective_from, version.effective_to,
				version.approved_by,
				(SELECT COALESCE(
				            json_agg(
				                json_build_object(
				                    'customer',    entry.customer_account_ref,
				                    'signalKind',  entry.signal_kind,
				                    'confidence',  entry.confidence_ref,
				                    'disclosable', entry.disclosable,
				                    'autoRelease', entry.auto_release,
				                    'content',     entry.content_ref
				                )
				                ORDER BY entry.customer_account_ref, entry.signal_kind, entry.confidence_ref
				            ),
				            '[]'::json
				        )
				   FROM visibility_exception.exception_disclosure_rule_entry AS entry
				  WHERE entry.tenant_id    = version.tenant_id
				    AND entry.rule_version = version.rule_version)`,
		},
		func(rows pgx.Rows) (ports.ExceptionDisclosureRuleCatalogueRow, error) {
			var row ports.ExceptionDisclosureRuleCatalogueRow
			var effectiveTo *time.Time
			var entriesJSON []byte
			if err := rows.Scan(
				&row.Version, &row.EffectiveFrom, &effectiveTo, &row.ApprovedBy, &entriesJSON,
			); err != nil {
				return ports.ExceptionDisclosureRuleCatalogueRow{}, err
			}
			if effectiveTo != nil {
				row.EffectiveTo = *effectiveTo
				row.HasEffectiveTo = true
			}
			var documents []exceptionDisclosureRuleEntryDocument
			if err := json.Unmarshal(entriesJSON, &documents); err != nil {
				return ports.ExceptionDisclosureRuleCatalogueRow{}, fmt.Errorf("条目集解码：%w", err)
			}
			row.Entries = make([]ports.ExceptionDisclosureRuleEntryRow, 0, len(documents))
			for _, document := range documents {
				entry := ports.ExceptionDisclosureRuleEntryRow{
					Customer:    document.Customer,
					SignalKind:  document.SignalKind,
					Confidence:  document.Confidence,
					Disclosable: document.Disclosable,
					AutoRelease: document.AutoRelease,
				}
				if document.Content != nil {
					entry.Content = *document.Content
				}
				row.Entries = append(row.Entries, entry)
			}
			return row, nil
		},
		func(row ports.ExceptionDisclosureRuleCatalogueRow, _ string) cataloguepage.Position {
			return versionPosition(row.EffectiveFrom, row.Version)
		})
	if err != nil {
		return cataloguepage.Result[ports.ExceptionDisclosureRuleCatalogueRow]{}, fmt.Errorf("list exception disclosure rules: %w", err)
	}
	return page, nil
}

// ListConflictSignalRules 上列冲突信号规则（`PAR-VIS-04` 事实冲突那一类，0025；票
// ve-disclosure-policy-view/03）。一租户至多一行，仍走同族的租户条件与翻页形状；序取
// 信号类型——单行时序无所谓，写成稳定序是为了这一族对「稳定序」不留例外。
func (catalogue *OperationsCatalogue) ListConflictSignalRules(
	ctx context.Context,
	tenant domain.TenantID,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.ConflictSignalRuleCatalogueRow], error) {
	const source = "visibility_exception.conflict_signal_rule AS rule"
	page, err := readPage(ctx, catalogue.db, conflictSignalRuleCataloguePages, query, tenant, "rule.tenant_id = $1", limit,
		pageSources{
			count: source,
			page:  source,
			selection: `rule.signal_kind, rule.rule_version, rule.confidence_ref, rule.approved_by,
				rule.registered_at`,
		},
		func(rows pgx.Rows) (ports.ConflictSignalRuleCatalogueRow, error) {
			var row ports.ConflictSignalRuleCatalogueRow
			err := rows.Scan(&row.SignalKind, &row.Version, &row.Confidence, &row.ApprovedBy, &row.RegisteredAt)
			return row, err
		},
		func(row ports.ConflictSignalRuleCatalogueRow, _ string) cataloguepage.Position {
			return keyPosition(row.SignalKind)
		})
	if err != nil {
		return cataloguepage.Result[ports.ConflictSignalRuleCatalogueRow]{}, fmt.Errorf("list conflict signal rules: %w", err)
	}
	return page, nil
}

// ListDepartureGateSignalRules 上列出发门禁阻断信号规则（0027）。一租户至多一行，读法同 ListConflictSignalRules。
func (catalogue *OperationsCatalogue) ListDepartureGateSignalRules(
	ctx context.Context,
	tenant domain.TenantID,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.DepartureGateSignalRuleCatalogueRow], error) {
	const source = "visibility_exception.departure_gate_signal_rule AS rule"
	page, err := readPage(ctx, catalogue.db, departureGateSignalRuleCataloguePages, query, tenant, "rule.tenant_id = $1", limit,
		pageSources{
			count: source,
			page:  source,
			selection: `rule.signal_kind, rule.rule_version, rule.confidence_ref, rule.approved_by,
				rule.registered_at`,
		},
		func(rows pgx.Rows) (ports.DepartureGateSignalRuleCatalogueRow, error) {
			var row ports.DepartureGateSignalRuleCatalogueRow
			err := rows.Scan(&row.SignalKind, &row.Version, &row.Confidence, &row.ApprovedBy, &row.RegisteredAt)
			return row, err
		},
		func(row ports.DepartureGateSignalRuleCatalogueRow, _ string) cataloguepage.Position {
			return keyPosition(row.SignalKind)
		})
	if err != nil {
		return cataloguepage.Result[ports.DepartureGateSignalRuleCatalogueRow]{}, fmt.Errorf("list departure gate signal rules: %w", err)
	}
	return page, nil
}
