package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// laterBillVersion 判同一份主张有没有比 bill 这一行更新的一版：按落库先后，同刻按版本。
func laterBillVersion(bill string) string {
	return `EXISTS (SELECT 1 FROM settlement_accounting.supplier_bill_reception AS later
		WHERE later.tenant_id = ` + bill + `.tenant_id AND later.claim_id = ` + bill + `.claim_id
		  AND (later.recorded_at, later.claim_version) > (` + bill + `.recorded_at, ` + bill + `.claim_version))`
}

// costParcels 是一版成本落在哪几件上：算出来的照它所依那一版发生项的成员，人工登记的照登记时写的。
func costParcels(tenant, version string) string {
	return `ARRAY(SELECT member.object_ref
	         FROM settlement_accounting.supplier_expected_cost AS cost
	         JOIN ` + chargeOccurrenceMemberSource + ` AS member
	           ON member.tenant_id = cost.tenant_id AND member.occurrence_ref = cost.occurrence_id AND member.validity_version = cost.occurrence_version
	        WHERE cost.tenant_id = ` + tenant + ` AND cost.version = ` + version + `
	       UNION ALL
	       SELECT unnest(manual.parcel_ids)
	         FROM settlement_accounting.supplier_cost_adjustment AS manual
	        WHERE manual.tenant_id = ` + tenant + ` AND manual.version = ` + version + `)`
}

// supplierCostTable 是该付给供应商的成本连同它在账单上与应付里各有多少。
//
// 账单行点名的可能是后来被纠正掉的那一版，所以从账单与应付点到的版本沿 prior_version 往后走到链头，再按链头合起来；只从点到的走，不从
// 全册走。账单只看各份主张最新的一版，行上已拒绝的减掉；拒绝按主张与行共享、不分版本，早先那一版收得多、拒掉的也多时会超过这一版的主张，
// 逐行减到零为止，不去抵别的行。几份都先聚好再连上：逐笔成本去账单里找，要把全部账单行按成本数扫那么多遍。
var supplierCostTable = `(
	WITH RECURSIVE claimed AS (
	       SELECT match->>'expected' AS version, sum(GREATEST((match->>'claimed_minor')::bigint - COALESCE(rejected.minor, 0), 0))::bigint AS minor
	         FROM settlement_accounting.supplier_bill_reception AS bill
	        CROSS JOIN LATERAL jsonb_array_elements(bill.matches) AS match
	         LEFT JOIN (
	              SELECT d.claim_id, d.line_ref, sum(d.range_to_minor - d.range_from_minor)::bigint AS minor
	                FROM settlement_accounting.supplier_bill_audit_decision AS d
	               WHERE d.tenant_id = $1 AND d.verdict = '` + domain.AuditRejected.String() + `'
	               GROUP BY 1, 2) AS rejected
	           ON rejected.claim_id = bill.claim_id AND rejected.line_ref = match->>'line'
	        WHERE bill.tenant_id = $1 AND match->>'expected' IS NOT NULL AND NOT ` + laterBillVersion("bill") + `
	        GROUP BY 1
	     ), passed AS (
	       SELECT p.expected_version AS version, sum(p.amount_minor)::bigint AS minor
	         FROM settlement_accounting.audited_payable AS p WHERE p.tenant_id = $1 GROUP BY 1
	     ), walked(version, head) AS (
	       (SELECT version, version FROM claimed UNION SELECT version, version FROM passed)
	       UNION ALL
	       SELECT walked.version, later.version
	         FROM walked
	         JOIN settlement_accounting.supplier_expected_cost AS later ON later.tenant_id = $1 AND later.prior_version = walked.head
	     ), touched AS (
	       SELECT walked.head, COALESCE(sum(claimed.minor), 0)::bigint AS billed, COALESCE(sum(passed.minor), 0)::bigint AS payable
	         FROM walked LEFT JOIN claimed USING (version) LEFT JOIN passed USING (version)
	        GROUP BY 1
	     )
	SELECT cost.tenant_id, cost.version, false AS manual, COALESCE(cost.supplier_party_ref, '') AS supplier, cost.fee_item,
	       cost.occurrence_reason AS reason, cost.settlement_currency AS currency, cost.settlement_minor AS amount_minor,
	       cost.occurred_at, cost.recorded_at, cost.occurrence_id, cost.occurrence_version, cost.agreement_ref,
	       NULL::text[] AS parcel_ids, NULL::text AS declaration_ref, NULL::text AS basis, NULL::text AS original, NULL::text AS entered_by,
	       NULL::text AS withdrawal_reason, NULL::text AS withdrawn_by, NULL::timestamptz AS withdrawn_at, cost.withdrawn,
	       COALESCE(touched.billed, 0) AS billed_minor, COALESCE(touched.payable, 0) AS payable_minor
	  FROM settlement_accounting.supplier_expected_cost AS cost
	  LEFT JOIN touched ON touched.head = cost.version
	 WHERE cost.tenant_id = $1
	   AND NOT EXISTS (SELECT 1 FROM settlement_accounting.supplier_expected_cost AS later
	                    WHERE later.tenant_id = cost.tenant_id AND later.prior_version = cost.version)
	UNION ALL
	SELECT manual.tenant_id, manual.version, true, manual.supplier_ref, manual.fee_item,
	       manual.kind, manual.currency, manual.amount_minor,
	       COALESCE(manual.incurred_at, manual.registered_at), manual.registered_at, NULL, NULL, NULL,
	       manual.parcel_ids, manual.declaration_ref, manual.basis, manual.original, manual.entered_by,
	       manual.withdrawal_reason, manual.withdrawn_by, manual.withdrawn_at, manual.withdrawn_at IS NOT NULL,
	       COALESCE(touched.billed, 0), COALESCE(touched.payable, 0)
	  FROM settlement_accounting.supplier_cost_adjustment AS manual
	  LEFT JOIN touched ON touched.head = manual.version
	 WHERE manual.tenant_id = $1
) AS c`

