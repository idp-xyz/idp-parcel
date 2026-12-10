package postgres

import (
	"context"
	"fmt"

	"go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	"go.idp.xyz/idp-parcel/internal/networkrouting/ports"
)

// RegisterLegPricingZones 追加段计价区域（迁移 0019，ADR-0189 决定二）。写之前先核每一段都挂了成本依据、都还没登过区：
// 外键与主键会拦，但撞上会把调用方的整个事务打进中止态，登记方只拿到一段约束名；先读一遍就能答一个说得清补什么的错误。
//
// 先读后写要先锁住这一版线路的成本依据行：两笔同时登同一段时，没有锁两笔都读到「没登过」，后写的那笔撞主键答成裸错误。
// 锁取 FOR NO KEY UPDATE——两笔登记互斥，而写区域行时外键对同一批行取的共享锁不受它挡。拿到锁时前一笔已提交，读已登的
// 区读得到它，后一笔就照常答「已登过」。
func (catalog *NetworkCatalog) RegisterLegPricingZones(
	ctx context.Context,
	tenant domain.TenantID,
	lineCode string,
	version int32,
	zones []ports.LegPricingZone,
) error {
	executor, err := catalog.db.RequireExecutor(ctx)
	if err != nil {
		return fmt.Errorf("register leg pricing zones: %w", err)
	}
	rows, err := executor.Query(ctx,
		`SELECT segment_index
		   FROM network_routing.line_cost_basis
		  WHERE tenant_id = $1 AND line_code = $2 AND version = $3
		    FOR NO KEY UPDATE`,
		tenant.String(), lineCode, version,
	)
	if err != nil {
		return fmt.Errorf("register leg pricing zones: lock cost bases: %w", err)
	}
	based := make(map[int]bool)
	for rows.Next() {
		var segment int
		if err := rows.Scan(&segment); err != nil {
			rows.Close()
			return fmt.Errorf("register leg pricing zones: lock cost bases: %w", err)
		}
		based[segment] = true
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return fmt.Errorf("register leg pricing zones: lock cost bases: %w", err)
	}
	for _, zone := range zones {
		if !based[zone.SegmentIndex] {
			return fmt.Errorf("register leg pricing zones: segment %d: %w", zone.SegmentIndex, ports.ErrLegPricingZoneWithoutCostBasis)
		}
	}
	registered, err := catalog.LoadLegPricingZones(ctx, tenant, lineCode, version)
	if err != nil {
		return fmt.Errorf("register leg pricing zones: %w", err)
	}
	taken := make(map[int]bool, len(registered))
	for _, zone := range registered {
		taken[zone.SegmentIndex] = true
	}
	for _, zone := range zones {
		if taken[zone.SegmentIndex] {
			return fmt.Errorf("register leg pricing zones: segment %d: %w", zone.SegmentIndex, ports.ErrLegPricingZoneAlreadyRegistered)
		}
	}
	for _, zone := range zones {
		if _, err := executor.Exec(ctx,
			`INSERT INTO network_routing.line_leg_pricing_zone
				(tenant_id, line_code, version, segment_index, zone, basis_ref)
			 VALUES ($1, $2, $3, $4, $5, $6)`,
			tenant.String(), lineCode, version, zone.SegmentIndex, zone.Zone, zone.Basis,
		); err != nil {
			return fmt.Errorf("register leg pricing zones: %w", err)
		}
	}
	return nil
}

