package parcelpricing

import (
	"context"
	ppdomain "go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	ppports "go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"net/url"
)

// 价卡服务拥有价卡的方向、适用范围与版本收尾。按完整标识核对，不能把检索命中当成编号相等。
type PurchasePlans struct {
	Catalogue ppports.PriceCardCatalogueRead
}

func (p PurchasePlans) PurchaseCards(ctx context.Context, tenant domain.TenantID, id string) ([]domain.PurchaseCard, error) {
	t, err := ppdomain.NewTenantID(tenant.String())
	if err != nil {
		return nil, err
	}
	var cards []domain.PurchaseCard
	params := url.Values{"q": {id}, "pageSize": {"200"}}
	for {
		query, err := ppports.PriceCardPages.DecodeRaw(params.Encode())
		if err != nil {
			return nil, err
		}
		page, err := p.Catalogue.ListPriceCards(ctx, t, 200, query)
		if err != nil {
			return nil, err
		}
		for _, r := range page.Rows {
			if r.PlanID != id {
				continue
			}
			card := domain.PurchaseCard{Version: r.PlanVersion, Direction: r.Direction, Scope: r.Scope, From: r.EffectiveFrom, Retired: r.HasRetirement}
			if r.HasEffectiveTo {
				card.Until = r.EffectiveTo
			}
			if r.HasSelectionEnd && (card.Until.IsZero() || r.SelectionEndsAt.Before(card.Until)) {
				card.Until = r.SelectionEndsAt
			}
			cards = append(cards, card)
		}
		if page.Next == "" {
			return cards, nil
		}
		params.Set("after", page.Next)
	}
}
