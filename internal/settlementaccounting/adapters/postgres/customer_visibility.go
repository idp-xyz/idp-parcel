package postgres

import (
	"context"
	"fmt"
	"strconv"
	"strings"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// 本文件把「看得见哪些客户账户」落到账务各册上。账上记的是结算账户，不是货主客户账户；两者由结算政策接起来：应收账户固定一个
// 结算政策对象，政策的每一版写着它属于哪一版客户合同，合同关联客户账户。一个账户的政策各版落到几个客户账户时，全看得见才看得见；
// 接不上客户账户的只有看得见全部客户的人看得见。
//
// 各条件里租户恒为 $1，看得见的客户账户是 {customers} 那一格的参数。

// visibleAccountsSQL 是看得见的应收结算账户。政策版本接不上合同正文、合同没写客户账户都算看不见。
const visibleAccountsSQL = `(
	SELECT account.account_id
	  FROM settlement_accounting.settlement_account AS account
	 WHERE account.tenant_id = $1
	   AND account.direction = 'RECEIVABLE'
	   AND (SELECT bool_and(COALESCE(contract.customer_account_id = ANY({customers}), false))
	          FROM party_commercial.commercial_settlement_policy AS policy
	          LEFT JOIN party_commercial.customer_contract_content AS contract
	            ON contract.tenant_id = policy.tenant_id
	           AND contract.object_id || '/' || contract.version_label = policy.contract_label
	         WHERE policy.tenant_id = account.tenant_id
	           AND policy.object_id = account.settlement_policy_id
	           AND policy.legal_entity_ref = account.legal_entity_id
	           AND policy.counterparty_ref = account.counterparty_id))`

// visibleUnconfirmedChargesSQL 是费用行上还没有结算账户的那些里看得见的：账户从确认事实册或形成它的计费请求上取，几处都记着的要全看得见。
// 先整批求出再比对，不逐笔去找——那几张表按费用没有索引。
const visibleUnconfirmedChargesSQL = `(
	SELECT source.charge_id
	  FROM (SELECT charge_id, settlement_account_id AS account_id
	          FROM settlement_accounting.charge_confirmation_fact WHERE tenant_id = $1
	         UNION ALL
	        SELECT formed.charge_id, request.account_id
	          FROM settlement_accounting.sell_request_charge AS formed
	          JOIN settlement_accounting.sell_evaluation_request AS request USING (tenant_id, request_id) WHERE tenant_id = $1
	         UNION ALL
	        SELECT formed.charge_id, request.account_id
	          FROM settlement_accounting.shipment_sell_request_charge AS formed
	          JOIN settlement_accounting.shipment_sell_evaluation_request AS request USING (tenant_id, request_id) WHERE tenant_id = $1
	         UNION ALL
	        SELECT charge_id, account_id
	          FROM settlement_accounting.warehouse_charge_request WHERE tenant_id = $1 AND charge_id IS NOT NULL) AS source
	 GROUP BY source.charge_id
	HAVING bool_and(COALESCE(source.account_id IN ` + visibleAccountsSQL + `, false)))`

const (
	visibleChargeCondition = `CASE WHEN c.settlement_account_id IS NULL THEN c.charge_id IN ` + visibleUnconfirmedChargesSQL + `
		ELSE c.settlement_account_id IN ` + visibleAccountsSQL + ` END`
	visibleStatementCondition    = `s.account_id IN ` + visibleAccountsSQL
	visibleEstimateCondition     = `trace.account_id IN ` + visibleAccountsSQL
	visibleCompensationCondition = `c.customer_id = ANY({customers})`

	// visibleMappingTargetSQL 判映射 m 的目标：客户一侧的要看得见，供应商一侧的（应付、贷项、追偿认可、应付账户）不涉客户；代收
	// 本金说不出是哪家的。
	visibleMappingTargetSQL = `CASE m.target_kind
		WHEN 'STATEMENT' THEN EXISTS (
			SELECT 1
			  FROM settlement_accounting.customer_statement AS s
			 WHERE s.tenant_id = m.tenant_id AND s.statement_number = m.target_ref AND ` + visibleStatementCondition + `)
		WHEN 'ACCOUNT' THEN m.target_ref IN ` + visibleAccountsSQL + ` OR EXISTS (
			SELECT 1
			  FROM settlement_accounting.settlement_account AS payable
			 WHERE payable.tenant_id = m.tenant_id AND payable.account_id = m.target_ref AND payable.direction = 'PAYABLE')
		WHEN 'CUSTOMER_COMPENSATION' THEN EXISTS (
			SELECT 1
			  FROM settlement_accounting.claim_compensation AS c
			 WHERE c.tenant_id = m.tenant_id AND c.compensation_id = m.target_ref AND ` + visibleCompensationCondition + `)
		WHEN 'PAYABLE' THEN true
		WHEN 'CREDIT_NOTE' THEN true
		WHEN 'RECOVERY_ACKNOWLEDGEMENT' THEN true
		ELSE false
	END`

	// visibleFundsFactCondition 判资金事实 f：至少有一条映射，且每条的目标都看得见。
	visibleFundsFactCondition = `f.fact_id IN (
		SELECT m.fact_id
		  FROM settlement_accounting.funds_mapping AS m
		 WHERE m.tenant_id = $1
		 GROUP BY m.fact_id
		HAVING bool_and(` + visibleMappingTargetSQL + `))`
)

// visibleParcelScope 判经营结果的范围列 scope：范围是一件包裹，归它所属的委托。范围不是包裹、认不出委托的不出现。
func visibleParcelScope(scope string) string {
	return scope + ` IN (
		SELECT parcel.parcel_id
		  FROM parcel_shipment.shipment_request AS request
		 CROSS JOIN LATERAL unnest(request.declared_parcel_ids) AS parcel(parcel_id)
		 WHERE request.tenant_id = $1
		 GROUP BY parcel.parcel_id
		HAVING bool_and(request.customer_account_id = ANY({customers})))`
}

// visibleAllocationCondition 判一笔分摊：份额给到的每件包裹都看得见才列。份额之比就是权重之比，按收入分摊时权重是各件的客户费用，
// 只露一部分也能推出别家的。没有份额、或份额给的不是包裹的说不出是哪家的。
var visibleAllocationCondition = `(SELECT bool_and(COALESCE(` + visibleParcelScope(`portion->>'target'`) + `, false))
	   FROM jsonb_array_elements(portions) AS portion)`

// cutToVisible 把可见条件接在固定条件后面，并把看得见的客户账户添进参数。看得见全部客户的不加条件。args 里的头一格须是租户。
func cutToVisible(base string, args []any, visibility domain.CustomerVisibility, condition string) (string, []any) {
	if visibility.All() {
		return base, args
	}
	cut := append(append([]any{}, args...), visibility.Accounts())
	return base + " AND " + strings.ReplaceAll(condition, "{customers}", "$"+strconv.Itoa(len(cut))), cut
}

// CustomerObjects 实现 ports.CustomerObjectView。
type CustomerObjects struct {
	db *bentopg.DB
}

var _ ports.CustomerObjectView = (*CustomerObjects)(nil)

func NewCustomerObjects(db *bentopg.DB) (*CustomerObjects, error) {
	if db == nil {
		return nil, fmt.Errorf("settlement accounting postgres: db is nil")
	}
	return &CustomerObjects{db: db}, nil
}

// customerObjectQueries 是各种对象「在册的那一行看不看得见」，$2 是标识，索赔另有 $3 索赔项。不在册不出行。
var customerObjectQueries = map[ports.CustomerObjectKind]string{
	ports.CustomerObjectAccount: `SELECT a.account_id IN ` + visibleAccountsSQL + `
		FROM settlement_accounting.settlement_account AS a WHERE a.tenant_id = $1 AND a.account_id = $2`,
	ports.CustomerObjectCharge: `SELECT ` + visibleChargeCondition + `
		FROM settlement_accounting.customer_charge AS c WHERE c.tenant_id = $1 AND c.charge_id = $2`,
	ports.CustomerObjectAdjustment: `SELECT ` + visibleChargeCondition + `
		FROM settlement_accounting.charge_adjustment AS adjustment
		JOIN settlement_accounting.customer_charge AS c ON c.tenant_id = adjustment.tenant_id AND c.charge_id = adjustment.charge_id
		WHERE adjustment.tenant_id = $1 AND adjustment.adjustment_id = $2`,
	ports.CustomerObjectStatement: `SELECT ` + visibleStatementCondition + `
		FROM settlement_accounting.customer_statement AS s WHERE s.tenant_id = $1 AND s.statement_number = $2`,
	ports.CustomerObjectDispute: `SELECT ` + visibleStatementCondition + `
		FROM settlement_accounting.statement_dispute AS dispute
		JOIN settlement_accounting.customer_statement AS s ON s.tenant_id = dispute.tenant_id AND s.statement_number = dispute.statement_number
		WHERE dispute.tenant_id = $1 AND dispute.dispute_id = $2`,
	ports.CustomerObjectInclusion: `SELECT ` + visibleStatementCondition + `
		FROM settlement_accounting.subsequent_inclusion AS inclusion
		JOIN settlement_accounting.customer_statement AS s ON s.tenant_id = inclusion.tenant_id AND s.statement_number = inclusion.statement_number
		WHERE inclusion.tenant_id = $1 AND inclusion.inclusion_id = $2`,
	ports.CustomerObjectFundsFact: `SELECT ` + visibleFundsFactCondition + `
		FROM settlement_accounting.external_funds_fact AS f WHERE f.tenant_id = $1 AND f.fact_id = $2`,
	ports.CustomerObjectFundsMapping: `SELECT ` + visibleMappingTargetSQL + `
		FROM settlement_accounting.funds_mapping AS m WHERE m.tenant_id = $1 AND m.mapping_id = $2`,
	ports.CustomerObjectFundsApplication: `SELECT ` + visibleFundsFactCondition + `
		FROM settlement_accounting.settlement_application AS f WHERE f.tenant_id = $1 AND f.application_id = $2`,
	ports.CustomerObjectCompensation: `SELECT ` + visibleCompensationCondition + `
		FROM settlement_accounting.claim_compensation AS c WHERE c.tenant_id = $1 AND c.compensation_id = $2`,
	ports.CustomerObjectParcel: `SELECT request.customer_account_id = ANY({customers})
		FROM parcel_shipment.shipment_request AS request WHERE request.tenant_id = $1 AND request.declared_parcel_ids @> ARRAY[$2]::text[]`,
	ports.CustomerObjectClaim: `SELECT claim.customer_ref = ANY({customers})
		FROM visibility_exception.claim_item AS claim WHERE claim.tenant_id = $1 AND claim.batch_ref = $2 AND claim.item_id = $3`,
}

func (objects *CustomerObjects) CustomerObjectsVisible(
	ctx context.Context,
	tenant domain.TenantID,
	visibility domain.CustomerVisibility,
	named []ports.CustomerObject,
) (bool, error) {
	if visibility.All() {
		return true, nil
	}
	querier, err := objects.db.ReadExecutor(ctx)
	if err != nil {
		return false, fmt.Errorf("customer objects visible: %w", err)
	}
	for _, object := range named {
		statement, known := customerObjectQueries[object.Kind]
		if !known {
			return false, fmt.Errorf("customer objects visible: unknown object kind %d", object.Kind)
		}
		args := []any{tenant.String(), object.Reference}
		if object.Kind == ports.CustomerObjectClaim {
			args = append(args, object.Item)
		}
		args = append(args, visibility.Accounts())
		statement = strings.ReplaceAll(statement, "{customers}", "$"+strconv.Itoa(len(args)))
		// 一件包裹可以落在几份委托里，其余对象至多一行；条件在库上可能是 NULL（一条映射都没有的资金事实），与看不见同义。
		var registered, visible bool
		if err := querier.QueryRow(ctx,
			`SELECT count(*) > 0, COALESCE(bool_and(COALESCE(found.visible, false)), false) FROM (`+statement+`) AS found(visible)`,
			args...).Scan(&registered, &visible); err != nil {
			return false, fmt.Errorf("customer objects visible: %w", err)
		}
		if registered && !visible || !registered && !object.Proposed {
			return false, nil
		}
	}
	return true, nil
}
