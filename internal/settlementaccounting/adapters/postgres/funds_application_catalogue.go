package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// FundsApplicationCatalogue 实现 ports.FundsApplicationCatalogueRead：已采用外部资金
// 事实册的列表读面，映射与核销挂在事实行上（ADR-0077，票
// admin-skeleton-closure-batch/04）。读的是 0004 的映射与核销两表加 0021 的版本子表。
//
// **一事实一行，行上是链头那一版的内容。** 0021 起一事实多版各占一行（票 sa-cc/20），而映射与核销挂
// 在事实身份上，不挂在某一版上——按事实身份关联的聚合若逐版本行各出一遍，两笔求和与两个挂册就会
// 按版本数翻倍；所以事实面只取没有后继的那一版，Version / Corrects / CorrectedAt 三列就是它在链上的
// 位置。前版的内容不在这张列表上：它是历史，按版本读走 AdoptedFundsFactView。
//
// 事实面、两笔核销求和与两个挂册**一条语句取回**：ReadExecutor 不保证两条语句同一
// 快照，分次取会拼出从未同时存在的账面状态——与核销并发登记时尤甚（判据同
// ChargeCatalogue）。求和按事实聚成一份再连上，筛「没分完的」也用它；映射与核销明细各走
// 一个相关子查询 json_agg，各聚各的。按 ports.ExternalFundsFactPages 取页时总数另数
// 一句，与取页不在同一快照里，是此刻的大概。
//
// **已核销与已撤销分两笔求和，不给净额。** 「从未核销过」与「核销过又撤销了」在一个
// 净额上长着同一张脸，而两态的续办相反：前者要人去分配，后者要人去看当初为什么撤。
// 撤销不删历史，那一截金额因此必须仍然看得见。
type FundsApplicationCatalogue struct {
	db *bentopg.DB
}

func NewFundsApplicationCatalogue(db *bentopg.DB) (*FundsApplicationCatalogue, error) {
	if db == nil {
		return nil, fmt.Errorf("settlement accounting postgres: db is nil")
	}
	return &FundsApplicationCatalogue{db: db}, nil
}

var _ ports.FundsApplicationCatalogueRead = (*FundsApplicationCatalogue)(nil)

// fundsMappingDocument 与 settlementApplicationDocument 是两个挂册的临时词形。
// 撤销两件在库上可空，词形留指针格（理由同 statementDisputeDocument）。
type fundsMappingDocument struct {
	Mapping    string    `json:"mapping"`
	TargetKind string    `json:"targetKind"`
	Target     string    `json:"target"`
	Basis      string    `json:"basis"`
	MappedAt   time.Time `json:"mappedAt"`
	Party      *string   `json:"party"`
	Number     *string   `json:"number"`
}

type settlementAllocationDocument struct {
	Mapping     string `json:"mapping"`
	TargetKind  string `json:"targetKind"`
	Target      string `json:"target"`
	Direction   string `json:"direction"`
	AmountMinor int64  `json:"amountMinor"`
}

type settlementApplicationDocument struct {
	Application   string                         `json:"application"`
	AppliedMinor  int64                          `json:"appliedMinor"`
	Basis         string                         `json:"basis"`
	AppliedAt     time.Time                      `json:"appliedAt"`
	Allocations   []settlementAllocationDocument `json:"allocations"`
	ReversalBasis *string                        `json:"reversalBasis"`
	ReversedAt    *time.Time                     `json:"reversedAt"`
}

// externalFundsFactPages 把资金事实册的声明落到列上。固定条件只留链头那一版，总数与取页同一个条件。
var externalFundsFactPages = ports.ExternalFundsFactPages.MustBind(cataloguepage.Columns{
	Sorts:    map[string]string{"fact": "f.fact_id", "occurredAt": "f.occurred_at"},
	Identity: []string{"f.fact_id", "f.version"},
	Filters: map[string]string{
		"kind": "f.kind",
		// 与读面上 applied_minor 同一口径：撤销了的核销不算。
		"applied": `(EXISTS (SELECT 1 FROM settlement_accounting.settlement_application AS live
		                     WHERE live.tenant_id = f.tenant_id AND live.fact_id = f.fact_id AND live.reversed_at IS NULL))::text`,
		"settled": fundsFactSettledSQL + "::text",
	},
	Keyword: []string{"f.fact_id", "f.source_ref", "f.payer_ref"},
})

