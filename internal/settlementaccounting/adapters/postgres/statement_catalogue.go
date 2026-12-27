package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// StatementCatalogue 实现 ports.StatementCatalogueRead：已发布对账单册与供应商账单
// 接收册的列表读面（ADR-0077，票 admin-skeleton-closure-batch/04）。读的就是 0002 与
// 0007 的本表；供应商账单详情与审核应付册（0016）也挂在它上面，见 supplier_bill_catalogue.go。
//
// 对账单一行**一条语句取回**单面、异议与后续纳入（同一快照，理由同 ChargeCatalogue）。
// 异议与纳入各走一个相关子查询 json_agg，各聚各的，不互相做笛卡尔积。
//
// 费用行与调整行只取长度不取内容：明细属详情面，目录行要的是「有几行」与「一行都
// 没有」分得开。长度在库内用 jsonb_array_length 求，不把整列 jsonb 搬到进程里再数
// ——搬回来的那一份除了被数一次没有别的用处。
//
// 各册按 ports 上各自的声明取页：总数另数一句，与取页不在同一快照里，是此刻的大概；一行的
// 各格仍在一条语句里。
type StatementCatalogue struct {
	db *bentopg.DB
}

func NewStatementCatalogue(db *bentopg.DB) (*StatementCatalogue, error) {
	if db == nil {
		return nil, fmt.Errorf("settlement accounting postgres: db is nil")
	}
	return &StatementCatalogue{db: db}, nil
}

var (
	_ ports.StatementCatalogueRead = (*StatementCatalogue)(nil)
	_ ports.DisputedStatementRead  = (*StatementCatalogue)(nil)
	_ ports.StatementLineRead      = (*StatementCatalogue)(nil)
)

// statementDisputeDocument 与 subsequentInclusionDocument 是两个聚合的临时词形。
// 裁定三件与纳入的调整回指在库上可空，词形跟着留指针格——把它们折成空串会在解码
// 这一层就把「未裁定」与「裁定为空串」混掉，而库上的非空白门只管非 NULL 的那一侧。
type statementDisputeDocument struct {
	Dispute        string     `json:"dispute"`
	DocumentNumber *string    `json:"documentNumber"`
	NumberAbsence  *string    `json:"documentNumberAbsence"`
	Charge         string     `json:"charge"`
	DisputedMinor  int64      `json:"disputedMinor"`
	Reason         string     `json:"reason"`
	OpenedAt       time.Time  `json:"openedAt"`
	Resolution     *string    `json:"resolution"`
	ResolutionRef  *string    `json:"resolutionRef"`
	ResolvedAt     *time.Time `json:"resolvedAt"`
}

type subsequentInclusionDocument struct {
	Inclusion        string    `json:"inclusion"`
	Kind             string    `json:"kind"`
	OriginalPeriod   string    `json:"originalPeriod"`
	SubsequentPeriod string    `json:"subsequentPeriod"`
	Charge           string    `json:"charge"`
	Adjustment       *string   `json:"adjustment"`
	IncludedAt       time.Time `json:"includedAt"`
}

// customerStatementColumns 是对账单册一行的列：单面、三个行数、发布与作废留痕、异议集与后续纳入集。对账单册与
// 挂着未了结争议的单两口同列同解码，同一张单两口读出来必须一样。
var customerStatementColumns = `s.statement_number, s.account_id, account.legal_entity_id, account.counterparty_id,
		        s.period_ref, s.currency, s.total_minor, COALESCE(received.received_minor, 0),
		        jsonb_array_length(s.lines)::bigint,
		        jsonb_array_length(s.adjustment_lines)::bigint,
		        jsonb_array_length(s.compensation_lines)::bigint,
		        s.published_at, s.void_basis, s.voided_at,
		        (SELECT COALESCE(
		                    json_agg(
		                        json_build_object(
		                            'dispute',       d.dispute_id,
		                            'documentNumber', d.document_number,
		                            'documentNumberAbsence', d.document_number_absence,
		                            'charge',        d.charge_id,
		                            'disputedMinor', d.disputed_minor,
		                            'reason',        d.reason_ref,
		                            'openedAt',      d.opened_at,
		                            'resolution',    d.resolution,
		                            'resolutionRef', d.resolution_ref,
		                            'resolvedAt',    d.resolved_at
		                        )
		                        ORDER BY d.dispute_id
		                    ),
		                    '[]'::json
		                )
		           FROM settlement_accounting.statement_dispute AS d
		          WHERE d.tenant_id = s.tenant_id
		            AND d.statement_number = s.statement_number),
		        (SELECT COALESCE(
		                    json_agg(
		                        json_build_object(
		                            'inclusion',        i.inclusion_id,
		                            'kind',             i.kind,
		                            'originalPeriod',   i.original_period,
		                            'subsequentPeriod', i.subsequent_period,
		                            'charge',           i.charge_id,
		                            'adjustment',       i.adjustment_id,
		                            'includedAt',       i.included_at
		                        )
		                        ORDER BY i.inclusion_id
		                    ),
		                    '[]'::json
		                )
		           FROM settlement_accounting.subsequent_inclusion AS i
		          WHERE i.tenant_id = s.tenant_id
		            AND i.statement_number = s.statement_number
		            AND i.withdrawn_at IS NULL), ` + customerStatementProgress

