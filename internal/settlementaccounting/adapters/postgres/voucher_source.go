package postgres

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// VoucherSources 从结算的各本册里取还没出过凭证的事实，译成凭证来源。只读，不改任何一本册。
type VoucherSources struct {
	db *bentopg.DB
}

func NewVoucherSources(db *bentopg.DB) (*VoucherSources, error) {
	if db == nil {
		return nil, fmt.Errorf("settlement accounting postgres: db is nil")
	}
	return &VoucherSources{db: db}, nil
}

var _ ports.VoucherSourceView = (*VoucherSources)(nil)

// 以下各句共用的参数：$1 租户，$2 责任法人，$3 账套时区，$4 业务日到哪天为止，$5 启用那天，$6 启用那一刻，$7 行数上限。

// voucherSourceFree 说一条来源没被未作废的批次占着。
func voucherSourceFree(kind domain.VoucherSourceKind, reference string) string {
	return `NOT EXISTS (
		SELECT 1 FROM settlement_accounting.voucher_source AS taken
		 WHERE taken.tenant_id = $1 AND NOT taken.released AND taken.source_key = '` + string(kind) + `/' || ` + reference + `)`
}

func bookDay(at string) string { return `(` + at + ` AT TIME ZONE $3)::date` }

// inVoucherWindow：业务日不晚于期末；业务日与形成时刻都早于启用的不要，那部分财务已在自己的系统里记过。
func inVoucherWindow(day, at string) string {
	return `(` + day + ` IS NULL OR ` + day + ` <= $4::date) AND NOT (COALESCE(` + day + `, ` + bookDay(at) + `) < $5::date AND ` + at + ` < $6)`
}

// chargeCodesOfFeeItem 是归入这笔费用所属项目的各计价费用代码。一份评价按费用项目各形成一笔费用，拆收入科目时只看属于自己的费用行。
const chargeCodesOfFeeItem = `ARRAY(
           SELECT mapping.pricing_charge_code FROM settlement_accounting.fee_item_mapping AS mapping
            WHERE mapping.tenant_id = charge.tenant_id AND mapping.fee_item = charge.fee_item)`

// 没有归属日的费用也取：它归不进任何一期，要列出来让人去补归属日规则，不能无声地漏掉。
var chargeVoucherSQL = `
SELECT charge.charge_id, COALESCE(charge.attribution_date::text, ''), charge.counterparty_ref, charge.settlement_currency,
       charge.settlement_minor, charge.evaluation_ref, ` + chargeCodesOfFeeItem + `
  FROM settlement_accounting.customer_charge AS charge
 WHERE charge.tenant_id = $1 AND charge.stage = 'CONFIRMED' AND charge.charge_direction = 'RECEIVABLE'
   AND charge.responsible_entity = $2
   AND ` + inVoucherWindow("charge.attribution_date", "charge.confirmed_at") + `
   AND ` + voucherSourceFree(domain.SourceCustomerCharge, "charge.charge_id") + `
 ORDER BY charge.attribution_date, charge.charge_id LIMIT $7`

// 计价纠错更正的是它之前最近那一次纠错的评价，没有就是原费用的评价。
var adjustmentVoucherSQL = `
SELECT adjustment.adjustment_id, ` + bookDay("adjustment.formed_at") + `::text, charge.counterparty_ref, adjustment.settlement_currency,
       CASE adjustment.direction WHEN 'DEBIT' THEN adjustment.settlement_minor ELSE -adjustment.settlement_minor END,
       CASE adjustment.kind WHEN 'PRICING_CORRECTION' THEN adjustment.evaluation_ref ELSE charge.evaluation_ref END,
       CASE adjustment.kind WHEN 'PRICING_CORRECTION' THEN COALESCE((
           SELECT earlier.evaluation_ref
             FROM settlement_accounting.charge_adjustment AS earlier
            WHERE earlier.tenant_id = adjustment.tenant_id AND earlier.charge_id = adjustment.charge_id
              AND earlier.kind = 'PRICING_CORRECTION'
              AND (earlier.formed_at, earlier.adjustment_id) < (adjustment.formed_at, adjustment.adjustment_id)
            ORDER BY earlier.formed_at DESC, earlier.adjustment_id DESC LIMIT 1), charge.evaluation_ref) ELSE '' END,
       ` + chargeCodesOfFeeItem + `
  FROM settlement_accounting.charge_adjustment AS adjustment
  JOIN settlement_accounting.customer_charge AS charge
    ON charge.tenant_id = adjustment.tenant_id AND charge.charge_id = adjustment.charge_id
 WHERE adjustment.tenant_id = $1 AND charge.responsible_entity = $2 AND charge.charge_direction = 'RECEIVABLE'
   AND ` + inVoucherWindow(bookDay("adjustment.formed_at"), "adjustment.formed_at") + `
   AND ` + voucherSourceFree(domain.SourceChargeAdjustment, "adjustment.adjustment_id") + `
 ORDER BY adjustment.formed_at, adjustment.adjustment_id LIMIT $7`