// fundsFactSettledSQL 见 ports.ExternalFundsFactCatalogueRow.Settled。退给客户的映射到它的应收账户就从那个账户上扣掉了，不再另行核销；
// 供应商退回来的要核到应付上才算完，所以只认账户这一格。
const fundsFactSettledSQL = `(orphaned.fact_id IS NULL
		    AND (f.kind = 'PAYMENT_FAILED'
		        OR f.amount_minor = COALESCE(applied.applied_minor, 0)
		        OR EXISTS (
		            SELECT 1
		              FROM settlement_accounting.funds_mapping AS placed
		             WHERE placed.tenant_id = f.tenant_id
		               AND placed.fact_id = f.fact_id
		               AND (placed.target_kind = 'COLLECTED_PRINCIPAL'
		                    OR (f.kind = 'FUNDS_RETURNED'
		                        AND placed.target_kind = 'ACCOUNT'
		                        AND f.amount_minor > COALESCE(applied.applied_minor, 0)
		                        AND (SELECT COUNT(DISTINCT mapped.account_id) = 1 AND bool_and(mapped.currency = f.currency)
		                               FROM (` + mappingReceivableScopesSQL + `) AS mapped
		                              WHERE mapped.fact_id = f.fact_id))))))`

// mappingPartySQL 与 mappingNumberSQL 交回映射 m 指的那一头是谁、那张单给人看的号。目标标识多半是系统生成的一串，财务认的是往来单位
// 与单据号；应付的供应商只在它那份账单的接收记录上，取法同 auditedPayableSource。
const (
	mappingPartySQL = `CASE m.target_kind
		WHEN 'STATEMENT' THEN (
		    SELECT a.counterparty_id
		      FROM settlement_accounting.customer_statement AS s
		      JOIN settlement_accounting.settlement_account AS a ON a.tenant_id = s.tenant_id AND a.account_id = s.account_id
		     WHERE s.tenant_id = m.tenant_id AND s.statement_number = m.target_ref)
		WHEN 'ACCOUNT' THEN (
		    SELECT a.counterparty_id
		      FROM settlement_accounting.settlement_account AS a
		     WHERE a.tenant_id = m.tenant_id AND a.account_id = m.target_ref)
		WHEN 'PAYABLE' THEN (
		    SELECT b.supplier_ref
		      FROM settlement_accounting.audited_payable AS p
		      JOIN settlement_accounting.supplier_bill_reception AS b ON b.tenant_id = p.tenant_id AND b.claim_id = p.claim_id
		     WHERE p.tenant_id = m.tenant_id AND p.payable_id = m.target_ref
		     ORDER BY b.recorded_at, b.claim_version
		     LIMIT 1)
		WHEN 'CUSTOMER_COMPENSATION' THEN (
		    SELECT a.counterparty_id
		      FROM settlement_accounting.claim_compensation AS c
		      JOIN settlement_accounting.settlement_account AS a ON a.tenant_id = c.tenant_id AND a.account_id = c.account_id
		     WHERE c.tenant_id = m.tenant_id AND c.compensation_id = m.target_ref)
		WHEN 'RECOVERY_ACKNOWLEDGEMENT' THEN (
		    SELECT k.counterparty_ref
		      FROM settlement_accounting.recovery_acknowledgement AS k
		     WHERE k.tenant_id = m.tenant_id AND k.acknowledgement_id = m.target_ref)
	END`
	mappingNumberSQL = `CASE m.target_kind
		WHEN 'PAYABLE' THEN (
		    SELECT p.document_number
		      FROM settlement_accounting.audited_payable AS p
		     WHERE p.tenant_id = m.tenant_id AND p.payable_id = m.target_ref)
		WHEN 'CUSTOMER_COMPENSATION' THEN (
		    SELECT c.claim_reference
		      FROM settlement_accounting.claim_compensation AS c
		     WHERE c.tenant_id = m.tenant_id AND c.compensation_id = m.target_ref)
		WHEN 'RECOVERY_ACKNOWLEDGEMENT' THEN (
		    SELECT k.parcel_id
		      FROM settlement_accounting.recovery_acknowledgement AS k
		     WHERE k.tenant_id = m.tenant_id AND k.acknowledgement_id = m.target_ref)
	END`
)

