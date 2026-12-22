package postgres

import (
	"context"
	"fmt"

	"go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	"go.idp.xyz/idp-parcel/internal/networkrouting/ports"
)

var _ ports.CatalogVersionNumberRead = (*NetworkCatalog)(nil)

// numberedTables 是各册的版本表与身份列（与 network_catalog_list 的落列同一套）。服务日历的身份另带适用对象类别。
var numberedTables = map[ports.NumberedFamily]struct{ table, code string }{
	ports.NumberedNode:                   {"network_routing.logistics_node_version", "node_code"},
	ports.NumberedConnection:             {"network_routing.network_connection_version", "connection_code"},
	ports.NumberedLine:                   {"network_routing.line_version", "line_code"},
	ports.NumberedServiceArea:            {"network_routing.service_area_version", "area_code"},
	ports.NumberedServiceCalendar:        {"network_routing.service_calendar_version", "target_code"},
	ports.NumberedAvailabilityAdjustment: {"network_routing.availability_adjustment", "adjustment_code"},
	ports.NumberedRouteStrategy:          {"network_routing.route_strategy_version", "strategy_code"},
}

// TakenCatalogVersions 见 ports.CatalogVersionNumberRead。一个对象的版数是人登出来的，不分页。
func (catalog *NetworkCatalog) TakenCatalogVersions(
	ctx context.Context,
	tenant domain.TenantID,
	subject ports.VersionNumberingSubject,
) ([]int32, error) {
	const operation = "read taken catalog versions"
	target, known := numberedTables[subject.Family]
	if !known {
		return nil, fmt.Errorf("%s: unknown family %d", operation, subject.Family)
	}
	where := "tenant_id = $1 AND " + target.code + " = $2"
	args := []any{tenant.String(), subject.Code}
	if subject.Family == ports.NumberedServiceCalendar {
		if subject.TargetKind.String() == "" {
			return nil, fmt.Errorf("%s: service calendar subject needs a target kind", operation)
		}
		where += " AND target_kind = $3"
		args = append(args, subject.TargetKind.String())
	}
	querier, err := catalog.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", operation, err)
	}
	rows, err := querier.Query(ctx, "SELECT version FROM "+target.table+" WHERE "+where+" ORDER BY version", args...)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", operation, err)
	}
	defer rows.Close()
	taken := []int32{}
	for rows.Next() {
		var version int32
		if err := rows.Scan(&version); err != nil {
			return nil, fmt.Errorf("%s: %w", operation, err)
		}
		taken = append(taken, version)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("%s: %w", operation, err)
	}
	return taken, nil
}
