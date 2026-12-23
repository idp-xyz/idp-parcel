package main

import (
	"context"
	"errors"

	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
)

func init() {
	registerUnwired(pricingCatalogueWiring{
		priceCards:               unwiredPricingCatalogue{},
		referenceSeries:          unwiredPricingCatalogue{},
		priceCardVersionLabels:   unwiredPricingCatalogue{},
		priceCardContent:         unwiredPriceCardContent{},
		priceCardWorkbook:        unwiredPriceCardWorkbook{},
		sellPriceScopes:          unwiredSellPriceScope{},
		priceCardTemplateSpec:    unwiredPriceCardTemplateSpec{},
		referenceSeriesCoverage:  unwiredReferenceSeriesCoverage{},
		referenceCatalogues:      unwiredReferenceCatalogues{},
		pendingSeriesEvaluations: unwiredPendingSeriesEvaluations{},
		pricingEvaluations:       unwiredPricingEvaluations{},
		evaluationContents:       unwiredPricingEvaluations{},
		warehousePlans:           unwiredWarehousePlans{},
	})
}

// unwiredReferenceCatalogues 是目录列表读口的占位：读不回交回稳定错误而不是空册。
type unwiredReferenceCatalogues struct{}

func (unwiredReferenceCatalogues) ListReferenceCatalogues(context.Context, domain.TenantID, int) ([]ports.ReferenceCatalogueListingRow, error) {
	return nil, errors.New("parcel-api: reference catalogue listing not wired")
}