const (
	externalFundsFactTable = `settlement_accounting.external_funds_fact_version AS f
		   LEFT JOIN (
		        SELECT a.fact_id,
		               COALESCE(SUM(a.applied_minor) FILTER (WHERE a.reversed_at IS NULL), 0)::bigint AS applied_minor,
		               COALESCE(SUM(a.applied_minor) FILTER (WHERE a.reversed_at IS NOT NULL), 0)::bigint AS reversed_minor,
		               COUNT(*)::bigint AS application_count
		          FROM settlement_accounting.settlement_application AS a
		         WHERE a.tenant_id = $1
		         GROUP BY a.fact_id
		       ) AS applied ON applied.fact_id = f.fact_id
		   LEFT JOIN (
		        SELECT split.fact_id, json_agg(DISTINCT split.statement_number ORDER BY split.statement_number) AS statements
		          FROM settlement_accounting.customer_statement AS voided
		          JOIN (
		               SELECT app.fact_id, CASE elem->>'targetKind' WHEN 'STATEMENT' THEN elem->>'target' END AS statement_number
		                 FROM settlement_accounting.settlement_application AS app
		                CROSS JOIN LATERAL jsonb_array_elements(app.allocations) AS elem
		                WHERE app.tenant_id = $1
		                  AND app.reversal_basis IS NULL
		               ) AS split ON split.statement_number = voided.statement_number
		         WHERE voided.tenant_id = $1
		           AND voided.voided_at IS NOT NULL
		         GROUP BY split.fact_id
		       ) AS orphaned ON orphaned.fact_id = f.fact_id`
	externalFundsFactCondition = `f.tenant_id = $1
		    AND NOT EXISTS (
		        SELECT 1
		          FROM settlement_accounting.external_funds_fact_version AS successor
		         WHERE successor.tenant_id = f.tenant_id
		           AND successor.fact_id = f.fact_id
		           AND successor.corrects = f.version)`
)

