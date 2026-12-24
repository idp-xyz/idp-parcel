package postgres

import (
	"context"
	"fmt"
	"strconv"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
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

// shipmentWordsOfParcel 是只带包裹号的行在 q 上多认的那一格：包裹所在委托的单据号与委托号。alias 的要求同 parcelOfVisibleCustomer。
func shipmentWordsOfParcel(alias string) string {
	return `(SELECT string_agg(concat_ws(' ', s.document_number, s.shipment_request_id), ' ')
		         FROM parcel_shipment.shipment_request s
		        WHERE s.tenant_id = ` + alias + `.tenant_id
		          AND s.state = ` + strconv.Itoa(int(domain.ShipmentRequestAccepted)) + `
		          AND s.declared_parcel_ids @> ARRAY[` + alias + `.parcel_id]::text[])`
}

// shipmentsOfParcels 按包裹读回它们各自所在的已接受委托；不在任何一票里的包裹没有这一格。作用域已由取行的那一句收过，这里只按租户取。
// 调用方须先读完并关掉取行的游标。
func shipmentsOfParcels(
	ctx context.Context,
	querier bentopg.Querier,
	tenant domain.TenantID,
	parcels []domain.DeclaredParcelID,
) (map[domain.DeclaredParcelID]ports.ParcelShipment, error) {
	shipments := make(map[domain.DeclaredParcelID]ports.ParcelShipment, len(parcels))
	if len(parcels) == 0 {
		return shipments, nil
	}
	asked := make([]string, len(parcels))
	for index, parcel := range parcels {
		asked[index] = parcel.String()
	}
	rows, err := querier.Query(ctx,
		`SELECT asked.parcel_id, s.shipment_request_id, s.customer_account_id, s.document_number, s.document_number_absence
		   FROM (SELECT DISTINCT parcel_id FROM unnest($2::text[]) AS given(parcel_id)) AS asked
		   JOIN parcel_shipment.shipment_request s
		     ON s.tenant_id = $1
		    AND s.state = `+strconv.Itoa(int(domain.ShipmentRequestAccepted))+`
		    AND s.declared_parcel_ids @> ARRAY[asked.parcel_id]`,
		tenant.String(), asked)
	if err != nil {
		return nil, fmt.Errorf("shipments of parcels: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var parcelRaw, requestRaw, accountRaw string
		var numbering documentNumberingColumns
		if err := rows.Scan(&parcelRaw, &requestRaw, &accountRaw, &numbering.number, &numbering.absence); err != nil {
			return nil, fmt.Errorf("shipments of parcels: %w", err)
		}
		parcel, err := domain.NewDeclaredParcelID(parcelRaw)
		if err != nil {
			return nil, fmt.Errorf("shipments of parcels: %w", err)
		}
		var shipment ports.ParcelShipment
		if shipment.ShipmentRequestID, err = domain.NewShipmentRequestID(requestRaw); err != nil {
			return nil, fmt.Errorf("shipments of parcels: %w", err)
		}
		if shipment.CustomerAccountID, err = domain.NewCustomerAccountID(accountRaw); err != nil {
			return nil, fmt.Errorf("shipments of parcels: %w", err)
		}
		if shipment.DocumentNumbering, err = numbering.numbering(); err != nil {
			return nil, fmt.Errorf("shipments of parcels: %w", err)
		}
		shipments[parcel] = shipment
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("shipments of parcels: %w", err)
	}
	return shipments, nil
}

// parcelOfVisibleCustomer 是只带包裹号的行按客户账户收窄的那一条：包裹所属的委托的客户账户落在 accounts 那个占位里。alias 是
// 行的别名，它要有 tenant_id 与 parcel_id 两列。
func parcelOfVisibleCustomer(alias, accounts string) string {
	return parcelExpressionOfVisibleCustomer(alias+".tenant_id", alias+".parcel_id", accounts)
}

// parcelExpressionOfVisibleCustomer 同上，包裹号与租户各取自一个表达式：面单这一族的包裹号在快照的数组里、在清单行的 parcel
// 列上、在择优决定的 parcel_ref 上，没有一个叫 parcel_id。tenant 不能写成不带别名的 tenant_id——子查询里它会被解成 s 自己的。
//
// 只在已接受的委托里找：带包裹号的这几册都是受理以后才有的行，而按包裹号找委托的索引只收已接受的，不写这一条会逐行扫全表。
func parcelExpressionOfVisibleCustomer(tenant, parcel, accounts string) string {
	return `EXISTS (
		       SELECT 1
		         FROM parcel_shipment.shipment_request s
		        WHERE s.tenant_id = ` + tenant + `
		          AND s.state = ` + strconv.Itoa(int(domain.ShipmentRequestAccepted)) + `
		          AND s.declared_parcel_ids @> ARRAY[` + parcel + `]::text[]
		          AND s.customer_account_id = ANY(` + accounts + `))`
}
