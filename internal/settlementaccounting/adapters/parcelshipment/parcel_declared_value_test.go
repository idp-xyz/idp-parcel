package parcelshipment_test

import (
	"context"
	"errors"
	"testing"

	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	adapter "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/parcelshipment"
	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

type measuredWeightDouble struct {
	value, unit string
	err         error
}

func (double measuredWeightDouble) MeasuredWeight(context.Context, sadomain.TenantID, sadomain.ParcelReference) (string, string, bool, error) {
	return double.value, double.unit, double.value != "", double.err
}

type declaredMeasurementDouble struct{ value, unit string }

func (double declaredMeasurementDouble) LoadDeclaredMeasurement(
	context.Context, psdomain.TenantID, psdomain.DeclaredParcelID,
) (psdomain.DeclaredMeasurementResolution, error) {
	if double.value == "" {
		return psdomain.DeclaredMeasurementResolution{}, nil
	}
	weight, err := psdomain.NewMeasurementValue(double.value)
	if err != nil {
		return psdomain.DeclaredMeasurementResolution{}, err
	}
	unit, err := psdomain.NewMeasurementUnitReference(double.unit)
	if err != nil {
		return psdomain.DeclaredMeasurementResolution{}, err
	}
	declared, err := psdomain.NewDeclaredWeight(weight, unit)
	if err != nil {
		return psdomain.DeclaredMeasurementResolution{}, err
	}
	measurement, err := psdomain.NewDeclaredMeasurement(declared, psdomain.DeclaredDimensions{})
	if err != nil {
		return psdomain.DeclaredMeasurementResolution{}, err
	}
	return psdomain.DeclaredMeasurementOnBaseline(measurement)
}

// 按重量封顶先用实测；没有实测、或实测的单位认不出，才用客户申报的；都没有就答没有，不猜一个数。
func TestTheCapWeightPrefersTheMeasuredOneAndConvertsItToKilograms(t *testing.T) {
	tenant, err := sadomain.NewTenantID("tenant-1")
	if err != nil {
		t.Fatal(err)
	}
	parcel, err := sadomain.NewParcelReference("parcel-1")
	if err != nil {
		t.Fatal(err)
	}
	for name, probe := range map[string]struct {
		measured measuredWeightDouble
		declared declaredMeasurementDouble
		want     sadomain.CompensationWeight
	}{
		"实测": {measuredWeightDouble{value: "3500", unit: "G"}, declaredMeasurementDouble{value: "9", unit: "KG"},
			sadomain.CompensationWeight{Kilograms: "3.5", Source: sadomain.CompensationWeightMeasured}},
		"没有实测": {measuredWeightDouble{}, declaredMeasurementDouble{value: "2.50", unit: "KG"},
			sadomain.CompensationWeight{Kilograms: "2.5", Source: sadomain.CompensationWeightDeclared}},
		"实测单位认不出": {measuredWeightDouble{value: "3", unit: "STONE-X"}, declaredMeasurementDouble{value: "4", unit: "KG"},
			sadomain.CompensationWeight{Kilograms: "4", Source: sadomain.CompensationWeightDeclared}},
		"哪里都没有": {measuredWeightDouble{}, declaredMeasurementDouble{}, sadomain.CompensationWeight{}},
	} {
		view, err := adapter.NewCompensationWeights(probe.measured, probe.declared)
		if err != nil {
			t.Fatal(err)
		}
		if got, err := view.LoadCompensationWeight(t.Context(), tenant, parcel); err != nil || got != probe.want {
			t.Errorf("%s = %+v err = %v，want %+v", name, got, err, probe.want)
		}
	}
	broken, err := adapter.NewCompensationWeights(measuredWeightDouble{err: errors.New("节点库读不通")}, declaredMeasurementDouble{value: "4", unit: "KG"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := broken.LoadCompensationWeight(t.Context(), tenant, parcel); err == nil {
		t.Fatal("实测读不通却拿申报的重量顶上了")
	}
}
