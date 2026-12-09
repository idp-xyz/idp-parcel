package parcelpricing

import (
	"context"
	"fmt"

	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	saports "go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// chargeEvaluations 是结算侧按包裹读客户费用所依评价引用的那一口；真实装配交给 adapters/postgres.ParcelDirectFacts。
type chargeEvaluations interface {
	ChargeEvaluations(ctx context.Context, tenant sadomain.TenantID, parcels []string, confirmed bool) (map[string][]string, error)
}

// ParcelPricedWeights 实现 saports.ParcelWeightView：按重分摊用的是各件客户计费评价上的计价重量——实测还是申报、怎么进位，
// 计价那边已经判过，与客户账单上那一个是同一个数，结算不另取一份重量。一件的几笔费用重量或单位不一致、或读不到，这一件缺席。
type ParcelPricedWeights struct {
	charges chargeEvaluations
	origins *PricedWeightsAndOrigins
}

var _ saports.ParcelWeightView = (*ParcelPricedWeights)(nil)

func NewParcelPricedWeights(charges chargeEvaluations, origins *PricedWeightsAndOrigins) (*ParcelPricedWeights, error) {
	if charges == nil || origins == nil {
		return nil, fmt.Errorf("settlement accounting parcelpricing adapter: priced weights need the charge and evaluation readers")
	}
	return &ParcelPricedWeights{charges: charges, origins: origins}, nil
}

func (weights *ParcelPricedWeights) PricedWeights(
	ctx context.Context,
	tenant sadomain.TenantID,
	parcels []string,
	confirmed bool,
) (map[string]saports.AllocationWeight, error) {
	byParcel, err := weights.charges.ChargeEvaluations(ctx, tenant, parcels, confirmed)
	if err != nil {
		return nil, err
	}
	refs := AbsentIfUntranslatableEvaluationRefs{}
	for _, evaluations := range byParcel {
		refs = append(refs, evaluations...)
	}
	origins, err := weights.origins.PricedWeightsAndOrigins(ctx, tenant, nil, refs)
	if err != nil {
		return nil, err
	}
	answered := map[string]saports.AllocationWeight{}
	for parcel, evaluations := range byParcel {
		var picked saports.AllocationWeight
		consistent := true
		for _, evaluation := range evaluations {
			origin, has := origins[evaluation]
			if !has || origin.PricedWeight == "" {
				consistent = false
				break
			}
			weight := saports.AllocationWeight{Value: origin.PricedWeight, Unit: origin.PricedWeightUnit}
			if picked.Value != "" && picked != weight {
				consistent = false
				break
			}
			picked = weight
		}
		if consistent && picked.Value != "" {
			answered[parcel] = picked
		}
	}
	return answered, nil
}