// supplierCostProgress 判一笔成本走到哪（ports.SupplierCostProgress）。
const supplierCostProgress = `(CASE
	WHEN c.withdrawn THEN 'WITHDRAWN'
	WHEN c.payable_minor > 0 THEN 'PAYABLE'
	WHEN c.billed_minor > 0 THEN 'ON_BILL'
	WHEN c.supplier = '' THEN 'SUPPLIER_UNRECORDED'
	ELSE 'AWAITING_BILL' END)`

const supplierCostParcels = `(CASE WHEN c.manual THEN c.parcel_ids ELSE ARRAY(
	SELECT m.object_ref FROM ` + chargeOccurrenceMemberSource + ` AS m
	 WHERE m.tenant_id = c.tenant_id AND m.occurrence_ref = c.occurrence_id AND m.validity_version = c.occurrence_version
	 ORDER BY m.object_ref) END)`

var supplierCostPages = ports.SupplierCostPages.MustBind(cataloguepage.Columns{
	Sorts:    map[string]string{"occurredAt": "c.occurred_at", "recordedAt": "c.recorded_at"},
	Identity: []string{"c.version"},
	Filters: map[string]string{
		"progress": supplierCostProgress, "manual": "c.manual::text", "supplier": "c.supplier", "currency": "c.currency",
		"feeItem": "c.fee_item", "declaration": "c.declaration_ref", "version": "c.version", "parcel": supplierCostParcels,
	},
	MultiValued: []string{"parcel"},
	KeywordOr:   "parcel",
	Keyword:     []string{"c.version", "c.fee_item", "c.supplier", "c.agreement_ref", "c.declaration_ref"},
})