// statementDisputeNumbers 是单上各项争议的争议号连成的一格，只供 q 检索：客户报来的常是争议号，争议挂在单上、不另成一册。
// 以换行相隔，检索词里没有换行就不会跨两个号命中；单上没有争议、或争议都没有号时为 NULL，这一格不命中。
const statementDisputeNumbers = `(SELECT string_agg(d.document_number, E'\n')
		   FROM settlement_accounting.statement_dispute AS d
		  WHERE d.tenant_id = s.tenant_id
		    AND d.statement_number = s.statement_number)`

// customerStatementProgress 判一张单走到哪（ports.CustomerStatementProgress）。争议的判据与 disputedCustomerStatementCondition 同一条。
var customerStatementProgress = `(CASE
	WHEN EXISTS (
	        SELECT 1 FROM settlement_accounting.statement_dispute AS o
	         WHERE o.tenant_id = s.tenant_id AND o.statement_number = s.statement_number
	           AND (o.resolved_at IS NULL OR o.resolution NOT IN ('` + strings.Join(finalDisputeResolutions, `', '`) + `'))) THEN 'DISPUTED'
	WHEN s.voided_at IS NOT NULL THEN 'VOIDED'
	WHEN s.total_minor = COALESCE(received.received_minor, 0) THEN 'SETTLED'
	ELSE 'OUTSTANDING' END)`

// customerStatementParcels 是单上各行费用所属的包裹，照形成它们的计价请求（同 customerChargeParcels），赔付行照它赔的那一件。请求按
// 行上那一笔费用逐笔取：把行与请求册连接起来取，规划器会把摊开的行数高估，每张单都从头扫一遍请求册，几千张单就要几十秒。
const customerStatementParcels = `ARRAY(
	SELECT unnest(ARRAY(
	           SELECT r.parcel_id
	             FROM settlement_accounting.sell_request_charge AS formed
	             JOIN settlement_accounting.sell_evaluation_request AS r USING (tenant_id, request_id)
	            WHERE formed.tenant_id = s.tenant_id AND formed.charge_id = line->>'charge'
	           UNION ALL
	           SELECT unnest(r.member_ids)
	             FROM settlement_accounting.shipment_sell_request_charge AS formed
	             JOIN settlement_accounting.shipment_sell_evaluation_request AS r USING (tenant_id, request_id)
	            WHERE formed.tenant_id = s.tenant_id AND formed.charge_id = line->>'charge'))
	  FROM jsonb_array_elements(s.lines || s.adjustment_lines) AS line
	UNION
	SELECT line->>'parcel' FROM jsonb_array_elements(s.compensation_lines) AS line)`

// customerStatementPageColumns 是对账单册与挂着未了结争议的单两册共用的落列：两册同列同解码，次序、状态维与 q 也同一份。
//
// voided 落在作废时刻在场的文本形上（'true' / 'false'，与词表同词）。作废两格同生同灭（约束 customer_statement_void_trace_coherent），
// 只看时刻一列，与答复里 voided 读的是同一格。不建索引：这一维只在本租户的行上再滤一遍。
var customerStatementPageColumns = cataloguepage.Columns{
	Sorts:    map[string]string{"statementNumber": "s.statement_number", "publishedAt": "s.published_at"},
	Identity: []string{"s.statement_number"},
	Filters: map[string]string{
		"voided":   "(s.voided_at IS NOT NULL)::text",
		"settled":  "(s.voided_at IS NOT NULL OR s.total_minor = COALESCE(received.received_minor, 0))::text",
		"progress": customerStatementProgress, "customer": "account.counterparty_id", "account": "s.account_id",
		"statement": "s.statement_number", "parcel": customerStatementParcels,
	},
	MultiValued: []string{"parcel"},
	KeywordOr:   "parcel",
	Keyword:     []string{"s.statement_number", "s.account_id", "s.period_ref", statementDisputeNumbers},
}

var (
	customerStatementPages         = ports.CustomerStatementPages.MustBind(customerStatementPageColumns)
	disputedCustomerStatementPages = ports.DisputedCustomerStatementPages.MustBind(customerStatementPageColumns)
)

