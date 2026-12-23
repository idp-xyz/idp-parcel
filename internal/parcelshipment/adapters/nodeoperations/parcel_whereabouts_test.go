package nodeoperations_test

import (
	"context"
	"errors"
	"testing"
	"time"

	nodomain "go.idp.xyz/idp-parcel/internal/nodeoperations/domain"
	psnode "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/nodeoperations"
	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
)

type parcelControlsDouble struct {
	controls map[nodomain.ParcelAssociationReference][]nodomain.PhysicalControl
	err      error
}

func (double parcelControlsDouble) LoadParcelControls(
	context.Context, nodomain.TenantID, []nodomain.ParcelAssociationReference,
) (map[nodomain.ParcelAssociationReference][]nodomain.PhysicalControl, error) {
	return double.controls, double.err
}

// Covers: 节点控制译成「在哪个网点、从何时起、何时离开」：在身的没有离开时刻，已转出的带转出时刻；册上没有的包裹不补一条；读不动原样上抛。
func TestNodeControlsReadAsWhereTheParcelIs(t *testing.T) {
	since := time.Date(2026, 12, 9, 3, 0, 0, 0, time.UTC)
	held, err := nodomain.EstablishPhysicalControl(nodomain.PhysicalControlSpec{
		TenantID: value(t, nodomain.NewTenantID, "SYN-TENANT-1"), Unit: value(t, nodomain.NewHandlingUnitID, "SYN-HU-1"),
		Node: value(t, nodomain.NewNodeReference, "SYN-NODE-SIN"), Kind: nodomain.EstablishedByNodeIntake,
		Basis: value(t, nodomain.NewControlBasisReference, "NODE-INTAKE/1"), EstablishedAt: since,
	})
	if err != nil {
		t.Fatal(err)
	}
	gone, err := held.TransferOut(value(t, nodomain.NewTransferOutReference, "TRANSPORT-HANDOVER/1"), since.Add(time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	view, err := psnode.NewParcelWhereaboutsView(parcelControlsDouble{controls: map[nodomain.ParcelAssociationReference][]nodomain.PhysicalControl{
		value(t, nodomain.NewParcelAssociationReference, "SYN-PARCEL-1"): {held},
		value(t, nodomain.NewParcelAssociationReference, "SYN-PARCEL-2"): {gone},
	}})
	if err != nil {
		t.Fatal(err)
	}
	tenant := value(t, psdomain.NewTenantID, "SYN-TENANT-1")
	parcels := []psdomain.DeclaredParcelID{
		value(t, psdomain.NewDeclaredParcelID, "SYN-PARCEL-1"),
		value(t, psdomain.NewDeclaredParcelID, "SYN-PARCEL-2"),
		value(t, psdomain.NewDeclaredParcelID, "SYN-PARCEL-3"),
	}
	whereabouts, err := view.LoadParcelWhereabouts(t.Context(), tenant, parcels)
	if err != nil {
		t.Fatal(err)
	}
	if stays := whereabouts[parcels[0]]; len(stays) != 1 || !stays[0].Present() || stays[0].Node.String() != "SYN-NODE-SIN" || !stays[0].Since.Equal(since) {
		t.Fatalf("在身的 = %+v", stays)
	}
	if stays := whereabouts[parcels[1]]; len(stays) != 1 || stays[0].Present() || !stays[0].LeftAt.Equal(since.Add(time.Hour)) {
		t.Fatalf("已转出的 = %+v", stays)
	}
	if _, present := whereabouts[parcels[2]]; present {
		t.Fatal("册上没有的包裹补了一条")
	}

	down := errors.New("node operations down")
	broken, err := psnode.NewParcelWhereaboutsView(parcelControlsDouble{err: down})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := broken.LoadParcelWhereabouts(t.Context(), tenant, parcels); !errors.Is(err, down) {
		t.Fatalf("读不动 = %v，要原样上抛", err)
	}
}