func (catalogue *ChargeCatalogue) ListSupplierCosts(
	ctx context.Context,
	tenant domain.TenantID,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.SupplierCostRow], error) {
	fail := func(err error) (cataloguepage.Result[ports.SupplierCostRow], error) {
		return cataloguepage.Result[ports.SupplierCostRow]{}, fmt.Errorf("list supplier costs: %w", err)
	}
	if limit < 1 {
		return fail(fmt.Errorf("limit must be positive, got %d", limit))
	}
	const base = "c.tenant_id = $1"
	args := []any{tenant.String()}
	plan, err := supplierCostPages.Plan(query, base, args, limit)
	if err != nil {
		return fail(err)
	}
	querier, err := catalogue.db.ReadExecutor(ctx)
	if err != nil {
		return fail(err)
	}
	var total int64
	if err := querier.QueryRow(ctx, plan.CountSQL(supplierCostTable), plan.Args...).Scan(&total); err != nil {
		return fail(fmt.Errorf("count: %w", err))
	}
	// 发生项的范围、依据与责任法人只为认出是哪一段、该开给哪个公司主体；读不到就空着，不挡这一页。
	const occurrence = `(SELECT o.%s FROM ` + chargeOccurrenceSource + ` AS o
		WHERE o.tenant_id = c.tenant_id AND o.occurrence_ref = c.occurrence_id AND o.validity_version = c.occurrence_version)`
	rows, err := querier.Query(ctx, plan.PageSQL(
		`c.version, c.manual, c.supplier, c.fee_item, c.reason, c.currency, c.amount_minor, c.occurred_at, c.recorded_at, `+supplierCostParcels+`,
		 COALESCE(c.declaration_ref, ''), COALESCE(`+fmt.Sprintf(occurrence, "scope_ref")+`, ''), COALESCE(`+fmt.Sprintf(occurrence, "fact_basis")+`, ''),
		 COALESCE(`+fmt.Sprintf(occurrence, "legal_entity_ref")+`, ''), COALESCE(c.agreement_ref, ''), COALESCE(c.basis, ''), COALESCE(c.original, ''),
		 COALESCE(c.entered_by, ''), COALESCE(c.withdrawal_reason, ''), COALESCE(c.withdrawn_by, ''), c.withdrawn_at,
		 `+supplierCostProgress+`, c.billed_minor, c.payable_minor`, supplierCostTable), plan.PageArgs...)
	if err != nil {
		return fail(err)
	}
	defer rows.Close()
	entries := make([]ports.SupplierCostRow, 0, limit)
	for rows.Next() {
		var row ports.SupplierCostRow
		if err := rows.Scan(&row.Version, &row.Manual, &row.Supplier, &row.FeeItem, &row.Reason, &row.Currency, &row.AmountMinor,
			&row.OccurredAt, &row.RecordedAt, &row.Parcels, &row.Declaration, &row.Scope, &row.OccurrenceBasis, &row.LegalEntity,
			&row.Agreement, &row.Basis, &row.Original, &row.EnteredBy, &row.WithdrawalReason, &row.WithdrawnBy, &row.WithdrawnAt,
			&row.Progress, &row.BilledMinor, &row.PayableMinor); err != nil {
			return fail(err)
		}
		row.OccurredAt, row.RecordedAt = row.OccurredAt.UTC(), row.RecordedAt.UTC()
		row.WithdrawnAt = catalogueInstant(row.WithdrawnAt)
		entries = append(entries, row)
	}
	if err := rows.Err(); err != nil {
		return fail(err)
	}
	page, err := cataloguepage.Finish(query, entries, limit, total,
		func(row ports.SupplierCostRow, sortField string) cataloguepage.Position {
			position := cataloguepage.Position{Value: cataloguepage.FormatInstant(row.OccurredAt), Identity: []string{row.Version}}
			if sortField == "recordedAt" {
				position.Value = cataloguepage.FormatInstant(row.RecordedAt)
			}
			return position
		})
	if err != nil {
		return fail(err)
	}
	if err := catalogue.attachBillLines(ctx, tenant, page.Rows); err != nil {
		return fail(err)
	}
	if page.Facets, err = countFacets(ctx, querier, supplierCostPages, query, base, args, supplierCostTable); err != nil {
		return fail(err)
	}
	return page, nil
}

// attachBillLines 把对着这一页各笔成本的账单行挂上。从链头沿 prior_version 往回走，账单点名过的哪一版都算；这一页没有上过账单的就不查。
func (catalogue *ChargeCatalogue) attachBillLines(ctx context.Context, tenant domain.TenantID, rows []ports.SupplierCostRow) error {
	position := make(map[string]int, len(rows))
	versions := make([]string, 0, len(rows))
	for index, row := range rows {
		if row.BilledMinor != 0 || row.PayableMinor != 0 {
			position[row.Version] = index
			versions = append(versions, row.Version)
		}
	}
	if len(versions) == 0 {
		return nil
	}
	querier, err := catalogue.db.ReadExecutor(ctx)
	if err != nil {
		return err
	}
	found, err := querier.Query(ctx, `
		WITH RECURSIVE walked(head, version) AS (
		       SELECT v, v FROM unnest($2::text[]) AS v
		       UNION ALL
		       SELECT walked.head, cost.prior_version
		         FROM walked
		         JOIN settlement_accounting.supplier_expected_cost AS cost ON cost.tenant_id = $1 AND cost.version = walked.version
		        WHERE cost.prior_version IS NOT NULL)
		SELECT walked.head, json_agg(json_build_object(
		         'claim', bill.claim_id, 'version', bill.claim_version, 'number', COALESCE(number.bill_number, ''), 'line', match->>'line',
		         'claimed', (match->>'claimed_minor')::bigint,
		         'rejected', LEAST((match->>'claimed_minor')::bigint, COALESCE((
		                         SELECT sum(d.range_to_minor - d.range_from_minor)
		                           FROM settlement_accounting.supplier_bill_audit_decision AS d
		                          WHERE d.tenant_id = bill.tenant_id AND d.claim_id = bill.claim_id AND d.line_ref = match->>'line'
		                            AND d.verdict = $3), 0)))
		       ORDER BY bill.recorded_at, bill.claim_id, match->>'line')
		  FROM settlement_accounting.supplier_bill_reception AS bill
		 CROSS JOIN LATERAL jsonb_array_elements(bill.matches) AS match
		  JOIN walked ON walked.version = match->>'expected'
		  LEFT JOIN settlement_accounting.supplier_bill_number AS number ON number.tenant_id = bill.tenant_id AND number.claim_id = bill.claim_id
		 WHERE bill.tenant_id = $1 AND NOT `+laterBillVersion("bill")+`
		 GROUP BY 1`, tenant.String(), versions, domain.AuditRejected.String())
	if err != nil {
		return fmt.Errorf("bill lines: %w", err)
	}
	defer found.Close()
	for found.Next() {
		var head string
		var document []byte
		if err := found.Scan(&head, &document); err != nil {
			return fmt.Errorf("bill lines: %w", err)
		}
		if err := json.Unmarshal(document, &rows[position[head]].Bills); err != nil {
			return fmt.Errorf("bill lines: %w", err)
		}
	}
	return found.Err()
}

