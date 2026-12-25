package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
)

var _ ports.ChargeCodeUsageRead = (*ChargeCodes)(nil)

// ChargeCodeUsage 数每个代码此刻用在几处（ports.ChargeCodeUsageRead）。价卡这一半照选卡的读法：SQL 只按发布时的适用期预筛，
// 截止与退役由 selectsAt 按领域那一处折；码取 SettledChargeCodes，与结算要映射的那一份同源。仓储计费方案这一半照 SelectPlan：
// 每个范围取 at 之前最晚生效、同时点取最高版本的那一版。
//
// 一张快照重建不出方案时跳过它、不让整个目录读失败：数在用几处是给财务看哪些码要先归类，那一版在评价时自己会失败、自己报出来。
func (repository *ChargeCodes) ChargeCodeUsage(ctx context.Context, tenant domain.TenantID, at time.Time) (map[string]ports.ChargeCodeUsage, error) {
	fail := func(err error) (map[string]ports.ChargeCodeUsage, error) {
		return nil, fmt.Errorf("charge code usage: %w", err)
	}
	if tenant.String() == "" || at.IsZero() {
		return fail(fmt.Errorf("tenant and at are required"))
	}
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return fail(err)
	}
	usage := map[string]ports.ChargeCodeUsage{}

	rows, err := querier.Query(ctx,
		`SELECT `+priceCardRowColumns+`, `+priceCardClosureColumns+`
		   FROM parcel_pricing.price_card_version v
		  WHERE tenant_id = $1
		    AND effective_from <= $2
		    AND (effective_to IS NULL OR effective_to > $2)
		  ORDER BY plan_id, plan_version`,
		tenant.String(), at.UTC(),
	)
	if err != nil {
		return fail(err)
	}
	plans, sells := map[string]map[string]struct{}{}, map[string]map[string]struct{}{}
	note := func(into map[string]map[string]struct{}, code, plan string) {
		if into[code] == nil {
			into[code] = map[string]struct{}{}
		}
		into[code][plan] = struct{}{}
	}
	for rows.Next() {
		selectable, err := scanSelectablePriceCardRow(rows)
		if err != nil {
			rows.Close()
			return fail(err)
		}
		selects, err := selectable.selectsAt(at)
		if err != nil || !selects {
			continue
		}
		plan, err := selectable.plan(tenant)
		if err != nil {
			continue
		}
		for _, code := range plan.SettledChargeCodes() {
			note(plans, code, selectable.planID)
			if plan.Direction() == domain.PricingDirectionSell {
				note(sells, code, selectable.planID)
			}
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return fail(err)
	}
	for code, ids := range plans {
		entry := usage[code]
		entry.PriceCards, entry.SellPriceCards = len(ids), len(sells[code])
		usage[code] = entry
	}

	documents, err := querier.Query(ctx, `
		SELECT DISTINCT ON (scope) document
		  FROM parcel_pricing.warehouse_plan
		 WHERE tenant_id = $1 AND effective_from <= $2
		 ORDER BY scope, effective_from DESC, version DESC`,
		tenant.String(), at.UTC(),
	)
	if err != nil {
		return fail(err)
	}
	defer documents.Close()
	for documents.Next() {
		var raw []byte
		if err := documents.Scan(&raw); err != nil {
			return fail(err)
		}
		var plan domain.WarehousePlan
		if err := json.Unmarshal(raw, &plan); err != nil {
			continue
		}
		for _, code := range plan.ChargeCodes() {
			entry := usage[code]
			entry.WarehousePlans++
			usage[code] = entry
		}
	}
	if err := documents.Err(); err != nil {
		return fail(err)
	}
	return usage, nil
}
