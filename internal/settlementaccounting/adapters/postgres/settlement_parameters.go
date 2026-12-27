package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// SettlementParameters 是管理台「结算参数」页的读面：各本参数册按列原样读出，加上停着的计费。它只读，写入方仍是各册自己的
// 登记用例。
type SettlementParameters struct {
	db *bentopg.DB
}

func NewSettlementParameters(db *bentopg.DB) (*SettlementParameters, error) {
	if db == nil {
		return nil, fmt.Errorf("settlement accounting postgres: db is nil")
	}
	return &SettlementParameters{db: db}, nil
}

var _ ports.SettlementParameterRead = (*SettlementParameters)(nil)

// settlementParameterRegisters 是开在线登记口的那几本册与它们的表。表名写死在这里，不从请求来。费用项目目录、审核授权、越权升级上限、
// 会计科目与费用代码的科目读的是每个键最新一版的视图：改过的只列一行。
var settlementParameterRegisters = []struct{ register, table, order string }{
	{"settlement-account", "settlement_account", "direction, account_id"},
	{"supplier-payable-account", "supplier_payable_account", "supplier_id, legal_entity_id, currency"},
	{"pre-acceptance-estimate-adoption", "pre_acceptance_estimate_adoption", "account_id"},
	{"sell-billing-moment-adoption", "sell_billing_moment_adoption", "account_id"},
	{"shipment-billing-moment-adoption", "shipment_billing_moment_adoption", "account_id"},
	{"fee-item", "fee_item_current", "fee_item"},
	{"fee-item-mapping", "fee_item_mapping", "pricing_charge_code"},
	{"buy-evaluation-trigger", "buy_evaluation_trigger", "occurrence_reason, revision"},
	{"reweigh-adjustment-adoption", "reweigh_adjustment_adoption", "account_id"},
	{"charge-confirmation-condition", "charge_confirmation_condition", "fee_item"},
	{"final-outcome-charge-rate", "final_outcome_charge_rate", "fee_item, outcome_kind, revision"},
	{"charge-attribution", "charge_attribution", "fee_item"},
	{"settlement-moment", "settlement_moment", "moment"},
	{"statement-arrangement", "statement_arrangement", "account_id, revision"},
	{"statement-cycle", "statement_cycle", "account_id, since_date"},
	{"supplier-audit-authority", "supplier_audit_authority_current", "supplier_id, legal_entity_id"},
	{"audit-escalation-ceiling", "audit_escalation_ceiling_current", "supplier_id, legal_entity_id, currency"},
	{"operating-basis-adoption", "operating_basis_adoption", "recorded_at"},
	{"operating-conversion", "operating_conversion", "from_currency"},
	{"allocation-fee-item-rule", "allocation_fee_item_rule", "fee_item"},
	{"allocation-form", "allocation_form_choice", "rule_version"},
	{"ledger-account", "ledger_account_current", "account_code"},
	{"charge-code-ledger-account", "charge_code_ledger_account_current", "pricing_charge_code, side"},
}

// rowAsText 把一行读成「列名 → 串」：时刻经 to_jsonb 成 ISO 串，空格丢掉。租户与入库时刻不是这本册的内容，不出。
const rowAsText = `(SELECT jsonb_object_agg(key, value #>> '{}') FROM jsonb_each(to_jsonb(t) - 'tenant_id' - 'inserted_at')
                     WHERE jsonb_typeof(value) <> 'null')`

// billingStallsSQL 列还停着的计费，判据同 stalledEvaluationsSQL 的各支（发生项的那几支带版本，运营续办点名一版发生项要它）：发起停办之后还没有请求，
// 请求停下之后还没有续办出下一代。BUY 两支另排除发生项已失效的那一版：失效之后它不再是任何成本的来源，替代版本自有请求，
// 旧版挂在待处理里只会让人去补一个补了也续不动的参数。BUY 两支另带这一版发生项是哪一段（或哪个报关批次）、哪家供应商、照哪份协议
// 与哪几件货：只给一个发生项编号，看的人不知道该去改哪一处。发生项读不到就空着，这一行照列。
const billingStallsSQL = `
SELECT jsonb_build_object('source', 'SELL_INITIATION', 'subject', s.parcel_id, 'moment', s.billing_moment,
                          'account', s.settlement_account_id, 'cause', s.stop_cause, 'stoppedAt', s.stopped_at)
  FROM settlement_accounting.sell_evaluation_initiation_stall s
 WHERE s.tenant_id = $1 AND s.closed_at IS NULL{sell_initiation}
   AND NOT EXISTS (SELECT 1 FROM settlement_accounting.sell_evaluation_request r
                    WHERE r.tenant_id = s.tenant_id AND r.parcel_id = s.parcel_id AND r.billing_moment = s.billing_moment)
UNION ALL
SELECT jsonb_build_object('source', 'BUY_INITIATION', 'subject', b.occurrence_id, 'occurrenceVersion', b.occurrence_version,
                          'moment', b.occurrence_reason, 'cause', b.stop_cause, 'stoppedAt', b.stopped_at,
                          'agreement', b.agreement_ref) || {buy_initiation}
  FROM settlement_accounting.buy_evaluation_initiation_stall b
 WHERE b.tenant_id = $1
   AND NOT EXISTS (SELECT 1 FROM settlement_accounting.evaluation_request r
                    WHERE r.tenant_id = b.tenant_id AND r.occurrence_id = b.occurrence_id
                      AND r.occurrence_version = b.occurrence_version)
   AND NOT EXISTS (SELECT 1 FROM settlement_accounting.supplier_cost_occurrence_invalidation i
                    WHERE i.tenant_id = b.tenant_id AND i.occurrence_id = b.occurrence_id
                      AND i.invalidated_version = b.occurrence_version)
UNION ALL
SELECT jsonb_build_object('source', 'SELL_REQUEST', 'subject', q.parcel_id, 'moment', q.billing_moment,
                          'account', q.account_id, 'cause', q.stop_cause, 'stoppedAt', q.stopped_at)
  FROM settlement_accounting.sell_evaluation_request q
 WHERE q.tenant_id = $1 AND q.stop_cause IS NOT NULL{sell_request}
   AND NOT EXISTS (SELECT 1 FROM settlement_accounting.sell_evaluation_request n
                    WHERE n.tenant_id = q.tenant_id AND n.previous_request_id = q.request_id)
UNION ALL
SELECT jsonb_build_object('source', 'BUY_REQUEST', 'subject', q.occurrence_id, 'occurrenceVersion', q.occurrence_version,
                          'moment', q.occurrence_reason, 'cause', q.stop_cause, 'stoppedAt', q.stopped_at,
                          'agreement', q.agreement_ref) || {buy_request}
  FROM settlement_accounting.evaluation_request q
 WHERE q.tenant_id = $1 AND q.stop_cause IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM settlement_accounting.evaluation_request n
                    WHERE n.tenant_id = q.tenant_id AND n.previous_request_id = q.request_id)
   AND NOT EXISTS (SELECT 1 FROM settlement_accounting.supplier_cost_occurrence_invalidation i
                    WHERE i.tenant_id = q.tenant_id AND i.occurrence_id = q.occurrence_id
                      AND i.invalidated_version = q.occurrence_version)`