// customerStatementTable 是对账单连同它的结算账户与已收净额。已收按单聚成一份再连上：逐张各查一遍时，筛「还没结清的」要把全部核销
// 按单数扫那么多遍。目标种类写在 FILTER 里而不写在 WHERE 里：写在 WHERE 里时库估这一份只有一行，几万张单就逐张比过去。方向的取法同 CustomerDirectionNets 的 W。
const customerStatementTable = `settlement_accounting.customer_statement AS s
		   LEFT JOIN settlement_accounting.settlement_account AS account
		     ON account.tenant_id = s.tenant_id AND account.account_id = s.account_id
		   LEFT JOIN (
		        SELECT elem->>'target' AS statement_number,
		               (SUM(CASE elem->>'direction'
		                       WHEN 'DEBIT' THEN (elem->>'amountMinor')::bigint
		                       WHEN 'CREDIT' THEN -(elem->>'amountMinor')::bigint
		                       ELSE 0
		                   END) FILTER (WHERE elem->>'targetKind' = 'STATEMENT'))::bigint AS received_minor
		          FROM settlement_accounting.settlement_application AS app
		         CROSS JOIN LATERAL jsonb_array_elements(app.allocations) AS elem
		         WHERE app.tenant_id = $1
		           AND app.reversal_basis IS NULL
		         GROUP BY elem->>'target'
		       ) AS received ON received.statement_number = s.statement_number`

// customerStatementPosition 给出对账单一行的位置，两册共用。
func customerStatementPosition(row ports.CustomerStatementCatalogueRow, sortField string) cataloguepage.Position {
	position := cataloguepage.Position{Value: row.StatementNumber, Identity: []string{row.StatementNumber}}
	if sortField == "publishedAt" {
		position.Value = cataloguepage.FormatInstant(row.PublishedAt)
	}
	return position
}

func (catalogue *StatementCatalogue) ListCustomerStatements(
	ctx context.Context,
	tenant domain.TenantID,
	visible domain.CustomerVisibility,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.CustomerStatementCatalogueRow], error) {
	fail := func(err error) (cataloguepage.Result[ports.CustomerStatementCatalogueRow], error) {
		return cataloguepage.Result[ports.CustomerStatementCatalogueRow]{}, fmt.Errorf("list customer statements: %w", err)
	}
	if limit < 1 {
		return fail(fmt.Errorf("limit must be positive, got %d", limit))
	}
	base, args := cutToVisible("s.tenant_id = $1", []any{tenant.String()}, visible, visibleStatementCondition)
	plan, err := customerStatementPages.Plan(query, base, args, limit)
	if err != nil {
		return fail(err)
	}
	querier, err := catalogue.db.ReadExecutor(ctx)
	if err != nil {
		return fail(err)
	}
	var total int64
	if err := querier.QueryRow(ctx, plan.CountSQL(customerStatementTable), plan.Args...).Scan(&total); err != nil {
		return fail(fmt.Errorf("count: %w", err))
	}
	rows, err := querier.Query(ctx, plan.PageSQL(customerStatementColumns, customerStatementTable), plan.PageArgs...)
	if err != nil {
		return fail(err)
	}
	defer rows.Close()

	entries := make([]ports.CustomerStatementCatalogueRow, 0, limit)
	for rows.Next() {
		row, err := scanCustomerStatement(rows.Scan)
		if err != nil {
			return fail(err)
		}
		entries = append(entries, row)
	}
	if err := rows.Err(); err != nil {
		return fail(err)
	}
	page, err := cataloguepage.Finish(query, entries, limit, total, customerStatementPosition)
	if err != nil {
		return fail(err)
	}
	if page.Facets, err = countFacets(ctx, querier, customerStatementPages, query, base, args, customerStatementTable); err != nil {
		return fail(err)
	}
	return page, nil
}

// disputedCustomerStatementCondition 是「挂着未了结争议」的那条固定条件：至少一项争议没有终局结果（$2 是终局结果的词）。
const disputedCustomerStatementCondition = `s.tenant_id = $1
		    AND EXISTS (
		        SELECT 1
		          FROM settlement_accounting.statement_dispute AS o
		         WHERE o.tenant_id = s.tenant_id
		           AND o.statement_number = s.statement_number
		           AND (o.resolved_at IS NULL OR o.resolution <> ALL($2)))`

