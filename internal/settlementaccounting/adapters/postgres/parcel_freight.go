package postgres

import (
	"context"
	"fmt"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// ParcelFreight 读一件包裹名下的客户费用：逐件计的，与按整票计、成员里有它的。整票计的交回同票有几件，不在这里分——分法是
// 经营核算的事，退客户多少运费不能照内部分摊来。
type ParcelFreight struct {
	db *bentopg.DB
}

func NewParcelFreight(db *bentopg.DB) (*ParcelFreight, error) {
	if db == nil {
		return nil, fmt.Errorf("settlement accounting postgres: db is nil")
	}
	return &ParcelFreight{db: db}, nil
}

var _ ports.ParcelFreightView = (*ParcelFreight)(nil)

func (reader *ParcelFreight) LoadParcelFreight(
	ctx context.Context,
	tenant domain.TenantID,
	parcel domain.ParcelReference,
) ([]domain.FreightCharge, error) {
	querier, err := reader.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("load parcel freight: %w", err)
	}
	rows, err := querier.Query(ctx,
		`WITH named AS (
		     SELECT formed.charge_id, 1 AS members
		       FROM settlement_accounting.sell_evaluation_request AS request
		       JOIN settlement_accounting.sell_request_charge AS formed USING (tenant_id, request_id)
		      WHERE request.tenant_id = $1 AND request.parcel_id = $2 AND request.state = 'FORMED'
		     UNION
		     SELECT formed.charge_id, cardinality(request.member_ids)
		       FROM settlement_accounting.shipment_sell_evaluation_request AS request
		       JOIN settlement_accounting.shipment_sell_request_charge AS formed USING (tenant_id, request_id)
		      WHERE request.tenant_id = $1 AND request.member_ids @> ARRAY[$2]::text[] AND request.state = 'FORMED')
		 SELECT charge.charge_id, charge.fee_item, charge.settlement_currency, charge.stage = 'CONFIRMED', named.members,
		        (charge.settlement_minor + COALESCE((
		            SELECT SUM(CASE adjustment.direction WHEN 'DEBIT' THEN adjustment.settlement_minor
		                                                 ELSE -adjustment.settlement_minor END)
		              FROM settlement_accounting.charge_adjustment AS adjustment
		             WHERE adjustment.tenant_id = charge.tenant_id
		               AND adjustment.charge_id = charge.charge_id
		               AND adjustment.settlement_currency = charge.settlement_currency), 0))::bigint
		   FROM named
		   JOIN settlement_accounting.customer_charge AS charge
		     ON charge.tenant_id = $1 AND charge.charge_id = named.charge_id
		  WHERE NOT EXISTS (
		        SELECT 1
		          FROM settlement_accounting.customer_charge_supersession AS superseded
		         WHERE superseded.tenant_id = charge.tenant_id AND superseded.charge_id = charge.charge_id)
		  ORDER BY charge.formed_at, charge.charge_id`,
		tenant.String(), parcel.String())
	if err != nil {
		return nil, fmt.Errorf("load parcel freight: %w", err)
	}
	defer rows.Close()
	var charges []domain.FreightCharge
	for rows.Next() {
		var (
			feeItem string
			charge  domain.FreightCharge
		)
		if err := rows.Scan(&charge.Charge, &feeItem, &charge.Currency, &charge.Confirmed, &charge.SharedCount, &charge.NetMinor); err != nil {
			return nil, fmt.Errorf("load parcel freight: %w", err)
		}
		if charge.FeeItem, err = domain.NewFeeItemReference(feeItem); err != nil {
			return nil, fmt.Errorf("load parcel freight: %w", err)
		}
		charges = append(charges, charge)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("load parcel freight: %w", err)
	}
	return charges, nil
}
