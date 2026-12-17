package postgres

import (
	"context"
	"fmt"
	"sort"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

var _ ports.ParcelSupplierView = (*ParcelDirectFacts)(nil)

// SuppliersOfParcel 交出经手这件包裹的各家供应商。哪几次服务载有它，与算它的成本是同一套展开；报关费改由人凭原件登的，那一次服务照样
// 算数——钱记在哪一笔上，不改变是谁办的。
func (reader *ParcelDirectFacts) SuppliersOfParcel(
	ctx context.Context,
	tenant domain.TenantID,
	parcel domain.ParcelReference,
) ([]ports.ParcelSupplier, error) {
	querier, err := reader.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("suppliers of parcel: %w", err)
	}
	carrying, err := reader.occurrencesCarrying(ctx, querier, everyCandidateOccurrenceSQL, tenant, parcel.String())
	if err != nil {
		return nil, fmt.Errorf("suppliers of parcel: occurrences: %w", err)
	}
	ids, versions := make([]string, 0, len(carrying)), make([]string, 0, len(carrying))
	for key := range carrying {
		ids, versions = append(ids, key.id), append(versions, key.version)
	}

	type servedUnder struct{ supplier, agreement, legalEntity string }
	found := map[servedUnder]*ports.ParcelSupplier{}
	order := []servedUnder{}
	of := map[occurrenceKey]servedUnder{}
	rows, err := querier.Query(ctx, supplierServicesSQL, tenant.String(), ids, versions)
	if err != nil {
		return nil, fmt.Errorf("suppliers of parcel: services: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var (
			key     occurrenceKey
			row     servedUnder
			service ports.ParcelSupplierService
		)
		if err := rows.Scan(&key.id, &key.version, &row.supplier, &row.agreement, &row.legalEntity, &service.Reason, &service.Scope, &service.At); err != nil {
			return nil, fmt.Errorf("suppliers of parcel: services: %w", err)
		}
		service.At = service.At.UTC()
		if found[row] == nil {
			found[row] = &ports.ParcelSupplier{Supplier: row.supplier, Agreement: row.agreement, LegalEntity: row.legalEntity}
			order = append(order, row)
		}
		found[row].Services = append(found[row].Services, service)
		of[key] = row
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("suppliers of parcel: services: %w", err)
	}

	costs, err := querier.Query(ctx, expectedCostSQL, tenant.String(), ids, versions)
	if err != nil {
		return nil, fmt.Errorf("suppliers of parcel: costs: %w", err)
	}
	defer costs.Close()
	for costs.Next() {
		var (
			row  occurrenceAmount
			fee  *string
			cost ports.ParcelSupplierCost
		)
		if err := costs.Scan(&cost.Source, &cost.Currency, &cost.AmountMinor, &row.amount.At, &fee, &row.occurrence.id, &row.occurrence.version); err != nil {
			return nil, fmt.Errorf("suppliers of parcel: costs: %w", err)
		}
		if fee != nil {
			cost.FeeItem = *fee
		}
		supplier, current := of[row.occurrence]
		if !current {
			continue
		}
		members := carrying[row.occurrence]
		cost.Parcels = len(members.parcels)
		// 有认不出的实物，就说不准一共几件；至少不止这一件。
		if members.unresolved && cost.Parcels < 2 {
			cost.Parcels = 2
		}
		found[supplier].Costs = append(found[supplier].Costs, cost)
	}
	if err := costs.Err(); err != nil {
		return nil, fmt.Errorf("suppliers of parcel: costs: %w", err)
	}

	entered, err := querier.Query(ctx, supplierManualCostSQL, tenant.String(), parcel.String())
	if err != nil {
		return nil, fmt.Errorf("suppliers of parcel: entered costs: %w", err)
	}
	defer entered.Close()
	for entered.Next() {
		var (
			supplier string
			cost     ports.ParcelSupplierCost
		)
		if err := entered.Scan(&supplier, &cost.Source, &cost.FeeItem, &cost.Currency, &cost.AmountMinor, &cost.Parcels); err != nil {
			return nil, fmt.Errorf("suppliers of parcel: entered costs: %w", err)
		}
		// 凭原件登的费用只说是哪一家的，没说凭哪一版协议；记在它最近用的那一版名下，不拆也不重复记。
		for index := len(order) - 1; index >= 0; index-- {
			if order[index].supplier == supplier {
				found[order[index]].Costs = append(found[order[index]].Costs, cost)
				break
			}
		}
	}
	if err := entered.Err(); err != nil {
		return nil, fmt.Errorf("suppliers of parcel: entered costs: %w", err)
	}

	suppliers := make([]ports.ParcelSupplier, 0, len(order))
	for _, row := range order {
		sort.Slice(found[row].Costs, func(left, right int) bool { return found[row].Costs[left].Source < found[row].Costs[right].Source })
		suppliers = append(suppliers, *found[row])
	}
	return suppliers, nil
}

// supplierServicesSQL 取载有这件包裹的发生项（$2、$3 两列成对）里没被后一版更正、也没作废的那几版，先做的在前。
const supplierServicesSQL = `
SELECT occurrence.occurrence_ref,
       occurrence.validity_version,
       occurrence.provider_ref,
       occurrence.agreement_ref,
       occurrence.legal_entity_ref,
       occurrence.reason,
       occurrence.scope_ref,
       occurrence.occurred_at
  FROM ` + chargeOccurrenceSource + ` AS occurrence
  JOIN unnest($2::text[], $3::text[]) AS touched(occurrence_id, occurrence_version)
    ON touched.occurrence_id = occurrence.occurrence_ref
   AND touched.occurrence_version = occurrence.validity_version
 WHERE occurrence.tenant_id = $1
   AND occurrence.revision_kind IS DISTINCT FROM 'INVALIDATED'
   AND NOT EXISTS (
        SELECT 1
          FROM ` + chargeOccurrenceSource + ` AS later
         WHERE later.tenant_id = occurrence.tenant_id
           AND later.occurrence_ref = occurrence.occurrence_ref
           AND later.corrects_version = occurrence.validity_version
   )
 ORDER BY occurrence.occurred_at, occurrence.occurrence_ref`

// supplierManualCostSQL 取凭原件登在这件包裹上、没撤下的费用。
const supplierManualCostSQL = `
SELECT adjustment.supplier_ref,
       adjustment.version,
       adjustment.fee_item,
       adjustment.currency,
       adjustment.amount_minor,
       cardinality(adjustment.parcel_ids)
  FROM settlement_accounting.supplier_cost_adjustment AS adjustment
 WHERE adjustment.tenant_id = $1
   AND adjustment.parcel_ids @> ARRAY[$2]::text[]
   AND adjustment.withdrawn_at IS NULL
 ORDER BY adjustment.registered_at, adjustment.version`
