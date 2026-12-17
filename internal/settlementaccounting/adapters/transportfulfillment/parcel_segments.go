package transportfulfillment

import (
	"context"
	"fmt"
	"slices"

	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	saports "go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
	tfdomain "go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	tfports "go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// SegmentStandingSource 是运输履约的段册读口，由 *tfpostgres.SegmentCostStandings 满足。
type SegmentStandingSource interface {
	SegmentCostStandingsOfObjects(ctx context.Context, tenant tfdomain.TenantID, objects []string) ([]tfports.SegmentCostStanding, error)
	SegmentParticipants(ctx context.Context, tenant tfdomain.TenantID, segment string) ([]tfports.SegmentParticipant, error)
}

// HolderUnitSource 交回曾经装过一件包裹的集运单元，由 *sapostgres.ParcelDirectFacts 满足。
type HolderUnitSource interface {
	HolderUnits(ctx context.Context, tenant sadomain.TenantID, parcel sadomain.ParcelReference) ([]string, error)
}

// ParcelSegments 实现 saports.ParcelSegmentsView：一件包裹走过哪几段，问的是运输履约的有效参与——包裹自己进的段，加上装着
// 它的集运单元进的段（单元进段那一刻确实装着这一件才算，按时刻展开与发生项同一套问法）。
type ParcelSegments struct {
	standings SegmentStandingSource
	holders   HolderUnitSource
	units     saports.UnitParcelsView
}

var _ saports.ParcelSegmentsView = (*ParcelSegments)(nil)

func NewParcelSegments(standings SegmentStandingSource, holders HolderUnitSource, units saports.UnitParcelsView) (*ParcelSegments, error) {
	if standings == nil || holders == nil || units == nil {
		return nil, fmt.Errorf("settlement accounting transportfulfillment adapter: segment standings, holder units and unit parcels are all required")
	}
	return &ParcelSegments{standings: standings, holders: holders, units: units}, nil
}

// SegmentsOfParcel 按段号升序交回这件包裹走过的各段。同一段里经几个对象走过的，关段、采用与自营声明是段上的、各行一样；离段与运费
// 的答复任一个对象缺一样就算缺。
func (view *ParcelSegments) SegmentsOfParcel(
	ctx context.Context,
	tenant sadomain.TenantID,
	parcel sadomain.ParcelReference,
) ([]saports.ParcelSegment, error) {
	tfTenant, err := tfdomain.NewTenantID(tenant.String())
	if err != nil {
		return nil, fmt.Errorf("parcel segments: tenant: %w", err)
	}
	holders, err := view.holders.HolderUnits(ctx, tenant, parcel)
	if err != nil {
		return nil, fmt.Errorf("parcel segments: %w", err)
	}
	standings, err := view.standings.SegmentCostStandingsOfObjects(ctx, tfTenant, append([]string{parcel.String()}, holders...))
	if err != nil {
		return nil, fmt.Errorf("parcel segments: %w", err)
	}
	bySegment := map[string]*saports.ParcelSegment{}
	order := []string{}
	for _, standing := range standings {
		if standing.Object != parcel.String() {
			unit, inside, _, err := view.units.ParcelsInUnitAt(ctx, tenant, standing.Object, standing.EnteredAt)
			if err != nil {
				return nil, fmt.Errorf("parcel segments: unit %s: %w", standing.Object, err)
			}
			if !unit || !slices.Contains(inside, parcel.String()) {
				continue
			}
		}
		segment, seen := bySegment[standing.Segment]
		if !seen {
			segment = &saports.ParcelSegment{
				Segment: standing.Segment, Commissioned: standing.Commissioned, SelfPerformed: standing.SelfPerformed, Closed: standing.Closed,
			}
			bySegment[standing.Segment] = segment
			order = append(order, standing.Segment)
		}
		segment.NotLeft = segment.NotLeft || !standing.Left
		segment.CostUnformed = segment.CostUnformed || standing.CostAnswer == tfports.SegmentCostUnformed
		segment.CostPending = segment.CostPending || standing.CostAnswer == tfports.SegmentCostPending
		segment.CostNotAsked = segment.CostNotAsked || standing.CostAnswer == tfports.SegmentCostNotAsked
	}
	slices.Sort(order)
	segments := make([]saports.ParcelSegment, 0, len(order))
	for _, ref := range order {
		segments = append(segments, *bySegment[ref])
	}
	return segments, nil
}

// ParcelsOfSegment 按包裹标识升序交回进过这一段的包裹，含参与此后被更正掉的：是集运单元的按它进段那一刻装着哪几件展开，其余就是包裹。
func (view *ParcelSegments) ParcelsOfSegment(
	ctx context.Context,
	tenant sadomain.TenantID,
	segment string,
) ([]sadomain.ParcelReference, error) {
	tfTenant, err := tfdomain.NewTenantID(tenant.String())
	if err != nil {
		return nil, fmt.Errorf("parcels of segment: tenant: %w", err)
	}
	participants, err := view.standings.SegmentParticipants(ctx, tfTenant, segment)
	if err != nil {
		return nil, fmt.Errorf("parcels of segment: %w", err)
	}
	seen := map[string]bool{}
	ids := []string{}
	add := func(id string) {
		if !seen[id] {
			seen[id] = true
			ids = append(ids, id)
		}
	}
	for _, participant := range participants {
		unit, inside, _, err := view.units.ParcelsInUnitAt(ctx, tenant, participant.Object, participant.EnteredAt)
		if err != nil {
			return nil, fmt.Errorf("parcels of segment: unit %s: %w", participant.Object, err)
		}
		if !unit {
			add(participant.Object)
			continue
		}
		for _, id := range inside {
			add(id)
		}
	}
	slices.Sort(ids)
	parcels := make([]sadomain.ParcelReference, 0, len(ids))
	for _, id := range ids {
		parcel, err := sadomain.NewParcelReference(id)
		if err != nil {
			return nil, fmt.Errorf("parcels of segment: parcel %q: %w", id, err)
		}
		parcels = append(parcels, parcel)
	}
	return parcels, nil
}
