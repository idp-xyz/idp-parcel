package postgres

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// SegmentEntries 实现 ports.SegmentEntryView：读交接册上登记方声明进这一段（declared_segment）的那几版。只读。
type SegmentEntries struct {
	db *bentopg.DB
}

func NewSegmentEntries(db *bentopg.DB) (*SegmentEntries, error) {
	if db == nil {
		return nil, fmt.Errorf("transport fulfillment postgres: db is nil")
	}
	return &SegmentEntries{db: db}, nil
}

var _ ports.SegmentEntryView = (*SegmentEntries)(nil)

// LoadSegmentEntry 取声明进这一段的交接里最后登的一份。更正承继前版的段声明，所以最后登的那一份就是在册的节点。
func (entries *SegmentEntries) LoadSegmentEntry(
	ctx context.Context,
	tenant domain.TenantID,
	segment domain.FulfillmentSegmentReference,
	object domain.CarriedObjectReference,
) (ports.SegmentEntry, bool, error) {
	none := ports.SegmentEntry{}
	querier, err := entries.db.ReadExecutor(ctx)
	if err != nil {
		return none, false, fmt.Errorf("load segment entry: %w", err)
	}
	var releasing, onward string
	err = querier.QueryRow(ctx,
		`SELECT COALESCE(releasing_node, ''), COALESCE(onward_node, '')
		   FROM transport_fulfillment.transport_handover
		  WHERE tenant_id = $1 AND declared_segment = $2 AND object_ref = $3
		  ORDER BY recorded_at DESC
		  LIMIT 1`,
		tenant.String(), segment.String(), object.String(),
	).Scan(&releasing, &onward)
	if errors.Is(err, pgx.ErrNoRows) {
		return none, false, nil
	}
	if err != nil {
		return none, false, fmt.Errorf("load segment entry: %w", err)
	}
	entry := ports.SegmentEntry{}
	if releasing != "" {
		if entry.Releasing, err = domain.NewNetworkNodeReference(releasing); err != nil {
			return none, false, fmt.Errorf("load segment entry: releasing node: %w", err)
		}
		entry.HasReleasing = true
	}
	if onward != "" {
		if entry.Onward, err = domain.NewNetworkNodeReference(onward); err != nil {
			return none, false, fmt.Errorf("load segment entry: onward node: %w", err)
		}
		entry.HasOnward = true
	}
	return entry, true, nil
}
