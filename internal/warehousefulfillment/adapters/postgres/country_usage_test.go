package postgres_test

import (
	"testing"

	adapter "go.idp.xyz/idp-parcel/internal/warehousefulfillment/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/warehousefulfillment/domain"
)

func TestCountryUsageRespectsVisibility(t *testing.T) {
	stores := newGoodsStores(t)
	const tenant = "SYN-TENANT-01"
	for _, code := range []string{"SYN-WH-01", "SYN-WH-02"} {
		saveRevision(t, stores.transactor, stores.warehouses, revisionFixture(t, tenant, code, 1, nil))
	}
	saveRevision(t, stores.transactor, stores.warehouses, revisionFixture(t, "SYN-OTHER", "SYN-WH-03", 1, nil))
	saveGoods(t, stores, goodsRevisionFixture(t, "SYN-OWNER-01", "SYN-01", 1, "SYN-REQ-01", func(spec *domain.GoodsContentSpec) {
		declaration, err := domain.NewGoodsDeclaration(domain.GoodsDeclarationSpec{
			Name: valueOf(t, domain.NewDeclaredGoodsName, "SYN shirt"), OriginCountry: valueOf(t, domain.NewCountryCode, "SG"),
			UnitPrice: measureValue(t, "5.50"), Currency: valueOf(t, domain.NewCurrencyCode, "USD"),
		})
		if err != nil {
			t.Fatal(err)
		}
		spec.Declaration = declaration
	}))
	for _, tc := range []struct {
		scope     adapter.ReferenceVisibility
		wh, goods int
	}{
		{adapter.ReferenceVisibility{}, 0, 0},
		{adapter.ReferenceVisibility{Warehouses: []string{"SYN-WH-02"}, Customers: []string{"SYN-OTHER"}}, 1, 0},
		{adapter.ReferenceVisibility{Customers: []string{"SYN-OWNER-01"}}, 0, 1},
		{adapter.ReferenceVisibility{AllWarehouses: true, AllCustomers: true}, 2, 1},
	} {
		currencies, err := stores.warehouses.CurrencyUsage(t.Context(), tenant, tc.scope)
		if err != nil || currencies["USD"] != tc.goods {
			t.Fatalf("申报币种 %v 错误 %v", currencies, err)
		}
		wh, g, err := stores.warehouses.CountryUsage(t.Context(), tenant, tc.scope)
		if err != nil || wh["CN"] != tc.wh || g["SG"] != tc.goods {
			t.Fatalf("范围 %v 仓 %v 商品 %v 错误 %v", tc.scope, wh, g, err)
		}
	}
}