// 被改定取代的赔付也取：它若出过凭证就要冲回，没出过的一正一反在同一批里抵掉。
func compensationVoucherSQL(kind domain.VoucherSourceKind, at string) string {
	return `
SELECT compensation.compensation_id, ` + bookDay(at) + `::text, account.counterparty_id, compensation.currency,
       compensation.entry_minor, compensation.method = 'PAYOUT'
  FROM settlement_accounting.claim_compensation AS compensation
  JOIN settlement_accounting.settlement_account AS account
    ON account.tenant_id = compensation.tenant_id AND account.account_id = compensation.account_id
 WHERE compensation.tenant_id = $1 AND compensation.legal_entity_id = $2 AND compensation.entry_minor <> 0
   AND ` + at + ` IS NOT NULL
   AND ` + inVoucherWindow(bookDay(at), at) + `
   AND ` + voucherSourceFree(kind, "compensation.compensation_id") + `
 ORDER BY ` + at + `, compensation.compensation_id LIMIT $7`
}

// 凭单据人工登记的预期成本没有评价，只有费用项目。
const payableCostJoinSQL = `
  JOIN settlement_accounting.settlement_account AS account
    ON account.tenant_id = payable.tenant_id AND account.account_id = payable.account_id
  LEFT JOIN settlement_accounting.supplier_expected_cost AS cost
    ON cost.tenant_id = payable.tenant_id AND cost.version = payable.expected_version
  LEFT JOIN settlement_accounting.supplier_cost_adjustment AS manual
    ON manual.tenant_id = payable.tenant_id AND manual.version = payable.expected_version`

var payableVoucherSQL = `
SELECT payable.payable_id, COALESCE(payable.document_number, ''), ` + bookDay("payable.audited_at") + `::text, account.counterparty_id,
       payable.currency, payable.amount_minor, COALESCE(cost.evaluation_ref, ''), COALESCE(cost.fee_item, manual.fee_item, '')
  FROM settlement_accounting.audited_payable AS payable` + payableCostJoinSQL + `
 WHERE payable.tenant_id = $1 AND payable.legal_entity = $2 AND payable.amount_minor <> 0
   AND ` + inVoucherWindow(bookDay("payable.audited_at"), "payable.audited_at") + `
   AND ` + voucherSourceFree(domain.SourceAuditedPayable, "payable.payable_id") + `
 ORDER BY payable.audited_at, payable.payable_id LIMIT $7`

// 贷项换版记与上一版的差额，上一版已经出过的不动。
var creditNoteVoucherSQL = `
SELECT note.reference, ` + bookDay("note.issued_at") + `::text, account.counterparty_id, note.currency, note.difference,
       COALESCE(cost.evaluation_ref, ''), COALESCE(cost.fee_item, manual.fee_item, '')
  FROM (
        SELECT version.*, version.note_id || '@' || version.note_version AS reference,
               version.amount_minor - COALESCE(lag(version.amount_minor) OVER (
                   PARTITION BY version.note_id ORDER BY version.recorded_at, version.note_version), 0) AS difference
          FROM settlement_accounting.supplier_credit_note AS version
         WHERE version.tenant_id = $1) AS note
  JOIN settlement_accounting.audited_payable AS payable
    ON payable.tenant_id = note.tenant_id AND payable.payable_id = note.payable_id` + payableCostJoinSQL + `
 WHERE payable.legal_entity = $2 AND note.difference <> 0
   AND ` + inVoucherWindow(bookDay("note.issued_at"), "note.issued_at") + `
   AND ` + voucherSourceFree(domain.SourceSupplierCreditNote, "note.reference") + `
 ORDER BY note.issued_at, note.reference LIMIT $7`