var unbilledSupplierTable = `(
	SELECT c.tenant_id, c.supplier, c.currency, count(*) AS held, sum(c.amount_minor)::bigint AS minor,
	       count(*) FILTER (WHERE c.manual) AS manual_held, min(c.occurred_at) AS earliest, max(c.occurred_at) AS latest
	  FROM ` + supplierCostTable + `
	 WHERE ` + supplierCostProgress + ` = '` + string(ports.SupplierCostAwaitingBill) + `'
	 GROUP BY 1, 2, 3
) AS u`

var unbilledSupplierPages = ports.UnbilledSupplierPages.MustBind(cataloguepage.Columns{
	Sorts:    map[string]string{"earliestAt": "u.earliest", "supplier": "u.supplier"},
	Identity: []string{"u.supplier", "u.currency"},
	Filters:  map[string]string{"supplier": "u.supplier", "currency": "u.currency"},
	Keyword:  []string{"u.supplier"},
})

func (catalogue *ChargeCatalogue) ListUnbilledSuppliers(
	ctx context.Context,
	tenant domain.TenantID,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.UnbilledSupplierRow], error) {
	fail := func(err error) (cataloguepage.Result[ports.UnbilledSupplierRow], error) {
		return cataloguepage.Result[ports.UnbilledSupplierRow]{}, fmt.Errorf("list unbilled suppliers: %w", err)
	}
	if limit < 1 {
		return fail(fmt.Errorf("limit must be positive, got %d", limit))
	}
	plan, err := unbilledSupplierPages.Plan(query, "u.tenant_id = $1", []any{tenant.String()}, limit)
	if err != nil {
		return fail(err)
	}
	querier, err := catalogue.db.ReadExecutor(ctx)
	if err != nil {
		return fail(err)
	}
	var total int64
	if err := querier.QueryRow(ctx, plan.CountSQL(unbilledSupplierTable), plan.Args...).Scan(&total); err != nil {
		return fail(fmt.Errorf("count: %w", err))
	}
	rows, err := querier.Query(ctx, plan.PageSQL(
		"u.supplier, u.currency, u.held, u.minor, u.manual_held, u.earliest, u.latest", unbilledSupplierTable), plan.PageArgs...)
	if err != nil {
		return fail(err)
	}
	defer rows.Close()
	entries := make([]ports.UnbilledSupplierRow, 0, limit)
	for rows.Next() {
		var row ports.UnbilledSupplierRow
		if err := rows.Scan(&row.Supplier, &row.Currency, &row.CostCount, &row.CostMinor, &row.ManualCount, &row.EarliestAt, &row.LatestAt); err != nil {
			return fail(err)
		}
		row.EarliestAt, row.LatestAt = row.EarliestAt.UTC(), row.LatestAt.UTC()
		entries = append(entries, row)
	}
	if err := rows.Err(); err != nil {
		return fail(err)
	}
	page, err := cataloguepage.Finish(query, entries, limit, total,
		func(row ports.UnbilledSupplierRow, sortField string) cataloguepage.Position {
			position := cataloguepage.Position{Value: cataloguepage.FormatInstant(row.EarliestAt), Identity: []string{row.Supplier, row.Currency}}
			if sortField == "supplier" {
				position.Value = row.Supplier
			}
			return position
		})
	if err != nil {
		return fail(err)
	}
	return page, nil
}

