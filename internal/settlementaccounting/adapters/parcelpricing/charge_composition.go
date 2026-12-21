package parcelpricing

import (
	"context"
	"fmt"

	ppdomain "go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	ppports "go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	saports "go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// ChargeCompositions 实现 saports.ChargeCompositionView：向计价按评价要每个费用代码的金额。
type ChargeCompositions struct {
	amounts ppports.EvaluationChargeAmounts
}

var _ saports.ChargeCompositionView = (*ChargeCompositions)(nil)

func NewChargeCompositions(amounts ppports.EvaluationChargeAmounts) (*ChargeCompositions, error) {
	if amounts == nil {
		return nil, fmt.Errorf("settlement accounting parcelpricing adapter: evaluation charge amounts reader is nil")
	}
	return &ChargeCompositions{amounts: amounts}, nil
}

// compositionChunk 是一次向计价要多少份评价。
const compositionChunk = 2000

func (adapter *ChargeCompositions) ChargeCompositions(
	ctx context.Context, tenant sadomain.TenantID, evaluations []string,
) (map[string][]sadomain.ChargeAmount, error) {
	pricingTenant, err := ppdomain.NewTenantID(tenant.String())
	if err != nil {
		return nil, fmt.Errorf("charge compositions: tenant: %w", err)
	}
	compositions := make(map[string][]sadomain.ChargeAmount, len(evaluations))
	for start := 0; start < len(evaluations); start += compositionChunk {
		found, err := adapter.amounts.ChargeAmountsOf(ctx, pricingTenant, evaluations[start:min(start+compositionChunk, len(evaluations))])
		if err != nil {
			return nil, fmt.Errorf("charge compositions: %w", err)
		}
		for evaluation, lines := range found {
			for _, line := range lines {
				compositions[evaluation] = append(compositions[evaluation], sadomain.ChargeAmount(line))
			}
		}
	}
	return compositions, nil
}