func (catalogue *FundsApplicationCatalogue) ListExternalFundsFacts(
	ctx context.Context,
	tenant domain.TenantID,
	visible domain.CustomerVisibility,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.ExternalFundsFactCatalogueRow], error) {
	fail := func(err error) (cataloguepage.Result[ports.ExternalFundsFactCatalogueRow], error) {
		return cataloguepage.Result[ports.ExternalFundsFactCatalogueRow]{}, fmt.Errorf("list external funds facts: %w", err)
	}
	if limit < 1 {
		return fail(fmt.Errorf("limit must be positive, got %d", limit))
	}
	base, args := cutToVisible(externalFundsFactCondition, []any{tenant.String()}, visible, visibleFundsFactCondition)
	plan, err := externalFundsFactPages.Plan(query, base, args, limit)
	if err != nil {
		return fail(err)
	}
	querier, err := catalogue.db.ReadExecutor(ctx)
	if err != nil {
		return fail(err)
	}
	var total int64
	if err := querier.QueryRow(ctx, plan.CountSQL(externalFundsFactTable), plan.Args...).Scan(&total); err != nil {
		return fail(fmt.Errorf("count: %w", err))
	}

	// SUM(bigint) 在 PG 里是 numeric，显式收窄回 bigint——金额语义就是最小单位整数，
	// 让类型在语句里说这句话，超界在库内报错而不是静默进小数。
	rows, err := querier.Query(ctx, plan.PageSQL(
		`f.fact_id, f.source_ref, f.payer_ref, f.kind, f.currency, f.amount_minor, f.version,
		        f.occurred_at, f.corrects, f.corrected_at, f.operation_evidence,
		        COALESCE(applied.applied_minor, 0), COALESCE(applied.reversed_minor, 0), COALESCE(applied.application_count, 0),
		        `+fundsFactSettledSQL+`, COALESCE(orphaned.statements, '[]'::json),
		        (SELECT COUNT(DISTINCT mapped.account_id)
		           FROM (`+mappingReceivableScopesSQL+`) AS mapped
		          WHERE mapped.fact_id = f.fact_id),
		        (SELECT COALESCE(
		                    json_agg(
		                        json_build_object(
		                            'mapping',    m.mapping_id,
		                            'targetKind', m.target_kind,
		                            'target',     m.target_ref,
		                            'basis',      m.basis,
		                            'mappedAt',   m.mapped_at,
		                            'party',      `+mappingPartySQL+`,
		                            'number',     `+mappingNumberSQL+`
		                        )
		                        ORDER BY m.mapping_id
		                    ),
		                    '[]'::json
		                )
		           FROM settlement_accounting.funds_mapping AS m
		          WHERE m.tenant_id = f.tenant_id
		            AND m.fact_id = f.fact_id),
		        (SELECT COALESCE(
		                    json_agg(
		                        json_build_object(
		                            'application',     a.application_id,
		                            'appliedMinor',    a.applied_minor,
		                            'basis',           a.basis,
		                            'appliedAt',       a.applied_at,
		                            'allocations',     a.allocations,
		                            'reversalBasis',   a.reversal_basis,
		                            'reversedAt',      a.reversed_at
		                        )
		                        ORDER BY a.application_id
		                    ),
		                    '[]'::json
		                )
		           FROM settlement_accounting.settlement_application AS a
		          WHERE a.tenant_id = f.tenant_id
		            AND a.fact_id = f.fact_id)`,
		externalFundsFactTable), plan.PageArgs...)
	if err != nil {
		return fail(err)
	}
	defer rows.Close()

	entries := make([]ports.ExternalFundsFactCatalogueRow, 0, limit)
	for rows.Next() {
		var (
			row              ports.ExternalFundsFactCatalogueRow
			occurredAt       time.Time
			payer            *string
			corrects         *string
			correctedAt      *time.Time
			evidence         *string
			voidedJSON       []byte
			mappingsJSON     []byte
			applicationsJSON []byte
		)
		if err := rows.Scan(
			&row.Fact, &row.Source, &payer, &row.Kind, &row.Currency, &row.AmountMinor, &row.Version,
			&occurredAt, &corrects, &correctedAt, &evidence,
			&row.AppliedMinor, &row.ReversedMinor, &row.ApplicationCount, &row.Settled, &voidedJSON, &row.CustomerScopeCount,
			&mappingsJSON, &applicationsJSON,
		); err != nil {
			return fail(err)
		}
		row.Payer = catalogueText(payer)
		row.OccurredAt = occurredAt.UTC()
		row.Corrects = catalogueText(corrects)
		row.CorrectedAt = catalogueInstant(correctedAt)
		row.OperationEvidence = catalogueText(evidence)
		// 未核销余额只扣未撤销那一笔：撤销把金额退回未结，它不该继续算作已分配。外部更正把金额改到已核销合计以下时
		// 它为负，读面上超核就是这个负数，不截成 0。
		row.UnappliedMinor = row.AmountMinor - row.AppliedMinor
		// 落到几个客户应收作用域的事实按核销记入，没核销的那一截不归任何一个作用域（ADR-0283）；判法与
		// CustomerReceiptPostings.CustomerDirectionNets 同一个作用域口径。超核时那一截是 0，超核本身已由上一格的负数说出。
		if row.CustomerScopeCount > 1 && row.UnappliedMinor > 0 {
			row.UnscopedUnappliedMinor = row.UnappliedMinor
		}

		if err := json.Unmarshal(voidedJSON, &row.VoidedStatements); err != nil {
			return fail(fmt.Errorf("作废的对账单解码：%w", err))
		}
		var mappingDocuments []fundsMappingDocument
		if err := json.Unmarshal(mappingsJSON, &mappingDocuments); err != nil {
			return fail(fmt.Errorf("映射集解码：%w", err))
		}
		mappings := make([]ports.FundsMappingEntry, 0, len(mappingDocuments))
		for _, document := range mappingDocuments {
			mappings = append(mappings, ports.FundsMappingEntry{
				Mapping:    document.Mapping,
				TargetKind: document.TargetKind,
				Target:     document.Target,
				Basis:      document.Basis,
				MappedAt:   document.MappedAt.UTC(),
				Party:      catalogueText(document.Party),
				Number:     catalogueText(document.Number),
			})
		}
		row.Mappings = mappings

		var applicationDocuments []settlementApplicationDocument
		if err := json.Unmarshal(applicationsJSON, &applicationDocuments); err != nil {
			return fail(fmt.Errorf("核销集解码：%w", err))
		}
		applications := make([]ports.SettlementApplicationEntry, 0, len(applicationDocuments))
		for _, document := range applicationDocuments {
			allocations := make([]ports.SettlementAllocationEntry, 0, len(document.Allocations))
			for _, allocation := range document.Allocations {
				allocations = append(allocations, ports.SettlementAllocationEntry(allocation))
			}
			applications = append(applications, ports.SettlementApplicationEntry{
				Application:     document.Application,
				AppliedMinor:    document.AppliedMinor,
				Basis:           document.Basis,
				AppliedAt:       document.AppliedAt.UTC(),
				AllocationCount: int64(len(allocations)),
				Allocations:     allocations,
				ReversalBasis:   catalogueText(document.ReversalBasis),
				ReversedAt:      catalogueInstant(document.ReversedAt),
			})
		}
		row.Applications = applications

		entries = append(entries, row)
	}
	if err := rows.Err(); err != nil {
		return fail(err)
	}
	page, err := cataloguepage.Finish(query, entries, limit, total,
		func(row ports.ExternalFundsFactCatalogueRow, sortField string) cataloguepage.Position {
			position := cataloguepage.Position{Value: row.Fact, Identity: []string{row.Fact, row.Version}}
			if sortField == "occurredAt" {
				position.Value = cataloguepage.FormatInstant(row.OccurredAt)
			}
			return position
		})
	if err != nil {
		return fail(err)
	}
	return page, nil
}