// ListDisputedCustomerStatements 上列至少挂着一项没有终局结果的争议的对账单的一页（见 ports.DisputedCustomerStatements）。
// 张数是整个待对账队列的积压数，不随 q 与筛选维变（票 catalogue-read-pagination-rollout spec「已带计数与 truncated 的待办队列
// 保留这两格」）：本次没有任何条件时它就是 total，不多数一次；带了 q 或筛选维时另数一次只带固定条件的。几句不在同一快照里，张数与清单是此刻的大概；一张都没有时张数如实是 0。
func (catalogue *StatementCatalogue) ListDisputedCustomerStatements(
	ctx context.Context,
	tenant domain.TenantID,
	visible domain.CustomerVisibility,
	limit int,
	query cataloguepage.Query,
) (ports.DisputedCustomerStatements, error) {
	fail := func(err error) (ports.DisputedCustomerStatements, error) {
		return ports.DisputedCustomerStatements{}, fmt.Errorf("list disputed customer statements: %w", err)
	}
	if limit < 1 {
		return fail(fmt.Errorf("limit must be positive, got %d", limit))
	}
	condition, conditionArgs := cutToVisible(disputedCustomerStatementCondition, []any{tenant.String(), finalDisputeResolutions}, visible, visibleStatementCondition)
	plan, err := disputedCustomerStatementPages.Plan(query, condition, conditionArgs, limit)
	if err != nil {
		return fail(err)
	}
	querier, err := catalogue.db.ReadExecutor(ctx)
	if err != nil {
		return fail(err)
	}
	var total int64
	if err := querier.QueryRow(ctx, plan.CountSQL(customerStatementTable), plan.Args...).Scan(&total); err != nil {
		return fail(fmt.Errorf("count: %w", err))
	}
	backlog := total
	if query.Keyword != "" || len(query.Filters) > 0 {
		if err := querier.QueryRow(ctx,
			"SELECT count(*) FROM "+customerStatementTable+" WHERE "+condition,
			conditionArgs...).Scan(&backlog); err != nil {
			return fail(fmt.Errorf("count backlog: %w", err))
		}
	}
	rows, err := querier.Query(ctx, plan.PageSQL(customerStatementColumns, customerStatementTable), plan.PageArgs...)
	if err != nil {
		return fail(err)
	}
	defer rows.Close()

	entries := make([]ports.CustomerStatementCatalogueRow, 0, limit)
	for rows.Next() {
		row, err := scanCustomerStatement(rows.Scan)
		if err != nil {
			return fail(err)
		}
		entries = append(entries, row)
	}
	if err := rows.Err(); err != nil {
		return fail(err)
	}
	page, err := cataloguepage.Finish(query, entries, limit, total, customerStatementPosition)
	if err != nil {
		return fail(err)
	}
	return ports.DisputedCustomerStatements{
		Count:      int(backlog),
		Next:       page.Next,
		Total:      page.Total,
		Statements: page.Rows,
	}, nil
}

// scanCustomerStatement 按 customerStatementColumns 的列序解一行。
func scanCustomerStatement(scan func(dest ...any) error) (ports.CustomerStatementCatalogueRow, error) {
	var (
		row            ports.CustomerStatementCatalogueRow
		legalEntity    *string
		counterparty   *string
		publishedAt    time.Time
		voidBasis      *string
		voidedAt       *time.Time
		disputesJSON   []byte
		inclusionsJSON []byte
	)
	if err := scan(
		&row.StatementNumber, &row.Account, &legalEntity, &counterparty,
		&row.Period, &row.Currency, &row.TotalMinor, &row.ReceivedMinor,
		&row.LineCount, &row.AdjustmentCount, &row.CompensationCount,
		&publishedAt, &voidBasis, &voidedAt,
		&disputesJSON, &inclusionsJSON, &row.Progress,
	); err != nil {
		return ports.CustomerStatementCatalogueRow{}, err
	}
	row.LegalEntity, row.Counterparty = catalogueText(legalEntity), catalogueText(counterparty)
	row.PublishedAt = publishedAt.UTC()
	row.VoidBasis = catalogueText(voidBasis)
	row.VoidedAt = catalogueInstant(voidedAt)

	var disputeDocuments []statementDisputeDocument
	if err := json.Unmarshal(disputesJSON, &disputeDocuments); err != nil {
		return ports.CustomerStatementCatalogueRow{}, fmt.Errorf("异议集解码：%w", err)
	}
	disputes := make([]ports.StatementDisputeEntry, 0, len(disputeDocuments))
	for _, document := range disputeDocuments {
		numbering, err := numberingFrom(document.DocumentNumber, document.NumberAbsence)
		if err != nil {
			return ports.CustomerStatementCatalogueRow{}, fmt.Errorf("异议 %s 的争议号：%w", document.Dispute, err)
		}
		number, absence := numbering.Words()
		disputes = append(disputes, ports.StatementDisputeEntry{
			Dispute:               document.Dispute,
			DocumentNumber:        number,
			DocumentNumberAbsence: absence,
			Charge:                document.Charge,
			DisputedMinor:         document.DisputedMinor,
			Reason:                document.Reason,
			OpenedAt:              document.OpenedAt.UTC(),
			Resolution:            catalogueText(document.Resolution),
			ResolutionRef:         catalogueText(document.ResolutionRef),
			ResolvedAt:            catalogueInstant(document.ResolvedAt),
		})
	}
	row.Disputes = disputes

	var inclusionDocuments []subsequentInclusionDocument
	if err := json.Unmarshal(inclusionsJSON, &inclusionDocuments); err != nil {
		return ports.CustomerStatementCatalogueRow{}, fmt.Errorf("后续纳入集解码：%w", err)
	}
	inclusions := make([]ports.SubsequentInclusionEntry, 0, len(inclusionDocuments))
	for _, document := range inclusionDocuments {
		inclusions = append(inclusions, ports.SubsequentInclusionEntry{
			Inclusion:        document.Inclusion,
			Kind:             document.Kind,
			OriginalPeriod:   document.OriginalPeriod,
			SubsequentPeriod: document.SubsequentPeriod,
			Charge:           document.Charge,
			Adjustment:       catalogueText(document.Adjustment),
			IncludedAt:       document.IncludedAt.UTC(),
		})
	}
	row.SubsequentInclusions = inclusions
	return row, nil
}

