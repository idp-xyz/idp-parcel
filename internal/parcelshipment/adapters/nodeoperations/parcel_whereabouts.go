package nodeoperations

import (
	"context"
	"fmt"

	nodomain "go.idp.xyz/idp-parcel/internal/nodeoperations/domain"
	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	psports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// ParcelControlsLookup 是本适配器向 node-operations 取各件包裹有过的节点控制的窄口。真实装配交给
// nodeoperations/adapters/postgres.ParcelControls，理由同 ParcelContainmentLookup。
type ParcelControlsLookup interface {
	LoadParcelControls(
		ctx context.Context,
		tenant nodomain.TenantID,
		parcels []nodomain.ParcelAssociationReference,
	) (map[nodomain.ParcelAssociationReference][]nodomain.PhysicalControl, error)
}

// ParcelWhereaboutsView 实现 psports.ParcelWhereaboutsView：只把节点控制译成「在哪个网点、从何时起、何时离开」，不替节点作业判断货在哪。
type ParcelWhereaboutsView struct {
	controls ParcelControlsLookup
}

func NewParcelWhereaboutsView(controls ParcelControlsLookup) (ParcelWhereaboutsView, error) {
	if controls == nil {
		return ParcelWhereaboutsView{}, fmt.Errorf("parcel shipment nodeoperations adapter: parcel controls lookup is nil")
	}
	return ParcelWhereaboutsView{controls: controls}, nil
}

var _ psports.ParcelWhereaboutsView = ParcelWhereaboutsView{}

func (view ParcelWhereaboutsView) LoadParcelWhereabouts(
	ctx context.Context,
	tenant psdomain.TenantID,
	parcels []psdomain.DeclaredParcelID,
) (map[psdomain.DeclaredParcelID][]psdomain.ParcelNodeStay, error) {
	noTenant, err := nodomain.NewTenantID(tenant.String())
	if err != nil {
		return nil, fmt.Errorf("%w: tenant: %v", ErrUntranslatableAnswer, err)
	}
	associations := make([]nodomain.ParcelAssociationReference, 0, len(parcels))
	for _, parcel := range parcels {
		association, err := nodomain.NewParcelAssociationReference(parcel.String())
		if err != nil {
			return nil, fmt.Errorf("%w: parcel association: %v", ErrUntranslatableAnswer, err)
		}
		associations = append(associations, association)
	}
	controls, err := view.controls.LoadParcelControls(ctx, noTenant, associations)
	if err != nil {
		return nil, fmt.Errorf("load parcel whereabouts: %w", err)
	}
	whereabouts := make(map[psdomain.DeclaredParcelID][]psdomain.ParcelNodeStay, len(controls))
	for association, held := range controls {
		parcel, err := psdomain.NewDeclaredParcelID(association.String())
		if err != nil {
			return nil, fmt.Errorf("%w: parcel: %v", ErrUntranslatableAnswer, err)
		}
		for _, control := range held {
			node, err := psdomain.NewManualItemNode(control.Node().String())
			if err != nil {
				return nil, fmt.Errorf("%w: node: %v", ErrUntranslatableAnswer, err)
			}
			stay := psdomain.ParcelNodeStay{Node: node, Since: control.EstablishedAt()}
			if _, leftAt, left := control.Release(); left {
				stay.LeftAt = leftAt
			}
			whereabouts[parcel] = append(whereabouts[parcel], stay)
		}
	}
	return whereabouts, nil
}