// 追偿认可只存最新的数，对方改口就地改写，所以每次取的是它与已出凭证那部分的差；换了币种的，旧币种冲到零、新币种另记。
// 键里带上取差时已出的数：作废中间某一批之后同一次答复会再差出一笔，不能撞上还在册的那一条。
var recoveryVoucherSQL = `
WITH booked AS (
	SELECT document AS matter, currency, SUM(amount_minor)::bigint AS minor
	  FROM settlement_accounting.voucher_source
	 WHERE tenant_id = $1 AND source_kind = '` + string(domain.SourceRecovery) + `' AND NOT released
	 GROUP BY document, currency
), changed AS (
	SELECT standing.acknowledgement_id AS matter, standing.response_sequence, standing.counterparty_ref, standing.responded_at, held.currency,
	       CASE WHEN held.currency = standing.currency THEN standing.acknowledged_minor ELSE 0 END - COALESCE(booked.minor, 0) AS minor,
	       COALESCE(booked.minor, 0) AS already
	  FROM settlement_accounting.recovery_acknowledgement AS standing
	 CROSS JOIN LATERAL (
	       SELECT standing.currency
	       UNION
	       SELECT earlier.currency FROM booked AS earlier WHERE earlier.matter = standing.acknowledgement_id) AS held(currency)
	  LEFT JOIN booked ON booked.matter = standing.acknowledgement_id AND booked.currency = held.currency
	 WHERE standing.tenant_id = $1 AND standing.legal_entity_id = $2
)
SELECT matter || '#' || response_sequence || '#' || currency || '#' || already, matter, ` + bookDay("responded_at") + `::text, counterparty_ref,
       currency, minor
  FROM changed
 WHERE minor <> 0 AND ` + inVoucherWindow(bookDay("responded_at"), "responded_at") + `
 ORDER BY responded_at, matter, currency LIMIT $7`

// fundsHoldersSQL 把每笔资金指到的往来单位收成一行：指到几家、是哪一家法人的哪一方、客户还是供应商。对账单、账户、应付、贷项与
// 赔付都经结算账户落到往来单位，追偿认可自己带着责任方。
const fundsHoldersSQL = `
holder AS (
	SELECT mapping.fact_id, account.legal_entity_id, account.counterparty_id AS party,
	       CASE account.direction WHEN 'RECEIVABLE' THEN 'CUSTOMER' ELSE 'SUPPLIER' END AS side
	  FROM settlement_accounting.funds_mapping AS mapping
	  LEFT JOIN settlement_accounting.customer_statement AS statement
	    ON mapping.target_kind = 'STATEMENT' AND statement.tenant_id = mapping.tenant_id AND statement.statement_number = mapping.target_ref
	  LEFT JOIN settlement_accounting.supplier_credit_note AS note
	    ON mapping.target_kind = 'CREDIT_NOTE' AND note.tenant_id = mapping.tenant_id AND note.note_id = mapping.target_ref
	  LEFT JOIN settlement_accounting.audited_payable AS payable
	    ON mapping.target_kind = 'PAYABLE' AND payable.tenant_id = mapping.tenant_id AND payable.payable_id = mapping.target_ref
	  LEFT JOIN settlement_accounting.claim_compensation AS compensation
	    ON mapping.target_kind = 'CUSTOMER_COMPENSATION' AND compensation.tenant_id = mapping.tenant_id
	   AND compensation.compensation_id = mapping.target_ref
	  JOIN settlement_accounting.settlement_account AS account
	    ON account.tenant_id = mapping.tenant_id
	   AND account.account_id = CASE mapping.target_kind
	           WHEN 'ACCOUNT' THEN mapping.target_ref
	           ELSE COALESCE(statement.account_id, note.account_id, payable.account_id, compensation.account_id) END
	 WHERE mapping.tenant_id = $1
	UNION ALL
	SELECT mapping.fact_id, recovery.legal_entity_id, recovery.counterparty_ref, 'SUPPLIER'
	  FROM settlement_accounting.funds_mapping AS mapping
	  JOIN settlement_accounting.recovery_acknowledgement AS recovery
	    ON recovery.tenant_id = mapping.tenant_id AND recovery.acknowledgement_id = mapping.target_ref
	 WHERE mapping.tenant_id = $1 AND mapping.target_kind = 'RECOVERY_ACKNOWLEDGEMENT'
	UNION ALL
	SELECT mapping.fact_id, '', '', 'PRINCIPAL'
	  FROM settlement_accounting.funds_mapping AS mapping
	 WHERE mapping.tenant_id = $1 AND mapping.target_kind = 'COLLECTED_PRINCIPAL'
), held AS (
	SELECT fact_id, count(DISTINCT (legal_entity_id, party, side)) AS holders, min(party) AS party, min(side) AS side,
	       bool_or(legal_entity_id = $2) AS mine, bool_or(side = 'PRINCIPAL') AS principal
	  FROM holder GROUP BY fact_id
)`