// supplierBillReceptionPages 把账单接收册的声明落到列上，列名都是 supplierBillReceptionTable 导出的。
var supplierBillReceptionPages = ports.SupplierBillReceptionPages.MustBind(cataloguepage.Columns{
	Sorts:    map[string]string{"receivedAt": "r.received_at", "period": "r.period_ref"},
	Identity: []string{"r.claim_id", "r.claim_version"},
	Filters:  map[string]string{"progress": supplierBillProgress, "waitsFor": supplierBillWaitsFor, "suppliers": "r.supplier_ref", "parcel": supplierBillParcels},
	// 按行上那一笔成本逐笔取包裹，理由同 customerStatementParcels。
	MultiValued: []string{"parcel", "waitsFor"},
	KeywordOr:   "parcel",
	Keyword:     []string{"r.claim_id", "r.bill_number", "r.supplier_ref", "r.period_ref", "r.legal_entity"},
})

// supplierBillReceptionTable 是账单接收册的取数来源：接收行连同账单号册上的号与分配方，收到时刻经迁移 0056 的取值函数导出成
// 一列，再带上此刻审核授权册上登的审核人、升级审批人与这种币的越权升级上限。读面调的必须就是那个函数而不是展开写的同义表达式：函数标了 IMMUTABLE、体内的文本转时刻却
// 不是，规划器因此不内联它，只有调同一个函数，那条表达式索引才认得出来。
const supplierBillReceptionTable = `(
		SELECT b.tenant_id, b.claim_id, b.claim_version, b.supplier_ref, b.legal_entity, b.period_ref, b.currency,
		       b.claim, b.matches, b.audit_authority_configured, b.operation_evidence, b.recorded_at,
		       settlement_accounting.supplier_bill_received_at(b.claim) AS received_at,
		       n.bill_number, n.supplier_ref AS bill_supplier_ref, a.auditor_id AS auditor, a.escalation_approver_id AS approver,
		       e.ceiling_minor
		  FROM settlement_accounting.supplier_bill_reception AS b
		  LEFT JOIN settlement_accounting.supplier_bill_number AS n
		    ON n.tenant_id = b.tenant_id AND n.claim_id = b.claim_id
		  LEFT JOIN settlement_accounting.supplier_audit_authority_current AS a
		    ON a.tenant_id = b.tenant_id AND a.supplier_id = b.supplier_ref AND a.legal_entity_id = b.legal_entity
		  LEFT JOIN settlement_accounting.audit_escalation_ceiling_current AS e
		    ON e.tenant_id = b.tenant_id AND e.supplier_id = b.supplier_ref AND e.legal_entity_id = b.legal_entity AND e.currency = b.currency
	) AS r`

// supplierBillReceptionCondition 是读面的固定条件：租户与 ports.SupplierBillReceptionFilter 的三维（$2 主张身份、$3 供应商、
// $4 账单号，空串即不筛）。按账单号检索时，供应商比的是号册上的分配方（$3 对 bill_supplier_ref）：号是那家供应商分配的；
// 存量里各版本供应商不一的主张，按接收行的供应商比就会让另一家的检索命中这个号。
const supplierBillReceptionCondition = `r.tenant_id = $1
		    AND ($2::text = '' OR r.claim_id = $2)
		    AND ($3::text = '' OR ($4::text = '' AND r.supplier_ref = $3) OR ($4::text <> '' AND r.bill_supplier_ref = $3))
		    AND ($4::text = '' OR r.bill_number = $4)`

