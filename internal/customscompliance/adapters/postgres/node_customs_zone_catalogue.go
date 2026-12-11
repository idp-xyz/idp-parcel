package postgres

import (
	"context"
	"fmt"
	"time"

	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/customscompliance/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
)

// 节点关务区域册（0024）的列表读面挂在 PortsPathsCatalogue 上：它与口岸、申报路径同在「口岸与申报路径」一页登，读也并在
// 这一页的分派里。读的就是登记册本表；点读口 NodeCustomsZonePointView 按节点与时点伺候准入判断，这里按租户上列全部版本，
// 区间判读留给读者。

// nodeCustomsZonePages 把 ports.NodeCustomsZonePages 落到列上。q 在节点与区域引用上做字面包含。
var nodeCustomsZonePages = ports.NodeCustomsZonePages.MustBind(cataloguepage.Columns{
	Sorts:    map[string]string{"node": "node_ref", "appliesFrom": "applies_from"},
	Identity: []string{"node_ref", "applies_from"},
	Keyword:  []string{"node_ref", "zone_ref"},
})

// scannedNodeCustomsZone 留着键（节点、生效起点）的原值：游标位置取自 ORDER BY 用的列。
type scannedNodeCustomsZone struct {
	entry       ports.NodeCustomsZoneCatalogueEntry
	node        string
	appliesFrom time.Time
}

func (catalogue *PortsPathsCatalogue) ListNodeCustomsZones(
	ctx context.Context,
	tenant domain.TenantID,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.NodeCustomsZoneCatalogueEntry], error) {
	fail := func(err error) (cataloguepage.Result[ports.NodeCustomsZoneCatalogueEntry], error) {
		return cataloguepage.Result[ports.NodeCustomsZoneCatalogueEntry]{}, fmt.Errorf("list node customs zones: %w", err)
	}
	const source = "customs_compliance.node_customs_zone"
	page, err := openPage(ctx, catalogue.db, nodeCustomsZonePages, query, limit, source, "tenant_id = $1", tenant.String())
	if err != nil {
		return fail(err)
	}
	rows, err := page.rows(ctx, "node_ref, applies_from, applies_until, zone_ref, registered_at, registered_by", source)
	if err != nil {
		return fail(err)
	}
	defer rows.Close()

	fetched := make([]scannedNodeCustomsZone, 0, limit+1)
	for rows.Next() {
		var (
			row                        scannedNodeCustomsZone
			zoneRaw                    string
			appliesUntil, registeredAt *time.Time
			registeredBy               *string
		)
		if err := rows.Scan(&row.node, &row.appliesFrom, &appliesUntil, &zoneRaw, &registeredAt, &registeredBy); err != nil {
			return fail(err)
		}
		node, err := domain.NewNetworkNodeReference(row.node)
		if err != nil {
			return fail(fmt.Errorf("rebuild node customs zone: %w", err))
		}
		zone, err := domain.NewCustomsZoneReference(zoneRaw)
		if err != nil {
			return fail(fmt.Errorf("rebuild node customs zone: %w", err))
		}
		row.entry.NodeCustomsZoneEntry = ports.NodeCustomsZoneEntry{Node: node, Zone: zone, AppliesFrom: row.appliesFrom.UTC()}
		if appliesUntil != nil {
			row.entry.AppliesUntil = appliesUntil.UTC()
		}
		// 0044 之前登的行两格皆 NULL，受控命令登的行登记人 NULL：零值照端口约定透出，不代填。
		if registeredAt != nil {
			row.entry.RegisteredAt = registeredAt.UTC()
		}
		if registeredBy != nil {
			row.entry.RegisteredBy = *registeredBy
		}
		fetched = append(fetched, row)
	}
	if err := rows.Err(); err != nil {
		return fail(err)
	}
	result, err := cataloguepage.Finish(query, fetched, limit, page.total,
		func(row scannedNodeCustomsZone, sortField string) cataloguepage.Position {
			appliesFrom := cataloguepage.FormatInstant(row.appliesFrom)
			value := row.node
			if sortField == "appliesFrom" {
				value = appliesFrom
			}
			return cataloguepage.Position{Value: value, Identity: []string{row.node, appliesFrom}}
		})
	if err != nil {
		return fail(err)
	}
	return pageEntries(result,
		func(row scannedNodeCustomsZone) ports.NodeCustomsZoneCatalogueEntry { return row.entry }), nil
}
