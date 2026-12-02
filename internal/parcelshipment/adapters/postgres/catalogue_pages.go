package postgres

import (
	"context"
	"fmt"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// queueBacklog 是带计数的待办队列那一格积压数（票 catalogue-read-pagination-rollout spec「已带计数与 truncated 的待办队列保留这两格」）：整个队列的行数，不随筛选与
// q 变。本次没有任何条件时它就是 total，不多数一次；有条件时另数一次只带固定条件的。countSQL 只收租户一个参数。
func queueBacklog(
	ctx context.Context,
	querier bentopg.Querier,
	query cataloguepage.Query,
	total int64,
	countSQL string,
	args []any,
) (int, error) {
	if len(query.Filters) == 0 && query.Keyword == "" {
		return int(total), nil
	}
	var backlog int
	if err := querier.QueryRow(ctx, countSQL, args...).Scan(&backlog); err != nil {
		return 0, fmt.Errorf("count backlog: %w", err)
	}
	return backlog, nil
}

// customerScopedQueue 把读作用域并进一只待办队列的固定条件。fixed 以 $1 为租户；作用域按客户账户收窄时再并上 visible（以 $2
// 为看得见的客户账户集）。账户集为空时 ANY 不匹配任何行：那是什么都看不见，不是全部（ADR-0385 决定二）。交回的条件与参数同时
// 给取页、总数与积压数三句用，三句看到的是同一个范围。
func customerScopedQueue(scope domain.ShipmentReadScope, fixed, visible string) (string, []any) {
	args := []any{scope.TenantID().String()}
	accounts, restricted := visibleAccountValues(scope)
	if !restricted {
		return fixed, args
	}
	return fixed + "\n\t\t   AND " + visible, append(args, accounts)
}

// visibleAccountValues 把读作用域里看得见的客户账户取成能进 ANY 的一列值；restricted 为假是不按客户账户收窄。
func visibleAccountValues(scope domain.ShipmentReadScope) (values []string, restricted bool) {
	accounts, restricted := scope.RestrictedAccounts()
	if !restricted {
		return nil, false
	}
	values = make([]string, len(accounts))
	for index, account := range accounts {
		values[index] = account.String()
	}
	return values, true
}

// parcelOfVisibleCustomer 是只带包裹号的行按客户账户收窄的那一条：包裹所属的委托的客户账户落在 accounts 那个占位里。alias 是
// 行的别名，它要有 tenant_id 与 parcel_id 两列。不限委托状态：包裹标识按委托铸，一件包裹不会落在两个客户名下。
func parcelOfVisibleCustomer(alias, accounts string) string {
	return parcelExpressionOfVisibleCustomer(alias+".tenant_id", alias+".parcel_id", accounts)
}

// parcelExpressionOfVisibleCustomer 同上，包裹号与租户各取自一个表达式：面单这一族的包裹号在快照的数组里、在清单行的 parcel
// 列上、在择优决定的 parcel_ref 上，没有一个叫 parcel_id。tenant 不能写成不带别名的 tenant_id——子查询里它会被解成 s 自己的。
func parcelExpressionOfVisibleCustomer(tenant, parcel, accounts string) string {
	return `EXISTS (
		       SELECT 1
		         FROM parcel_shipment.shipment_request s
		        WHERE s.tenant_id = ` + tenant + `
		          AND s.declared_parcel_ids @> ARRAY[` + parcel + `]::text[]
		          AND s.customer_account_id = ANY(` + accounts + `))`
}
