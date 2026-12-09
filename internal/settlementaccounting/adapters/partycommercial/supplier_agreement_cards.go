package partycommercial

import (
	"context"
	"errors"
	"fmt"

	pcdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	pcports "go.idp.xyz/idp-parcel/internal/partycommercial/ports"
	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	saports "go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// SupplierAgreementCards 实现 saports.SupplierAgreementCardView：把发生项上固定的那一版协议的指称交给 party-commercial，取回它
// 约定的采购价卡。译法与歧义的处置同 SupplierAgreementScope。
type SupplierAgreementCards struct {
	plans pcports.SupplierAgreementPurchasePlanView
}

func NewSupplierAgreementCards(plans pcports.SupplierAgreementPurchasePlanView) (*SupplierAgreementCards, error) {
	if plans == nil {
		return nil, fmt.Errorf("settlement accounting partycommercial adapter: supplier agreement purchase plan view is nil")
	}
	return &SupplierAgreementCards{plans: plans}, nil
}

var _ saports.SupplierAgreementCardView = (*SupplierAgreementCards)(nil)

func (adapter *SupplierAgreementCards) LoadSupplierAgreementCards(
	ctx context.Context,
	tenant sadomain.TenantID,
	agreement sadomain.SupplierAgreementReference,
) ([]string, bool, error) {
	commercialTenant, err := pcdomain.NewTenantID(tenant.String())
	if err != nil {
		return nil, false, fmt.Errorf("%w: %w: tenant: %v", saports.ErrSupplierAgreementScopeUntranslatable, ErrUntranslatableAnswer, err)
	}
	label, err := pcdomain.NewCommercialVersionLabel(agreement.String())
	if err != nil {
		return nil, false, fmt.Errorf("%w: %w: supplier agreement: %v", saports.ErrSupplierAgreementScopeUntranslatable, ErrUntranslatableAnswer, err)
	}
	plans, found, err := adapter.plans.LoadSupplierAgreementPurchasePlans(ctx, commercialTenant, label)
	if errors.Is(err, pcports.ErrSupplierAgreementLabelAmbiguous) {
		return nil, false, fmt.Errorf("load supplier agreement cards: %w: %w", saports.ErrSupplierAgreementScopeUntranslatable, err)
	}
	if err != nil {
		return nil, false, fmt.Errorf("load supplier agreement cards: %w", err)
	}
	if !found {
		return nil, false, nil
	}
	cards := make([]string, 0, len(plans))
	for _, plan := range plans {
		cards = append(cards, plan.String())
	}
	return cards, true, nil
}