// stalledOccurrenceSQL 是一版发生项上给人认的几格，stall 是停着的那一行的别名。成员只带头一件与件数：一条干线上可以有上千件。
func stalledOccurrenceSQL(stall string) string {
	const onThisVersion = `x.tenant_id = {stall}.tenant_id AND x.occurrence_ref = {stall}.occurrence_id AND x.validity_version = {stall}.occurrence_version`
	return strings.ReplaceAll(`COALESCE((SELECT jsonb_build_object('scope', x.scope_ref, 'supplier', x.provider_ref)
                                      FROM `+chargeOccurrenceSource+` AS x WHERE `+onThisVersion+`), '{}'::jsonb)
                          || (SELECT jsonb_build_object('parcel', min(x.object_ref), 'parcels', count(*))
                                FROM `+chargeOccurrenceMemberSource+` AS x WHERE `+onThisVersion+`)`, "{stall}", stall)
}

// billingStallsVisibleTo 把 SELL 两支收窄到看得见的客户的包裹；BUY 两支是供应商一侧，不收窄。
func billingStallsVisibleTo(tenant domain.TenantID, visible domain.CustomerVisibility) (string, []any) {
	initiation, args := cutToVisible("", []any{tenant.String()}, visible, visibleParcelScope("s.parcel_id"))
	request, _ := cutToVisible("", []any{tenant.String()}, visible, visibleParcelScope("q.parcel_id"))
	return strings.NewReplacer("{sell_initiation}", initiation, "{sell_request}", request,
		"{buy_initiation}", stalledOccurrenceSQL("b"), "{buy_request}", stalledOccurrenceSQL("q")).Replace(billingStallsSQL), args
}

func (parameters *SettlementParameters) ListSettlementParameters(ctx context.Context, tenant domain.TenantID, visible domain.CustomerVisibility) ([]ports.SettlementParameterRow, error) {
	querier, err := parameters.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("list settlement parameters: %w", err)
	}
	var listed []ports.SettlementParameterRow
	read := func(register, sql string, args ...any) error {
		rows, err := querier.Query(ctx, sql, args...)
		if err != nil {
			return fmt.Errorf("list settlement parameters %s: %w", register, err)
		}
		defer rows.Close()
		for rows.Next() {
			var raw []byte
			if err := rows.Scan(&raw); err != nil {
				return fmt.Errorf("list settlement parameters %s: %w", register, err)
			}
			fields := map[string]string{}
			var decoded map[string]any
			if err := json.Unmarshal(raw, &decoded); err != nil {
				return fmt.Errorf("list settlement parameters %s: %w", register, err)
			}
			for key, value := range decoded {
				if value != nil {
					fields[key] = fmt.Sprint(value)
				}
			}
			listed = append(listed, ports.SettlementParameterRow{Register: register, Fields: fields})
		}
		return rows.Err()
	}
	for _, book := range settlementParameterRegisters {
		sql := fmt.Sprintf(`SELECT %s FROM settlement_accounting.%s t WHERE t.tenant_id = $1 ORDER BY %s`, rowAsText, book.table, book.order)
		if err := read(book.register, sql, tenant.String()); err != nil {
			return nil, err
		}
	}
	stalls, args := billingStallsVisibleTo(tenant, visible)
	if err := read("billing-stall", `SELECT row FROM (`+stalls+`) AS stalls(row) ORDER BY row->>'stoppedAt'`, args...); err != nil {
		return nil, err
	}
	return listed, nil
}