const fundsBlockedSQL = `CASE WHEN held.fact_id IS NULL THEN '` + string(domain.GapFundsUnmapped) + `'
            WHEN held.principal THEN '` + string(domain.GapFundsPrincipal) + `'
            WHEN held.holders > 1 THEN '` + string(domain.GapFundsSplit) + `' ELSE '' END`

// 没指到任何一方的到账说不出是哪家法人的，每个账套都列出来；指了就只归那一家。更正过的只记与它更正那一版的差额，业务日仍是钱动的那天。
var fundsVoucherSQL = `
WITH ` + fundsHoldersSQL + `
SELECT fact.fact_id || '/' || fact.version, fact.fact_id, ` + bookDay("fact.occurred_at") + `::text, COALESCE(held.party, ''),
       COALESCE(held.side, ''), fact.currency, fact.amount_minor - COALESCE(earlier.amount_minor, 0), fact.kind, fact.source_ref,
       ` + fundsBlockedSQL + `, NULL::text
  FROM settlement_accounting.external_funds_fact_version AS fact
  LEFT JOIN held ON held.fact_id = fact.fact_id
  LEFT JOIN settlement_accounting.external_funds_fact_version AS earlier
    ON earlier.tenant_id = fact.tenant_id AND earlier.fact_id = fact.fact_id AND earlier.version = fact.corrects
 WHERE fact.tenant_id = $1 AND fact.kind <> 'PAYMENT_FAILED' AND (held.fact_id IS NULL OR held.mine OR held.principal)
   AND fact.amount_minor <> COALESCE(earlier.amount_minor, 0)
   AND ` + inVoucherWindow(bookDay("fact.occurred_at"), "fact.occurred_at") + `
   AND ` + voucherSourceFree(domain.SourceFunds, "fact.fact_id || '/' || fact.version") + `
 ORDER BY fact.occurred_at, fact.fact_id, fact.version LIMIT $7`

func applicationVoucherSQL(kind domain.VoucherSourceKind, at string) string {
	return `
WITH ` + fundsHoldersSQL + `
SELECT application.application_id, application.fact_id, ` + bookDay(at) + `::text, held.party, held.side, application.currency, 0::bigint,
       fact.kind, fact.source_ref, ` + fundsBlockedSQL + `, application.allocations::text
  FROM settlement_accounting.settlement_application AS application
  JOIN held ON held.fact_id = application.fact_id
 CROSS JOIN LATERAL (
       SELECT version.kind, version.source_ref
         FROM settlement_accounting.external_funds_fact_version AS version
        WHERE version.tenant_id = application.tenant_id AND version.fact_id = application.fact_id
        ORDER BY version.recorded_at DESC LIMIT 1) AS fact
 WHERE application.tenant_id = $1 AND held.mine AND ` + at + ` IS NOT NULL
   AND ` + inVoucherWindow(bookDay(at), at) + `
   AND ` + voucherSourceFree(kind, "application.application_id") + `
 ORDER BY ` + at + `, application.application_id LIMIT $7`
}

