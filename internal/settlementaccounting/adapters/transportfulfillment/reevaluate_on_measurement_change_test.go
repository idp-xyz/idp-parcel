package transportfulfillment_test

import (
	"context"
	"testing"

	nodomain "go.idp.xyz/idp-parcel/internal/nodeoperations/domain"
	sainbox "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/inbox"
	satransport "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/transportfulfillment"
	saapplication "go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	tfdomain "go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	tfports "go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// Covers: dox/decisions.md「袋子按一件计」——集运单元上的测量量的就是那只袋子，拉着它的发生项凭这次变化另起采购重评，
// 不经包裹关联；作业实物上的测量仍对到关联的那一件包裹，对不上恰一件就不起。
func TestABagWeighingReevaluatesTheOccurrencesCarryingTheBag(t *testing.T) {
	occurrences := &carryingDouble{keys: map[string][]tfports.ChargeOccurrenceKey{
		"SYN-CU-1":   {occurrenceKey(t, "SYN-OCC-BAG", "SYN-V1")},
		"SYN-PKG-01": {occurrenceKey(t, "SYN-OCC-PKG", "SYN-V1")},
	}}
	associations := &associationDouble{parcels: map[string][]string{"SYN-HU-1": {"SYN-PKG-01"}, "SYN-HU-2": {"SYN-PKG-02", "SYN-PKG-03"}}}
	buy := &buyRecorder{}
	adapter, err := satransport.NewReevaluateBuyForMeasuredParcel(associations, occurrences, buy)
	if err != nil {
		t.Fatal(err)
	}
	for _, changed := range []sainbox.ChangedMeasurement{
		{TenantID: "SYN-TENANT-01", SourceID: "SYN-WEIGH-BAG", ObjectKind: nodomain.ConsolidationUnitObject.String(), ObjectID: "SYN-CU-1"},
		{TenantID: "SYN-TENANT-01", SourceID: "SYN-WEIGH-HU", ObjectKind: nodomain.HandlingUnitObject.String(), ObjectID: "SYN-HU-1"},
		{TenantID: "SYN-TENANT-01", SourceID: "SYN-WEIGH-HU2", ObjectKind: nodomain.HandlingUnitObject.String(), ObjectID: "SYN-HU-2"},
	} {
		if err := adapter.HandleChangedMeasurement(context.Background(), changed); err != nil {
			t.Fatalf("%s: %v", changed.SourceID, err)
		}
	}
	if len(buy.commands) != 2 {
		t.Fatalf("另起了 %d 次重评，want 袋子与对得上的那件包裹各一次：%+v", len(buy.commands), buy.commands)
	}
	bag, parcel := buy.commands[0], buy.commands[1]
	if bag.OccurrenceID != "SYN-OCC-BAG" || bag.OccurrenceVersion != "SYN-V1" || bag.SourceID != "SYN-WEIGH-BAG" {
		t.Fatalf("袋子那一次 = %+v", bag)
	}
	if parcel.OccurrenceID != "SYN-OCC-PKG" || parcel.SourceID != "SYN-WEIGH-HU" {
		t.Fatalf("包裹那一次 = %+v", parcel)
	}
	if associations.askedFor != "SYN-HU-2" {
		t.Fatalf("集运单元的测量去问了包裹关联：最后问的是 %q", associations.askedFor)
	}
}

type carryingDouble struct {
	keys map[string][]tfports.ChargeOccurrenceKey
}

func (double *carryingDouble) ListCurrentCarrying(_ context.Context, _ tfdomain.TenantID, object tfdomain.CarriedObjectReference) ([]tfports.ChargeOccurrenceKey, error) {
	return double.keys[object.String()], nil
}

// associationDouble 按作业实物答关联的包裹，并记下最后问的是哪一件实物。
type associationDouble struct {
	parcels  map[string][]string
	askedFor string
}

func (double *associationDouble) ListHandlingUnits(context.Context, nodomain.TenantID, nodomain.ParcelAssociationReference) ([]nodomain.HandlingUnitID, error) {
	return nil, nil
}

func (double *associationDouble) ListParcels(_ context.Context, _ nodomain.TenantID, unit nodomain.HandlingUnitID) ([]nodomain.ParcelAssociationReference, error) {
	double.askedFor = unit.String()
	var parcels []nodomain.ParcelAssociationReference
	for _, raw := range double.parcels[unit.String()] {
		parcel, err := nodomain.NewParcelAssociationReference(raw)
		if err != nil {
			return nil, err
		}
		parcels = append(parcels, parcel)
	}
	return parcels, nil
}

type buyRecorder struct {
	commands []saapplication.ReevaluateBuyOnMeasurementChangeCommand
}

func (recorder *buyRecorder) Handle(_ context.Context, command saapplication.ReevaluateBuyOnMeasurementChangeCommand) (saapplication.ReevaluateBuyOnMeasurementChangeOutcome, error) {
	recorder.commands = append(recorder.commands, command)
	return saapplication.BuyReevaluationOpened, nil
}

func occurrenceKey(t *testing.T, occurrence, version string) tfports.ChargeOccurrenceKey {
	t.Helper()
	tenant, err := tfdomain.NewTenantID("SYN-TENANT-01")
	if err != nil {
		t.Fatal(err)
	}
	reference, err := tfdomain.NewChargeOccurrenceReference(occurrence)
	if err != nil {
		t.Fatal(err)
	}
	validity, err := tfdomain.NewOccurrenceValidityVersion(version)
	if err != nil {
		t.Fatal(err)
	}
	return tfports.ChargeOccurrenceKey{TenantID: tenant, Occurrence: reference, Validity: validity}
}
