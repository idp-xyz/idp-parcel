package parcelpricing_test

import (
	"context"
	"slices"
	"testing"

	ppdomain "go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/parcelpricing"
	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

type pricingCatalogueDouble struct {
	catalogued []string
	asked      int
}

func (double *pricingCatalogueDouble) UncataloguedChargeCodes(_ context.Context, _ ppdomain.TenantID, codes []string) ([]string, error) {
	double.asked++
	var missing []string
	for _, code := range codes {
		if !slices.Contains(double.catalogued, code) {
			missing = append(missing, code)
		}
	}
	return missing, nil
}

// Covers: 映射问计价的那一句按计价目录答；内置的最低、最高收费两码不问目录，一律算在册。
func TestThePricingChargeCodeGateAnswersFromThePricingCatalogue(t *testing.T) {
	double := &pricingCatalogueDouble{catalogued: []string{"BASE_FREIGHT"}}
	adapter, err := parcelpricing.NewChargeCodeCatalogueAdapter(double)
	if err != nil {
		t.Fatal(err)
	}
	tenant, err := sadomain.NewTenantID("SYN-TENANT-01")
	if err != nil {
		t.Fatal(err)
	}
	ask := func(code string) bool {
		t.Helper()
		value, err := sadomain.NewPricingChargeCode(code)
		if err != nil {
			t.Fatal(err)
		}
		found, err := adapter.PricingChargeCodeCatalogued(t.Context(), tenant, value)
		if err != nil {
			t.Fatal(err)
		}
		return found
	}
	if !ask("BASE_FREIGHT") || ask("PEAK_SURCHARGE") {
		t.Fatal("目录里有的答在册、没有的答不在册")
	}
	asked := double.asked
	if !ask("MINIMUM_CHARGE") || double.asked != asked {
		t.Fatalf("内置码应算在册且不问目录，问了 %d 次", double.asked-asked)
	}
}
