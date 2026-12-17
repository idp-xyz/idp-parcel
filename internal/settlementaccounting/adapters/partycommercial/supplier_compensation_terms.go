package partycommercial

import (
	"context"
	"fmt"

	pcdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	pcports "go.idp.xyz/idp-parcel/internal/partycommercial/ports"
	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	saports "go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// SupplierCompensationTerms 实现 saports.SupplierCompensationTermsView：取出事那一次服务用的那一版供应商协议里管这种索赔的赔付条款。
type SupplierCompensationTerms struct {
	agreements pcports.SupplierAgreementLiabilityView
}

func NewSupplierCompensationTerms(agreements pcports.SupplierAgreementLiabilityView) (*SupplierCompensationTerms, error) {
	if agreements == nil {
		return nil, fmt.Errorf("settlement accounting partycommercial adapter: supplier agreement liability view is nil")
	}
	return &SupplierCompensationTerms{agreements: agreements}, nil
}

var _ saports.SupplierCompensationTermsView = (*SupplierCompensationTerms)(nil)

func (view *SupplierCompensationTerms) SupplierCompensationTermsFor(
	ctx context.Context,
	tenant sadomain.TenantID,
	agreement string,
	claimKind string,
) (sadomain.CompensationTerms, bool, error) {
	none := sadomain.CompensationTerms{}
	commercialTenant, err := pcdomain.NewTenantID(tenant.String())
	if err != nil {
		return none, false, fmt.Errorf("%w: tenant: %v", ErrUntranslatableAnswer, err)
	}
	label, err := pcdomain.NewCommercialVersionLabel(agreement)
	if err != nil {
		return none, false, fmt.Errorf("%w: supplier agreement: %v", ErrUntranslatableAnswer, err)
	}
	kind, err := pcdomain.NewClaimKindReference(claimKind)
	if err != nil {
		return none, false, fmt.Errorf("%w: claim kind: %v", ErrUntranslatableAnswer, err)
	}
	liability, agreed, err := view.agreements.LoadSupplierAgreementLiability(ctx, commercialTenant, label)
	if err != nil || !agreed {
		return none, false, err
	}
	rule, written := liability.CompensationFor(kind)
	if !written {
		return none, false, nil
	}
	terms, err := compensationTermsFrom(agreement, rule)
	return terms, err == nil, err
}