// 一版账单各行上的审核决定按结果分开的三个和，求法与 domain.TallyLineDecisions 一致：仍在争议中 = 直接给的争议之和减去全部再审
// 之和；还没有结果 = 逐行主张金额减去直接给的各段之和、不小于零。结果的字面取自领域。
var (
	supplierBillDecisions = `FROM settlement_accounting.supplier_bill_audit_decision AS d
		         WHERE d.tenant_id = r.tenant_id
		           AND d.claim_id = r.claim_id
		           AND d.line_ref IN (SELECT l ->> 'line' FROM jsonb_array_elements(r.claim -> 'lines') AS l)`
	supplierBillRejected = `(SELECT COALESCE(sum(d.range_to_minor - d.range_from_minor), 0)::bigint
		          ` + supplierBillDecisions + ` AND d.verdict = '` + domain.AuditRejected.String() + `')`
	supplierBillOpenDispute = `(SELECT GREATEST(
		                   COALESCE(sum(d.range_to_minor - d.range_from_minor)
		                            FILTER (WHERE d.verdict = '` + domain.AuditDisputed.String() + `' AND d.resolves_decision IS NULL), 0)
		                 - COALESCE(sum(d.range_to_minor - d.range_from_minor)
		                            FILTER (WHERE d.resolves_decision IS NOT NULL), 0),
		                 0)::bigint
		          ` + supplierBillDecisions + `)`
)

const supplierBillUndecided = `(SELECT COALESCE(sum(GREATEST((l ->> 'claimed_minor')::bigint - COALESCE((
		                    SELECT sum(d.range_to_minor - d.range_from_minor)
		                      FROM settlement_accounting.supplier_bill_audit_decision AS d
		                     WHERE d.tenant_id = r.tenant_id
		                       AND d.claim_id = r.claim_id
		                       AND d.line_ref = l ->> 'line'
		                       AND d.resolves_decision IS NULL), 0), 0)), 0)::bigint
		           FROM jsonb_array_elements(r.claim -> 'lines') AS l)`

// supplierBillProgress 判一版账单走到哪（ports.SupplierBillProgress）。登的是不是操作者，同 domain.AuditorReference.IsOperator：最后一个
// 井号前后都不空。
var supplierBillProgress = `(CASE
	WHEN ` + laterBillVersion("r") + ` THEN 'REPLACED'
	WHEN ` + supplierBillUndecided + ` > 0 THEN CASE WHEN r.auditor ~ '^.+#[^#]+$' THEN 'AWAITING_AUDIT' ELSE 'NO_AUDITOR' END
	WHEN ` + supplierBillOpenDispute + ` > 0 THEN 'DISPUTED'
	ELSE 'AUDITED' END)`

// supplierBillWaitsFor 答一版账单此刻等谁定（ports.SupplierBillReceptionCatalogueRow.WaitsFor）：要审的看还没有结果的各行，要再审的看还有
// 争议没解的各行，超过越权升级上限的归升级审批人、没登就仍归审核人，其余归审核人。一行的已匹配金额同 domain.MatchedAmountFor。
var supplierBillWaitsFor = `(CASE WHEN ` + supplierBillProgress + ` IN ('AWAITING_AUDIT', 'DISPUTED') AND r.auditor IS NOT NULL THEN ARRAY(
	SELECT DISTINCT CASE WHEN waiting.matched_minor > r.ceiling_minor THEN COALESCE(r.approver, r.auditor) ELSE r.auditor END
	  FROM (SELECT line.claimed_minor - COALESCE(decided.direct_minor, 0) AS undecided_minor,
	               COALESCE(decided.disputed_minor, 0) - COALESCE(decided.resolved_minor, 0) AS disputed_minor,
	               max(line.claimed_minor - COALESCE(decided.direct_minor, 0)) OVER () AS most_undecided_minor,
	               CASE match ->> 'classification'
	                    WHEN '` + domain.LineMatched.String() + `' THEN line.claimed_minor
	                    WHEN '` + domain.QuantityVariance.String() + `' THEN LEAST(line.claimed_minor, (match ->> 'expected_minor')::bigint)
	                    WHEN '` + domain.PriceVariance.String() + `' THEN LEAST(line.claimed_minor, (match ->> 'expected_minor')::bigint)
	                    ELSE 0 END AS matched_minor
	          FROM (SELECT l ->> 'line' AS line, (l ->> 'claimed_minor')::bigint AS claimed_minor
	                  FROM jsonb_array_elements(r.claim -> 'lines') AS l) AS line
	          LEFT JOIN jsonb_array_elements(r.matches) AS match ON match ->> 'line' = line.line
	          LEFT JOIN (SELECT d.line_ref,
	                            sum(d.range_to_minor - d.range_from_minor) FILTER (WHERE d.resolves_decision IS NULL) AS direct_minor,
	                            sum(d.range_to_minor - d.range_from_minor)
	                                FILTER (WHERE d.resolves_decision IS NULL AND d.verdict = '` + domain.AuditDisputed.String() + `') AS disputed_minor,
	                            sum(d.range_to_minor - d.range_from_minor) FILTER (WHERE d.resolves_decision IS NOT NULL) AS resolved_minor
	                       FROM settlement_accounting.supplier_bill_audit_decision AS d
	                      WHERE d.tenant_id = r.tenant_id AND d.claim_id = r.claim_id
	                      GROUP BY d.line_ref) AS decided ON decided.line_ref = line.line) AS waiting
	 WHERE CASE WHEN waiting.most_undecided_minor > 0 THEN waiting.undecided_minor > 0 ELSE waiting.disputed_minor > 0 END
	 ORDER BY 1) ELSE ARRAY[]::text[] END)`