// LoadLegPricingZones 读回一条线路版本已登的段计价区域，按段号升序。没登即空列表不是错误：那几段计价答待判断。
func (catalog *NetworkCatalog) LoadLegPricingZones(
	ctx context.Context,
	tenant domain.TenantID,
	lineCode string,
	version int32,
) ([]ports.LegPricingZone, error) {
	querier, err := catalog.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("load leg pricing zones: %w", err)
	}
	rows, err := querier.Query(ctx,
		`SELECT segment_index, zone, basis_ref
		   FROM network_routing.line_leg_pricing_zone
		  WHERE tenant_id = $1 AND line_code = $2 AND version = $3
		  ORDER BY segment_index`,
		tenant.String(), lineCode, version,
	)
	if err != nil {
		return nil, fmt.Errorf("load leg pricing zones: %w", err)
	}
	defer rows.Close()
	zones := make([]ports.LegPricingZone, 0, 3)
	for rows.Next() {
		var zone ports.LegPricingZone
		if err := rows.Scan(&zone.SegmentIndex, &zone.Zone, &zone.Basis); err != nil {
			return nil, fmt.Errorf("load leg pricing zones: %w", err)
		}
		zones = append(zones, zone)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("load leg pricing zones: %w", err)
	}
	return zones, nil
}

// LoadLineLegs 一次取一页线路版本的逐段成本依据与段计价区域：两张表各一条查询，按（线路、版本）成对匹配，不逐版本各查。
func (catalog *NetworkCatalog) LoadLineLegs(
	ctx context.Context,
	tenant domain.TenantID,
	keys []ports.LineVersionKey,
) (map[ports.LineVersionKey]ports.LineLegs, error) {
	legs := make(map[ports.LineVersionKey]ports.LineLegs, len(keys))
	if len(keys) == 0 {
		return legs, nil
	}
	codes := make([]string, 0, len(keys))
	versions := make([]int32, 0, len(keys))
	for _, key := range keys {
		legs[key] = ports.LineLegs{}
		codes = append(codes, key.Code)
		versions = append(versions, key.Version)
	}
	querier, err := catalog.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("load line legs: %w", err)
	}

	bases, err := querier.Query(ctx,
		`SELECT line_code, version, segment_index, basis_kind, basis_ref
		   FROM network_routing.line_cost_basis
		  WHERE tenant_id = $1
		    AND (line_code, version) IN (SELECT * FROM unnest($2::text[], $3::int4[]))
		  ORDER BY line_code, version, segment_index`,
		tenant.String(), codes, versions,
	)
	if err != nil {
		return nil, fmt.Errorf("load line legs: cost bases: %w", err)
	}
	for bases.Next() {
		var key ports.LineVersionKey
		var basis ports.LineSegmentCostBasis
		var raw string
		if err := bases.Scan(&key.Code, &key.Version, &basis.SegmentIndex, &raw, &basis.Reference); err != nil {
			bases.Close()
			return nil, fmt.Errorf("load line legs: cost bases: %w", err)
		}
		kind, err := ports.LineCostBasisKindFrom(raw)
		if err != nil {
			bases.Close()
			return nil, fmt.Errorf("load line legs: cost bases: %w", err)
		}
		basis.Kind = kind
		entry := legs[key]
		entry.CostBases = append(entry.CostBases, basis)
		legs[key] = entry
	}
	bases.Close()
	if err := bases.Err(); err != nil {
		return nil, fmt.Errorf("load line legs: cost bases: %w", err)
	}

	zones, err := querier.Query(ctx,
		`SELECT line_code, version, segment_index, zone, basis_ref
		   FROM network_routing.line_leg_pricing_zone
		  WHERE tenant_id = $1
		    AND (line_code, version) IN (SELECT * FROM unnest($2::text[], $3::int4[]))
		  ORDER BY line_code, version, segment_index`,
		tenant.String(), codes, versions,
	)
	if err != nil {
		return nil, fmt.Errorf("load line legs: pricing zones: %w", err)
	}
	defer zones.Close()
	for zones.Next() {
		var key ports.LineVersionKey
		var zone ports.LegPricingZone
		if err := zones.Scan(&key.Code, &key.Version, &zone.SegmentIndex, &zone.Zone, &zone.Basis); err != nil {
			return nil, fmt.Errorf("load line legs: pricing zones: %w", err)
		}
		entry := legs[key]
		entry.Zones = append(entry.Zones, zone)
		legs[key] = entry
	}
	if err := zones.Err(); err != nil {
		return nil, fmt.Errorf("load line legs: pricing zones: %w", err)
	}
	return legs, nil
}
