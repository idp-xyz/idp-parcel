package application_test

import (
	"context"
	"errors"
	"testing"

	"go.idp.xyz/idp-parcel/internal/partycommercial/application"
	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

func checked(t *testing.T, authority *authorityDouble, keys ...domain.ClosureResolutionKey) ([][]application.CommercialBasisCheck, error) {
	t.Helper()
	handler, err := application.NewCheckCommercialBasisHandler(authority)
	if err != nil {
		t.Fatal(err)
	}
	return handler.Handle(context.Background(), keys)
}

// 范围里有两个在用的产品时各核一次，都解得出；不带产品去问会答`适用冲突`，那是没说要哪个，不是登错了。同一范围的几个账户
// 只读一次权威视图。
func TestEachEffectiveProductIsCheckedOnItsOwn(t *testing.T) {
	registry := domain.NewCommercialRegistry()
	effectiveIn(t, registry, domain.ServiceProductObject, "SYN-PRODUCT-B", "v1", "digest-b", "scope-1")
	effectiveIn(t, registry, domain.ServiceProductObject, "SYN-PRODUCT-A", "v1", "digest-a", "scope-1")
	effectiveIn(t, registry, domain.AuthorizationRuleObject, "SYN-AUTH", "v1", "digest-r", "scope-1")
	authority := &authorityDouble{registry: registry}
	key := closureKey(t, "scope-1", domain.ServiceProductObject, domain.AuthorizationRuleObject)
	results, err := checked(t, authority, key, key)
	if err != nil {
		t.Fatal(err)
	}
	if len(results) != 2 || len(results[0]) != 2 || authority.loadCalled != 1 {
		t.Fatalf("results = %+v, loaded %d", results, authority.loadCalled)
	}
	for index, product := range []string{"SYN-PRODUCT-A", "SYN-PRODUCT-B"} {
		check := results[0][index]
		adopted, _ := check.Closure.AdoptedFor(domain.ServiceProductObject)
		if check.ServiceProduct.String() != product || check.Closure.Outcome() != domain.UniquelyResolved || adopted.Version().ObjectID().String() != product {
			t.Fatalf("check %d = %s %s", index, check.ServiceProduct, check.Closure.Outcome())
		}
	}
	if single := domain.ResolveCommercialClosure(registry, key, nil); single.Outcome() != domain.ApplicabilityConflict {
		t.Fatalf("不带产品去问 = %s", single.Outcome())
	}
}

// 缺的点名是哪一种；范围里没有在用的产品也核，答缺服务产品；口径不要服务产品时只核一次、不带产品。
func TestMissingBasesAreNamed(t *testing.T) {
	registry := domain.NewCommercialRegistry()
	effectiveIn(t, registry, domain.AuthorizationRuleObject, "SYN-AUTH", "v1", "digest-r", "scope-1")
	results, err := checked(t, &authorityDouble{registry: registry},
		closureKey(t, "scope-1", domain.ServiceProductObject, domain.AuthorizationRuleObject),
		closureKey(t, "scope-1", domain.AuthorizationRuleObject))
	if err != nil {
		t.Fatal(err)
	}
	missing := results[0][0].Closure.UnresolvedBases()
	if len(results[0]) != 1 || len(missing) != 1 || missing[0] != domain.ServiceProductObject || results[0][0].ServiceProduct.String() != "" {
		t.Fatalf("no product = %+v", results[0])
	}
	if len(results[1]) != 1 || results[1][0].Closure.Outcome() != domain.UniquelyResolved {
		t.Fatalf("product not required = %+v", results[1])
	}
}

// 读不到权威视图时整次失败，不折成「缺依据」。
func TestAnUnreadableAuthorityFailsTheCheck(t *testing.T) {
	if _, err := checked(t, &authorityDouble{err: errors.New("down")}, closureKey(t, "scope-1", domain.ServiceProductObject)); err == nil {
		t.Fatal("读不到权威视图却答了结果")
	}
}