var supplierBillParcels = `ARRAY(SELECT unnest(` + costParcels("r.tenant_id", "match->>'expected'") + `)
	  FROM jsonb_array_elements(r.matches) AS match)`

// supplierBillReceptionSelection 与 supplierBillReceptionLaterals 是取页那一句的列与来源。
var (
	supplierBillReceptionSelection = `r.claim_id, r.claim_version, r.supplier_ref, r.legal_entity, r.period_ref, r.currency,
		        jsonb_array_length(r.claim -> 'lines')::bigint,
		        jsonb_array_length(r.matches)::bigint,
		        (SELECT COALESCE(sum((l ->> 'claimed_minor')::bigint), 0)::bigint
		           FROM jsonb_array_elements(r.claim -> 'lines') AS l),
		        (SELECT COALESCE(jsonb_object_agg(c.classification, c.lines), '{}'::jsonb)
		           FROM (SELECT m ->> 'classification' AS classification, count(*)::bigint AS lines
		                   FROM jsonb_array_elements(r.matches) AS m
		                  GROUP BY 1) AS c),
		        payables.lines, payables.minor,
		        ` + supplierBillRejected + `, ` + supplierBillOpenDispute + `, ` + supplierBillUndecided + `,
		        r.bill_number,
		        (SELECT count(*)::bigint
		           FROM jsonb_array_elements(r.matches) AS m
		          WHERE m ->> 'classification' = '` + domain.LineMatched.String() + `'
		            AND NOT EXISTS (
		                SELECT 1
		                  FROM settlement_accounting.audited_payable AS p
		                 WHERE p.tenant_id = r.tenant_id
		                   AND p.claim_id = r.claim_id
		                   AND p.line_ref = m ->> 'line')),
		        r.audit_authority_configured,
		        r.auditor, r.approver, ` + supplierBillWaitsFor + `,
		        ` + supplierBillProgress + `,
		        (SELECT latest.claim_version
		           FROM settlement_accounting.supplier_bill_reception AS latest
		          WHERE latest.tenant_id = r.tenant_id AND latest.claim_id = r.claim_id
		          ORDER BY latest.recorded_at DESC, latest.claim_version DESC
		          LIMIT 1),
		        r.received_at,
		        r.claim ->> 'supplements',
		        r.operation_evidence,
		        r.recorded_at`
	supplierBillReceptionLaterals = supplierBillReceptionTable + `
		  CROSS JOIN LATERAL (
		        SELECT count(DISTINCT p.line_ref)::bigint AS lines, COALESCE(sum(p.amount_minor), 0)::bigint AS minor
		          FROM settlement_accounting.audited_payable AS p
		         WHERE p.tenant_id = r.tenant_id
		           AND p.claim_id = r.claim_id
		           AND p.line_ref IN (SELECT l ->> 'line' FROM jsonb_array_elements(r.claim -> 'lines') AS l)
		       ) AS payables`
)

