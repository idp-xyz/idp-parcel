package application

import (
	"context"
	"errors"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
	"strings"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

type SupplierQualificationReader interface {
	SupplierEligibility(context.Context, domain.TenantID, domain.LegalEntityReference, domain.PartyID) (domain.SupplierEligibility, error)
}
type PurchaseCardReader interface {
	PurchaseCards(context.Context, domain.TenantID, string) ([]domain.PurchaseCard, error)
}

// 预览、录入、批准和最终发布复用同一检查，不信任页面给的角色及价卡提示。
type PurchasePolicy struct {
	Qualifications SupplierQualificationReader
	Cards          PurchaseCardReader
	Clock          ports.Clock
	SeparateTerms  bool // 受控批文可把版本适用范围和采购范围分开声明。
}

func (p *PurchasePolicy) check(ctx context.Context, tenant domain.TenantID, scope domain.CommercialScopeReference, period domain.EffectiveInterval, b *domain.SupplierAgreementBody) (error, error) {
	if b == nil {
		return nil, nil
	}
	if p != nil && !p.SeparateTerms && (scope != b.Scope || !period.StartsAt().Equal(b.Effective.StartsAt())) {
		return errors.New("发布范围、开始时间须与协议正文一致"), nil
	}
	end, bounded := period.EndsAt()
	other, has := b.Effective.EndsAt()
	if p != nil && !p.SeparateTerms && (has != bounded || !other.Equal(end)) {
		return errors.New("发布结束时间须与协议正文一致"), nil
	}
	refs := []string{b.PurchasePlan.String()}
	for _, ref := range b.AdditionalPurchasePlans {
		refs = append(refs, ref.String())
	}
	customs := false
	if b.ChargeConditions != nil {
		c, ok := b.ChargeConditions.For(domain.CustomsClearanceChargeReason)
		customs = ok && c.Charged()
	}
	if issue := domain.CheckPurchasePlans(refs, customs); issue != nil {
		return issue, nil
	}
	if p == nil {
		return nil, nil
	}
	e, err := p.Qualifications.SupplierEligibility(ctx, tenant, b.LegalEntity, b.Supplier)
	if err != nil {
		return nil, err
	}
	start := b.Effective.StartsAt()
	if issue := e.Check(start); issue != nil {
		return issue, nil
	}
	at := p.Clock.Now()
	if at.Before(start) {
		at = start
	}
	if (bounded && !at.Before(end)) || (has && !at.Before(other)) {
		return errors.New("协议已到期，请调整有效期"), nil
	}
	if issue := e.Check(at); issue != nil {
		return issue, nil
	}
	for _, ref := range refs {
		id, _, _ := strings.Cut(ref, "@")
		cards, err := p.Cards.PurchaseCards(ctx, tenant, id)
		if err != nil {
			return nil, err
		}
		if issue := domain.CheckPurchaseCard(ref, b.Scope.String(), at, cards); issue != nil {
			return issue, nil
		}
	}
	return nil, nil
}

func (h *PreviewCommercialPublicationHandler) WithPurchasePolicy(p *PurchasePolicy) *PreviewCommercialPublicationHandler {
	h.purchase = p
	return h
}
func (h *SubmitPublicationDraftHandler) WithPurchasePolicy(p *PurchasePolicy) *SubmitPublicationDraftHandler {
	h.purchase = p
	return h
}
func (h *ApprovePublicationDraftHandler) WithPurchasePolicy(p *PurchasePolicy) *ApprovePublicationDraftHandler {
	h.purchase = p
	return h
}
func (h *PublishCommercialAuthorityHandler) WithPurchasePolicy(p *PurchasePolicy) *PublishCommercialAuthorityHandler {
	h.purchase = p
	return h
}
func (r ApprovePublicationDraftResult) RefusalCause() error { return r.refusalCause }