// billLineCosts 按版本取账单各行所对的成本此刻的样子（ports.SupplierBillLineCost）。读不到的版本不在答复里。
//
// 已通过的按整条版本链合：从链头沿 prior_version 往回走，凭哪一版通过的都算。只数点名的那一版，成本改算过以后同一笔钱看上去就像没付过。
func (catalogue *StatementCatalogue) billLineCosts(
	ctx context.Context, tenant domain.TenantID, versions []string,
) (map[string]ports.SupplierBillLineCost, error) {
	costs := make(map[string]ports.SupplierBillLineCost, len(versions))
	if len(versions) == 0 {
		return costs, nil
	}
	querier, err := catalogue.db.ReadExecutor(ctx)
	if err != nil {
		return nil, err
	}
	rows, err := querier.Query(ctx, `
		WITH RECURSIVE walked(version, head) AS (
		       SELECT version, version FROM settlement_accounting.supplier_expected_cost WHERE tenant_id = $1 AND version = ANY($2)
		       UNION ALL
		       SELECT walked.version, later.version
		         FROM walked
		         JOIN settlement_accounting.supplier_expected_cost AS later ON later.tenant_id = $1 AND later.prior_version = walked.head),
		     found AS (
		       SELECT cost.version, false AS manual, cost.occurrence_reason AS reason,
		              COALESCE((SELECT o.scope_ref FROM `+chargeOccurrenceSource+` AS o
		                         WHERE o.tenant_id = cost.tenant_id AND o.occurrence_ref = cost.occurrence_id
		                           AND o.validity_version = cost.occurrence_version), '') AS scope,
		              cost.occurred_at, cost.settlement_minor AS minor, NULLIF(head.version, cost.version) AS replaced_by,
		              head.settlement_minor AS current_minor, head.withdrawn
		         FROM walked
		         JOIN settlement_accounting.supplier_expected_cost AS cost ON cost.tenant_id = $1 AND cost.version = walked.version
		         JOIN settlement_accounting.supplier_expected_cost AS head ON head.tenant_id = $1 AND head.version = walked.head
		        WHERE NOT EXISTS (SELECT 1 FROM settlement_accounting.supplier_expected_cost AS later
		                           WHERE later.tenant_id = $1 AND later.prior_version = walked.head)
		       UNION ALL
		       SELECT manual.version, true, manual.kind, COALESCE(manual.declaration_ref, ''), COALESCE(manual.incurred_at, manual.registered_at),
		              manual.amount_minor, NULL, manual.amount_minor, manual.withdrawn_at IS NOT NULL
		         FROM settlement_accounting.supplier_cost_adjustment AS manual
		        WHERE manual.tenant_id = $1 AND manual.version = ANY($2)),
		     chain(version, member) AS (
		       SELECT found.version, COALESCE(found.replaced_by, found.version) FROM found
		       UNION ALL
		       SELECT chain.version, cost.prior_version
		         FROM chain
		         JOIN settlement_accounting.supplier_expected_cost AS cost ON cost.tenant_id = $1 AND cost.version = chain.member
		        WHERE cost.prior_version IS NOT NULL),
		     passed AS (
		       SELECT chain.version, sum(p.amount_minor)::bigint AS minor
		         FROM chain
		         JOIN settlement_accounting.audited_payable AS p ON p.tenant_id = $1 AND p.expected_version = chain.member
		        GROUP BY 1)
		SELECT found.version, found.manual, found.reason, found.scope, found.occurred_at, `+costParcels("$1", "found.version")+`, found.minor,
		       COALESCE(found.replaced_by, ''), found.current_minor, found.withdrawn,
		       COALESCE(passed.minor, 0)
		  FROM found LEFT JOIN passed USING (version)`, tenant.String(), versions)
	if err != nil {
		return nil, fmt.Errorf("line costs: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var version string
		var cost ports.SupplierBillLineCost
		var occurredAt time.Time
		if err := rows.Scan(&version, &cost.Manual, &cost.Reason, &cost.Scope, &occurredAt, &cost.Parcels, &cost.AmountMinor,
			&cost.ReplacedBy, &cost.CurrentMinor, &cost.Withdrawn, &cost.PassedMinor); err != nil {
			return nil, fmt.Errorf("line costs: %w", err)
		}
		cost.OccurredAt = occurredAt.UTC()
		costs[version] = cost
	}
	return costs, rows.Err()
}
