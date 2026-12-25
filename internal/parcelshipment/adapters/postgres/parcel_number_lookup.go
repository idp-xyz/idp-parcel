package postgres

import (
	"context"
	"fmt"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

var _ ports.ParcelNumberLookup = (*ShipmentRequestViews)(nil)

// LookUpParcelNumbers 按一组号码认包裹。四路各走自己的索引：包裹标识走已接受运单的成员倒排，运单号与委托标识走各自的唯一索引，外部标识走
// 号码索引再回到它那件包裹的运单。visible 声明成不物化：它被引用几次，缺省会先把这一户已接受的运单整张读出来。
func (views *ShipmentRequestViews) LookUpParcelNumbers(
	ctx context.Context,
	scope domain.ShipmentReadScope,
	numbers []string,
) ([]ports.ParcelNumberMatch, error) {
	if len(numbers) == 0 {
		return nil, nil
	}
	querier, err := views.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("look up parcel numbers: %w", err)
	}
	where, args, next := readScopeSQL(scope)
	rows, err := querier.Query(ctx, fmt.Sprintf(`
		WITH visible AS NOT MATERIALIZED (
		    SELECT tenant_id, shipment_request_id, document_number, customer_account_id, declared_parcel_ids
		      FROM parcel_shipment.shipment_request
		     WHERE %[1]s
		       AND state = %[2]d),
		asked AS (SELECT DISTINCT number FROM unnest($%[3]d::text[]) AS given(number)),
		matched AS (
		    SELECT asked.number, '%[4]s' AS kind, asked.number AS parcel_id, r.shipment_request_id, r.document_number, r.customer_account_id
		      FROM asked
		      JOIN visible r ON r.declared_parcel_ids @> ARRAY[asked.number]
		    UNION ALL
		    SELECT asked.number, '%[5]s', member.parcel_id, r.shipment_request_id, r.document_number, r.customer_account_id
		      FROM asked
		      JOIN visible r ON r.shipment_request_id = asked.number
		     CROSS JOIN LATERAL unnest(r.declared_parcel_ids) AS member(parcel_id)
		    UNION ALL
		    SELECT asked.number, '%[6]s', member.parcel_id, r.shipment_request_id, r.document_number, r.customer_account_id
		      FROM asked
		      JOIN visible r ON r.document_number = asked.number
		     CROSS JOIN LATERAL unnest(r.declared_parcel_ids) AS member(parcel_id)
		    UNION ALL
		    SELECT DISTINCT asked.number, relation.identifier_kind, relation.object_ref, r.shipment_request_id, r.document_number, r.customer_account_id
		      FROM asked
		      JOIN parcel_shipment.external_identifier_relation AS relation
		        ON relation.tenant_id = $1
		       AND relation.identifier_number = asked.number
		       AND relation.object_kind = 'PARCEL'
		      JOIN visible r ON r.declared_parcel_ids @> ARRAY[relation.object_ref]
		     WHERE NOT EXISTS (
		           SELECT 1
		             FROM parcel_shipment.external_identifier_relation_change AS change
		            WHERE change.tenant_id = relation.tenant_id
		              AND change.identifier_kind = relation.identifier_kind
		              AND change.allocator = relation.allocator
		              AND change.identifier_number = relation.identifier_number
		              AND change.object_ref = relation.object_ref
		              AND change.basis = relation.basis))
		SELECT matched.number, matched.kind, matched.parcel_id, matched.shipment_request_id, COALESCE(matched.document_number, ''), matched.customer_account_id,
		       EXISTS (
		           SELECT 1
		             FROM parcel_shipment.parcel_cancellation c
		            WHERE c.tenant_id = $1
		              AND c.parcel_id = matched.parcel_id
		              AND %[7]s)
		  FROM matched
		 ORDER BY matched.number, matched.kind, matched.shipment_request_id, matched.parcel_id`,
		where, domain.ShipmentRequestAccepted, next,
		ports.ParcelNumberIsParcelID, ports.ParcelNumberIsShipmentRequestID, ports.ParcelNumberIsDocumentNumber,
		effectiveCancellation),
		append(args, numbers)...)
	if err != nil {
		return nil, fmt.Errorf("look up parcel numbers: %w", err)
	}
	defer rows.Close()
	var matches []ports.ParcelNumberMatch
	for rows.Next() {
		var match ports.ParcelNumberMatch
		var kind, parcel, request, customer string
		if err := rows.Scan(&match.Number, &kind, &parcel, &request, &match.DocumentNumber, &customer, &match.Cancelled); err != nil {
			return nil, fmt.Errorf("look up parcel numbers: %w", err)
		}
		match.Kind = ports.ParcelNumberKind(kind)
		if match.Parcel, err = domain.NewDeclaredParcelID(parcel); err != nil {
			return nil, fmt.Errorf("look up parcel numbers: %w", err)
		}
		if match.ShipmentRequestID, err = domain.NewShipmentRequestID(request); err != nil {
			return nil, fmt.Errorf("look up parcel numbers: %w", err)
		}
		if match.CustomerAccountID, err = domain.NewCustomerAccountID(customer); err != nil {
			return nil, fmt.Errorf("look up parcel numbers: %w", err)
		}
		matches = append(matches, match)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("look up parcel numbers: %w", err)
	}
	return matches, nil
}
