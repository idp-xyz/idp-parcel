package partycommercial

import (
	"context"
	"errors"
	"fmt"

	pcdomain "go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	pcports "go.idp.xyz/idp-parcel/internal/partycommercial/ports"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
)

// SupplierClaimLimits 实现 ports.SupplierClaimLimitView：照发生项上固定的那一版供应商协议，取它约定的索赔期限。协议写的是「几天、从
// 哪天数、做到哪一步算数」，哪一天到期由追偿那边折。
type SupplierClaimLimits struct {
	agreements pcports.SupplierAgreementLiabilityView
}

func NewSupplierClaimLimits(agreements pcports.SupplierAgreementLiabilityView) (*SupplierClaimLimits, error) {
	if agreements == nil {
		return nil, fmt.Errorf("visibility exception partycommercial adapter: supplier agreement liability view is nil")
	}
	return &SupplierClaimLimits{agreements: agreements}, nil
}

var _ ports.SupplierClaimLimitView = (*SupplierClaimLimits)(nil)

func (view *SupplierClaimLimits) ClaimLimitFor(
	ctx context.Context,
	tenant domain.TenantID,
	agreement domain.LiabilityBasisReference,
	kind domain.ClaimKindReference,
) (ports.SupplierClaimLimit, bool, error) {
	none := ports.SupplierClaimLimit{}
	commercialTenant, err := pcdomain.NewTenantID(tenant.String())
	if err != nil {
		return none, false, fmt.Errorf("%w: tenant: %v", ErrUntranslatableAnswer, err)
	}
	label, err := pcdomain.NewCommercialVersionLabel(agreement.String())
	if err != nil {
		return none, false, fmt.Errorf("%w: supplier agreement: %v", ErrUntranslatableAnswer, err)
	}
	claimKind, err := pcdomain.NewClaimKindReference(kind.String())
	if err != nil {
		return none, false, fmt.Errorf("%w: claim kind: %v", ErrUntranslatableAnswer, err)
	}
	liability, agreed, err := view.agreements.LoadSupplierAgreementLiability(ctx, commercialTenant, label)
	if err != nil || !agreed {
		return none, false, err
	}
	limit, stated := liability.LimitFor(claimKind)
	if !stated {
		return none, false, nil
	}
	terms := limit.Terms()
	start, startKnown := domain.ParseRecoveryDeadlineStart(terms.Start.String())
	countsWhen, receiptKnown := domain.ParseRecoveryReceipt(terms.CountsWhen.String())
	zone, natural := terms.Calendar.NaturalDaysZone()
	if !startKnown || !receiptKnown || !natural {
		return none, false, errors.Join(ErrUntranslatableAnswer,
			fmt.Errorf("supplier claim limit: start %q, counts when %q, calendar %q", terms.Start, terms.CountsWhen, terms.Calendar))
	}
	return ports.SupplierClaimLimit{
		Start: start, NoticeDays: terms.NoticeDays, ClaimDays: terms.ClaimDays, Zone: zone, CountsWhen: countsWhen,
	}, true, nil
}
