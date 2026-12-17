package nodeoperations

import (
	"context"
	"errors"
	"fmt"

	noapplication "go.idp.xyz/idp-parcel/internal/nodeoperations/application"
	nodomain "go.idp.xyz/idp-parcel/internal/nodeoperations/domain"
	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// CurrentParcelWeights 把节点作业此刻有效的实测译给结算。取哪一条只问 CurrentParcelMeasurementQuery，这里不另判；说不准取哪一条
// 时答没有，按重量封顶就退回客户申报的重量，来源在计算展开里写明。
type CurrentParcelWeights struct {
	query *noapplication.CurrentParcelMeasurementQuery
}

func NewCurrentParcelWeights(query *noapplication.CurrentParcelMeasurementQuery) (*CurrentParcelWeights, error) {
	if query == nil {
		return nil, errors.New("settlement accounting nodeoperations adapter: current measurement query is nil")
	}
	return &CurrentParcelWeights{query: query}, nil
}

func (view *CurrentParcelWeights) MeasuredWeight(
	ctx context.Context,
	tenant sadomain.TenantID,
	parcel sadomain.ParcelReference,
) (value, unit string, found bool, err error) {
	nodeTenant, err := nodomain.NewTenantID(tenant.String())
	if err != nil {
		return "", "", false, err
	}
	// 结算的包裹引用与节点作业的包裹关联引用是同一串字面，两边都只要求非空白。
	association, err := nodomain.NewParcelAssociationReference(parcel.String())
	if err != nil {
		return "", "", false, err
	}
	current, err := view.query.Current(ctx, nodeTenant, association)
	if err != nil {
		return "", "", false, fmt.Errorf("current parcel measurement: %w", err)
	}
	if current.Answer() != noapplication.OneCurrentParcelMeasurement {
		return "", "", false, nil
	}
	weight := current.Measurement().Weight()
	return weight.Value(), weight.Unit(), true, nil
}