func (repository *VoucherSources) UnvouchedSources(
	ctx context.Context, tenant domain.TenantID, query ports.VoucherSourceQuery,
) ([]domain.VoucherSource, error) {
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("unvouched sources: %w", err)
	}
	var sources []domain.VoucherSource
	for _, window := range query.Windows {
		read := func(sql string, scan func(pgx.Rows) (domain.VoucherSource, error)) error {
			rows, err := querier.Query(ctx, sql, tenant.String(), query.LegalEntity.String(), query.Timezone, query.Until,
				window.FromDay, window.FromAt.UTC(), query.Limit)
			if err != nil {
				return err
			}
			defer rows.Close()
			for rows.Next() {
				source, err := scan(rows)
				if err != nil {
					return err
				}
				sources = append(sources, source)
			}
			return rows.Err()
		}
		for _, step := range voucherSourceSteps(window.Kind) {
			if err := read(step.sql, step.scan); err != nil {
				return nil, fmt.Errorf("unvouched sources %s: %w", window.Kind, err)
			}
		}
	}
	return sources, nil
}

type voucherSourceStep struct {
	sql  string
	scan func(pgx.Rows) (domain.VoucherSource, error)
}

func voucherSourceSteps(kind domain.VoucherKind) []voucherSourceStep {
	switch kind {
	case domain.VoucherReceivable:
		return []voucherSourceStep{{chargeVoucherSQL, scanChargeSource}, {adjustmentVoucherSQL, scanAdjustmentSource}}
	case domain.VoucherCompensation:
		return []voucherSourceStep{
			{compensationVoucherSQL(domain.SourceCompensation, "compensation.decided_at"), scanCompensationSource(false)},
			{compensationVoucherSQL(domain.SourceCompensationSuperseded, "compensation.superseded_at"), scanCompensationSource(true)},
		}
	case domain.VoucherPayable:
		return []voucherSourceStep{{payableVoucherSQL, scanPayableSource}, {creditNoteVoucherSQL, scanCreditNoteSource}}
	case domain.VoucherRecovery:
		return []voucherSourceStep{{recoveryVoucherSQL, scanRecoverySource}}
	case domain.VoucherFunds:
		return []voucherSourceStep{
			{fundsVoucherSQL, scanFundsSource(domain.SourceFunds)},
			{applicationVoucherSQL(domain.SourceApplication, "application.applied_at"), scanFundsSource(domain.SourceApplication)},
			{applicationVoucherSQL(domain.SourceApplicationReversal, "application.reversed_at"), scanFundsSource(domain.SourceApplicationReversal)},
		}
	}
	return nil
}

func scanChargeSource(rows pgx.Rows) (domain.VoucherSource, error) {
	var charge, date, party, currency, evaluation string
	var minor int64
	var codes []string
	if err := rows.Scan(&charge, &date, &party, &currency, &minor, &evaluation, &codes); err != nil {
		return domain.VoucherSource{}, err
	}
	return domain.ChargeVoucherSource(charge, date, party, currency, minor, evaluation, codes...), nil
}

func scanAdjustmentSource(rows pgx.Rows) (domain.VoucherSource, error) {
	var adjustment, date, party, currency, evaluation, prior string
	var minor int64
	var codes []string
	if err := rows.Scan(&adjustment, &date, &party, &currency, &minor, &evaluation, &prior, &codes); err != nil {
		return domain.VoucherSource{}, err
	}
	return domain.AdjustmentVoucherSource(adjustment, date, party, currency, minor, evaluation, prior, codes...), nil
}

