package parcelpricing

import (
	"context"
	"fmt"

	ppdomain "go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
)

type withdrawnPlanList interface {
	ListWithdrawnPlans(ctx context.Context, tenant ppdomain.TenantID) ([]ppdomain.VersionReference, error)
}

// WithdrawnDrafts 把草稿册上已撤下的各版译成报价列表要的引用。
type WithdrawnDrafts struct {
	drafts withdrawnPlanList
}

func NewWithdrawnDrafts(drafts withdrawnPlanList) (*WithdrawnDrafts, error) {
	if drafts == nil {
		return nil, fmt.Errorf("party commercial: withdrawn draft reader needs the draft book")
	}
	return &WithdrawnDrafts{drafts: drafts}, nil
}

var _ ports.WithdrawnQuotedDrafts = (*WithdrawnDrafts)(nil)

func (reader *WithdrawnDrafts) ListWithdrawnQuotedDrafts(ctx context.Context, tenant domain.TenantID) ([]ports.QuotedPlanReference, error) {
	pricingTenant, err := ppdomain.NewTenantID(tenant.String())
	if err != nil {
		return nil, fmt.Errorf("party commercial: withdrawn draft tenant: %w", err)
	}
	plans, err := reader.drafts.ListWithdrawnPlans(ctx, pricingTenant)
	if err != nil {
		return nil, err
	}
	references := make([]ports.QuotedPlanReference, 0, len(plans))
	for _, plan := range plans {
		references = append(references, ports.QuotedPlanReference{PlanID: plan.ID(), PlanVersion: plan.Version()})
	}
	return references, nil
}
