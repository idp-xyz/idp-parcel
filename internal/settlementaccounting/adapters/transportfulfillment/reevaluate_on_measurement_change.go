package transportfulfillment

import (
	"context"
	"fmt"

	nodomain "go.idp.xyz/idp-parcel/internal/nodeoperations/domain"
	noports "go.idp.xyz/idp-parcel/internal/nodeoperations/ports"
	sainbox "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/inbox"
	sanodeops "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/nodeoperations"
	saapplication "go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	tfdomain "go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	tfports "go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// ReevaluateBuyForMeasuredParcel 把一次测量变化译成对载着被量那件承运对象的收费发生项的采购重评：作业实物上的测量
// 对到它关联的那一件包裹，对不上包裹的变化（见 nodeoperations 适配器的 MeasuredParcel）这次不另起请求；集运单元上的
// 测量量的就是那只袋子本身——袋子按一件计价，拉着它的发生项凭袋子自己的实测重评，袋子没称时停着的那一笔也由此续上。
type ReevaluateBuyForMeasuredParcel struct {
	associations noports.CurrentParcelAssociation
	occurrences  tfports.ChargeOccurrencesCarryingObject
	buy          buyReevaluation
}

// buyReevaluation 是采购重评的应用口：为一版发生项凭这次变化另起下一代请求。
type buyReevaluation interface {
	Handle(ctx context.Context, command saapplication.ReevaluateBuyOnMeasurementChangeCommand) (saapplication.ReevaluateBuyOnMeasurementChangeOutcome, error)
}

func NewReevaluateBuyForMeasuredParcel(
	associations noports.CurrentParcelAssociation,
	occurrences tfports.ChargeOccurrencesCarryingObject,
	buy buyReevaluation,
) (*ReevaluateBuyForMeasuredParcel, error) {
	if associations == nil || occurrences == nil || buy == nil {
		return nil, fmt.Errorf("settlement accounting: buy reevaluation for a measured parcel is missing a dependency")
	}
	return &ReevaluateBuyForMeasuredParcel{associations: associations, occurrences: occurrences, buy: buy}, nil
}

func (adapter *ReevaluateBuyForMeasuredParcel) HandleChangedMeasurement(
	ctx context.Context,
	changed sainbox.ChangedMeasurement,
) error {
	carried, found, err := adapter.carriedObject(ctx, changed)
	if err != nil || !found {
		return err
	}
	transportTenant, err := tfdomain.NewTenantID(changed.TenantID)
	if err != nil {
		return err
	}
	buyTenant, err := sadomain.NewTenantID(changed.TenantID)
	if err != nil {
		return err
	}
	keys, err := adapter.occurrences.ListCurrentCarrying(ctx, transportTenant, carried)
	if err != nil {
		return err
	}
	for _, key := range keys {
		if _, err := adapter.buy.Handle(ctx, saapplication.ReevaluateBuyOnMeasurementChangeCommand{
			Tenant:            buyTenant,
			OccurrenceID:      key.Occurrence.String(),
			OccurrenceVersion: key.Validity.String(),
			SourceID:          changed.SourceID,
		}); err != nil {
			return err
		}
	}
	return nil
}

// carriedObject 认这次测量量的是哪件承运对象。
func (adapter *ReevaluateBuyForMeasuredParcel) carriedObject(
	ctx context.Context,
	changed sainbox.ChangedMeasurement,
) (tfdomain.CarriedObjectReference, bool, error) {
	if changed.ObjectKind == nodomain.ConsolidationUnitObject.String() {
		carried, err := tfdomain.NewCarriedObjectReference(changed.ObjectID)
		if err != nil {
			return tfdomain.CarriedObjectReference{}, false, err
		}
		return carried, true, nil
	}
	measured, found, err := sanodeops.MeasuredParcel(ctx, adapter.associations, changed)
	if err != nil || !found {
		return tfdomain.CarriedObjectReference{}, false, err
	}
	carried, err := tfdomain.NewCarriedObjectReference(measured.String())
	if err != nil {
		return tfdomain.CarriedObjectReference{}, false, err
	}
	return carried, true, nil
}