func (catalogue *StatementCatalogue) ListSupplierBillReceptions(
	ctx context.Context,
	tenant domain.TenantID,
	filter ports.SupplierBillReceptionFilter,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.SupplierBillReceptionCatalogueRow], error) {
	fail := func(err error) (cataloguepage.Result[ports.SupplierBillReceptionCatalogueRow], error) {
		return cataloguepage.Result[ports.SupplierBillReceptionCatalogueRow]{}, fmt.Errorf("list supplier bill receptions: %w", err)
	}
	if limit < 1 {
		return fail(fmt.Errorf("limit must be positive, got %d", limit))
	}
	args := []any{tenant.String(), filter.Claim, filter.Supplier, filter.SupplierBillNumber}
	plan, err := supplierBillReceptionPages.Plan(query, supplierBillReceptionCondition, args, limit)
	if err != nil {
		return fail(err)
	}
	querier, err := catalogue.db.ReadExecutor(ctx)
	if err != nil {
		return fail(err)
	}
	var total int64
	if err := querier.QueryRow(ctx, plan.CountSQL(supplierBillReceptionTable), plan.Args...).Scan(&total); err != nil {
		return fail(fmt.Errorf("count: %w", err))
	}

	// 缺省按到达的业务时刻倒序（同刻按主张身份与版本，同向）：最新收到的账单总在第一页上。按主张身份排，超过一页之后排在
	// 后面的是主张身份靠后的账单，最新收到的那一份可能根本不在第一页上。
	//
	// 审核授权有两样：audit_authority_configured 是接收时写下的快照，auditor 与 approver 是这一刻审核授权册上登的——审核步骤在
	// 审核那一刻读的正是这本册（理由见 ports.SupplierBillReceptionCatalogueRow）。
	//
	// 汇总都在库内一条语句里求（同一快照）：行金额之和与分类计数各展开一次 jsonb；应付只数落在这一版各行上的那几笔——
	// 应付不带主张版本，同一主张的另一版若多出一行，那一行的应付不算进这一版。「已匹配却没有应付」按行逐条看应付在不在，
	// 已匹配那个分类的字面取自领域，不在 SQL 里另写一份。一行可以有几份应付（一段一份，ADR-0357 决定三），应付行数数的是
	// 有应付的行，不是应付的份数。账单号取账单号册，不论哪一版带来。
	rows, err := querier.Query(ctx, plan.PageSQL(supplierBillReceptionSelection, supplierBillReceptionLaterals), plan.PageArgs...)
	if err != nil {
		return fail(err)
	}
	defer rows.Close()

	entries := make([]ports.SupplierBillReceptionCatalogueRow, 0, limit)
	for rows.Next() {
		var (
			row               ports.SupplierBillReceptionCatalogueRow
			classificationsJS []byte
			receivedAt        time.Time
			supplements       *string
			evidence          *string
			billNumber        *string
			auditor, approver *string
			latest            string
			recordedAt        time.Time
		)
		if err := rows.Scan(
			&row.Claim, &row.ClaimVersion, &row.Supplier, &row.LegalEntity,
			&row.Period, &row.Currency,
			&row.LineCount, &row.MatchCount,
			&row.TotalClaimedMinor, &classificationsJS,
			&row.PayableLineCount, &row.PayableMinor,
			&row.RejectedMinor, &row.OpenDisputeMinor, &row.UndecidedMinor, &billNumber,
			&row.MatchedWithoutPayableCount,
			&row.AuditAuthorityConfigured, &auditor, &approver, &row.WaitsFor, &row.Progress, &latest, &receivedAt, &supplements, &evidence, &recordedAt,
		); err != nil {
			return fail(err)
		}
		if err := json.Unmarshal(classificationsJS, &row.ClassificationCounts); err != nil {
			return fail(fmt.Errorf("分类计数解码：%w", err))
		}
		row.ReceivedAt = receivedAt.UTC()
		row.Auditor, row.EscalationApprover, row.AuditAuthorityConfiguredNow = catalogueText(auditor), catalogueText(approver), auditor != nil
		if latest != row.ClaimVersion {
			row.ReplacedBy = latest
		}
		row.SupplierBillNumber = catalogueText(billNumber)
		row.Supplements = catalogueText(supplements)
		row.OperationEvidence = catalogueText(evidence)
		row.RecordedAt = recordedAt.UTC()
		entries = append(entries, row)
	}
	if err := rows.Err(); err != nil {
		return fail(err)
	}
	page, err := cataloguepage.Finish(query, entries, limit, total,
		func(row ports.SupplierBillReceptionCatalogueRow, sortField string) cataloguepage.Position {
			position := cataloguepage.Position{
				Value:    cataloguepage.FormatInstant(row.ReceivedAt),
				Identity: []string{row.Claim, row.ClaimVersion},
			}
			if sortField == "period" {
				position.Value = row.Period
			}
			return position
		})
	if err != nil {
		return fail(err)
	}
	if page.Facets, err = countFacets(ctx, querier, supplierBillReceptionPages, query, supplierBillReceptionCondition, args, supplierBillReceptionTable); err != nil {
		return fail(err)
	}
	return page, nil
}