func scanCompensationSource(superseded bool) func(pgx.Rows) (domain.VoucherSource, error) {
	return func(rows pgx.Rows) (domain.VoucherSource, error) {
		var compensation, date, party, currency string
		var minor int64
		var payout bool
		if err := rows.Scan(&compensation, &date, &party, &currency, &minor, &payout); err != nil {
			return domain.VoucherSource{}, err
		}
		return domain.CompensationVoucherSource(compensation, date, party, currency, minor, payout, superseded), nil
	}
}

func scanPayableSource(rows pgx.Rows) (domain.VoucherSource, error) {
	var payable, document, date, party, currency, evaluation, feeItem string
	var minor int64
	if err := rows.Scan(&payable, &document, &date, &party, &currency, &minor, &evaluation, &feeItem); err != nil {
		return domain.VoucherSource{}, err
	}
	return domain.PayableVoucherSource(payable, document, date, party, currency, minor, evaluation, feeItem), nil
}

func scanCreditNoteSource(rows pgx.Rows) (domain.VoucherSource, error) {
	var note, date, party, currency, evaluation, feeItem string
	var minor int64
	if err := rows.Scan(&note, &date, &party, &currency, &minor, &evaluation, &feeItem); err != nil {
		return domain.VoucherSource{}, err
	}
	return domain.CreditNoteVoucherSource(note, date, party, currency, minor, evaluation, feeItem), nil
}

func scanRecoverySource(rows pgx.Rows) (domain.VoucherSource, error) {
	var reference, matter, date, party, currency string
	var minor int64
	if err := rows.Scan(&reference, &matter, &date, &party, &currency, &minor); err != nil {
		return domain.VoucherSource{}, err
	}
	source := domain.RecoveryVoucherSource(reference, date, party, currency, minor)
	source.Document = matter
	return source, nil
}

type voucherAllocationRow struct {
	Direction   string `json:"direction"`
	TargetKind  string `json:"targetKind"`
	AmountMinor int64  `json:"amountMinor"`
}

func scanFundsSource(kind domain.VoucherSourceKind) func(pgx.Rows) (domain.VoucherSource, error) {
	return func(rows pgx.Rows) (domain.VoucherSource, error) {
		var reference, fact, date, party, side, currency, factKind, origin, blocked string
		var minor int64
		var raw *string
		if err := rows.Scan(&reference, &fact, &date, &party, &side, &currency, &minor, &factKind, &origin, &blocked, &raw); err != nil {
			return domain.VoucherSource{}, err
		}
		if blocked != "" {
			return domain.VoucherSource{
				Kind: kind, Reference: reference, Document: fact, Date: date, Party: party, Currency: currency, Minor: minor,
				Blocked: domain.VoucherGapCause(blocked),
			}, nil
		}
		parsed, err := fundsFactKindFrom(factKind)
		if err != nil {
			return domain.VoucherSource{}, err
		}
		partySide := domain.VoucherPartySide(side)
		movement, moved := domain.NewFundsMovement(fact, origin, parsed, partySide)
		if !moved {
			return domain.VoucherSource{}, fmt.Errorf("funds fact %s: kind %s moves no money", fact, factKind)
		}
		if raw == nil {
			return domain.FundsVoucherSource(movement, reference, date, party, partySide, currency, minor), nil
		}
		var stored []voucherAllocationRow
		if err := json.Unmarshal([]byte(*raw), &stored); err != nil {
			return domain.VoucherSource{}, fmt.Errorf("application %s allocations: %w", reference, err)
		}
		allocations := make([]domain.SettlementAllocation, 0, len(stored))
		for _, row := range stored {
			target, err := settlementTargetKindFrom(row.TargetKind)
			if err != nil {
				return domain.VoucherSource{}, fmt.Errorf("application %s allocations: %w", reference, err)
			}
			direction := domain.AllocationDebit
			if row.Direction == domain.AllocationCredit.String() {
				direction = domain.AllocationCredit
			}
			allocations = append(allocations, domain.SettlementAllocation{TargetKind: target, Direction: direction, AmountMinor: row.AmountMinor})
		}
		return domain.ApplicationVoucherSource(movement, reference, date, party, partySide, currency, allocations,
			kind == domain.SourceApplicationReversal), nil
	}
}
