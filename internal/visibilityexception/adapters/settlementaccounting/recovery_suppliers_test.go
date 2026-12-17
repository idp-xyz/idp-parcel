package settlementaccounting_test

import (
	"context"
	"reflect"
	"testing"
	"time"

	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	saports "go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
	adapter "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/settlementaccounting"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
)

type parcelSuppliersDouble []saports.ParcelSupplier

func (double parcelSuppliersDouble) SuppliersOfParcel(context.Context, sadomain.TenantID, sadomain.ParcelReference) ([]saports.ParcelSupplier, error) {
	return double, nil
}

// Covers: 追偿只要谁、凭哪一版协议、在哪个责任法人名下、什么时候做的；它收了多少钱留在结算。
func TestRecoverySuppliersCarryWhoAndWhenButNoMoney(t *testing.T) {
	at := time.Date(2026, 11, 3, 2, 0, 0, 0, time.UTC)
	view, err := adapter.NewRecoverySuppliers(parcelSuppliersDouble{{
		Supplier: "SYN-HAIYU", Agreement: "SYN-AGREEMENT-1/v2", LegalEntity: "SYN-LE",
		Services: []saports.ParcelSupplierService{{Reason: "ACTUAL_FULFILLMENT", Scope: "segment-1", At: at}},
		Costs:    []saports.ParcelSupplierCost{{Source: "cost-1", Currency: "CNY", AmountMinor: 1500, Parcels: 1}},
	}})
	if err != nil {
		t.Fatal(err)
	}
	tenant, tenantErr := domain.NewTenantID("tenant-1")
	parcel, parcelErr := domain.NewTrackedParcelReference("parcel-1")
	if tenantErr != nil || parcelErr != nil {
		t.Fatal(tenantErr, parcelErr)
	}
	got, err := view.SuppliersOfParcel(t.Context(), tenant, parcel)
	if err != nil {
		t.Fatal(err)
	}
	if want := []ports.RecoverySupplier{{
		Supplier: "SYN-HAIYU", Agreement: "SYN-AGREEMENT-1/v2", LegalEntity: "SYN-LE",
		Services: []ports.RecoverySupplierService{{Scope: "segment-1", At: at}},
	}}; !reflect.DeepEqual(got, want) {
		t.Fatalf("译出来 = %+v", got)
	}
}
