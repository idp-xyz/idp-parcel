package domain_test

import (
	"errors"
	"strings"
	"testing"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

func objectIDs(t *testing.T, names ...string) []domain.CommercialObjectID {
	t.Helper()
	ids := make([]domain.CommercialObjectID, 0, len(names))
	for _, name := range names {
		ids = append(ids, commercialValue(t, domain.NewCommercialObjectID, name))
	}
	return ids
}

func contractLimitedTo(t *testing.T, registry *domain.CommercialRegistry, objectID, account string, products ...string) {
	t.Helper()
	version := contractForAccount(t, registry, objectID, account)
	if err := registry.RegisterCustomerContractServiceProducts(version, objectIDs(t, products...)); err != nil {
		t.Fatalf("登记合同可用产品：%v", err)
	}
}

func contractProductKey(t *testing.T, declared string) domain.ClosureResolutionKey {
	t.Helper()
	key := productClosureKey(t, declared, domain.CustomerContractObject, domain.ServiceProductObject)
	key.CustomerAccountID = commercialValue(t, domain.NewCustomerAccountID, "customer-1")
	return key
}

// Covers: 合同写明了可用产品，委托要其中一个照常唯一解出；要另一个答`无适用依据`，缺的点名合同，原因说得出是产品不在合同里，
// 不说成这一户没有合同。
func TestAContractLimitedToProductsRefusesTheOthersByName(t *testing.T) {
	registry := domain.NewCommercialRegistry()
	contractLimitedTo(t, registry, "contract-1", "customer-1", "product-express")
	registerServiceProductIn(t, registry, "scope-a", "product-express")
	registerServiceProductIn(t, registry, "scope-a", "product-econ")

	if closure := domain.ResolveCommercialClosure(registry, contractProductKey(t, "product-express"), nil); closure.Outcome() != domain.UniquelyResolved {
		t.Fatalf("合同里有的产品：outcome = %q missing = %v", closure.Outcome(), closure.UnresolvedBases())
	}
	closure := domain.ResolveCommercialClosure(registry, contractProductKey(t, "product-econ"), nil)
	if closure.Outcome() != domain.NoApplicableBasis || closure.Reason() != domain.ContractExcludesServiceProduct ||
		len(closure.UnresolvedBases()) != 1 || closure.UnresolvedBases()[0] != domain.CustomerContractObject {
		t.Fatalf("合同里没有的产品：outcome = %q reason = %q missing = %v", closure.Outcome(), closure.Reason(), closure.UnresolvedBases())
	}
	if closure.Reason().String() != "CONTRACT_EXCLUDES_SERVICE_PRODUCT" {
		t.Fatalf("原因原词 = %q", closure.Reason())
	}
}

// Covers: 没写可用产品的合同不限产品；这一户根本没有合同时，不冒充「合同没包含这个产品」。
func TestOnlyAContractThatNamesProductsIsBlamedForTheProduct(t *testing.T) {
	registry := domain.NewCommercialRegistry()
	registerServiceProductIn(t, registry, "scope-a", "product-econ")
	if closure := domain.ResolveCommercialClosure(registry, contractProductKey(t, "product-econ"), nil); closure.Outcome() != domain.NoApplicableBasis || closure.Reason() != domain.ResolutionReasonNone {
		t.Fatalf("没有合同：outcome = %q reason = %q", closure.Outcome(), closure.Reason())
	}
	contractForAccount(t, registry, "contract-1", "customer-1")
	if closure := domain.ResolveCommercialClosure(registry, contractProductKey(t, "product-econ"), nil); closure.Outcome() != domain.UniquelyResolved {
		t.Fatalf("不限产品的合同：outcome = %q", closure.Outcome())
	}
	contractLimitedTo(t, registry, "contract-2", "customer-2", "product-express")
	if closure := domain.ResolveCommercialClosure(registry, contractProductKey(t, "product-econ"), nil); closure.Outcome() != domain.UniquelyResolved {
		t.Fatalf("别家的合同写了可用产品：outcome = %q", closure.Outcome())
	}
}

// Covers: 同一户两份合同各管各的产品，不再是`适用冲突`；都管同一个产品时照旧冲突，不任选。
func TestTwoContractsOfOneAccountMayDivideTheProducts(t *testing.T) {
	registry := domain.NewCommercialRegistry()
	contractLimitedTo(t, registry, "contract-express", "customer-1", "product-express")
	contractLimitedTo(t, registry, "contract-econ", "customer-1", "product-econ", "product-both")
	for _, product := range []string{"product-express", "product-econ", "product-both"} {
		registerServiceProductIn(t, registry, "scope-a", product)
	}
	for product, want := range map[string]string{"product-express": "contract-express", "product-econ": "contract-econ"} {
		closure := domain.ResolveCommercialClosure(registry, contractProductKey(t, product), nil)
		adopted, _ := closure.AdoptedFor(domain.CustomerContractObject)
		if closure.Outcome() != domain.UniquelyResolved || adopted.Version().ObjectID().String() != want {
			t.Fatalf("%s：outcome = %q 合同 = %s，要 %s", product, closure.Outcome(), adopted.Version().ObjectID(), want)
		}
	}
	contractLimitedTo(t, registry, "contract-third", "customer-1", "product-both")
	if closure := domain.ResolveCommercialClosure(registry, contractProductKey(t, "product-both"), nil); closure.Outcome() != domain.ApplicabilityConflict {
		t.Fatalf("两份都管同一个产品：outcome = %q", closure.Outcome())
	}
}

// Covers: 委托没说要哪个产品、范围里又只有一个时，拿解出的产品回头核合同，不因为没说就绕过合同。
func TestAnUndeclaredProductIsStillCheckedAgainstTheContract(t *testing.T) {
	registry := domain.NewCommercialRegistry()
	contractLimitedTo(t, registry, "contract-1", "customer-1", "product-express")
	registerServiceProductIn(t, registry, "scope-a", "product-econ")
	closure := domain.ResolveCommercialClosure(registry, contractProductKey(t, ""), nil)
	if closure.Outcome() != domain.NoApplicableBasis || closure.Reason() != domain.ContractExcludesServiceProduct || len(closure.Adopted()) != 0 {
		t.Fatalf("outcome = %q reason = %q adopted = %d", closure.Outcome(), closure.Reason(), len(closure.Adopted()))
	}
}

// Covers: 别的依据同时冲突时，结局是冲突，合同没列这个产品那一句照样留着；丢了它，缺的那一项会被读成没签合同。
func TestAConflictStillSaysTheContractOmitsTheProduct(t *testing.T) {
	registry := domain.NewCommercialRegistry()
	contractLimitedTo(t, registry, "contract-1", "customer-1", "product-express")
	registerServiceProductIn(t, registry, "scope-a", "product-econ")
	effectiveIn(t, registry, domain.AcceptanceRulePackageObject, "rules-1", "v1", "sha256:r1", "scope-a")
	effectiveIn(t, registry, domain.AuthorizationRuleObject, "auth-1", "v1", "sha256:a1", "scope-a")
	effectiveIn(t, registry, domain.AuthorizationRuleObject, "auth-2", "v1", "sha256:a2", "scope-a")
	key := contractProductKey(t, "product-econ")
	key.RequiredBases = append(key.RequiredBases, domain.AuthorizationRuleObject)
	closure := domain.ResolveCommercialClosure(registry, key, nil)
	if closure.Outcome() != domain.ApplicabilityConflict || closure.Reason() != domain.ContractExcludesServiceProduct {
		t.Fatalf("outcome = %q reason = %q", closure.Outcome(), closure.Reason())
	}
}

// Covers: 接单依据没要服务产品时，写明了可用产品的合同不放行，缺的点名服务产品；没写可用产品的合同照旧唯一解出。
func TestALimitedContractNeedsTheServiceProductBasis(t *testing.T) {
	key := productClosureKey(t, "", domain.CustomerContractObject)
	key.CustomerAccountID = commercialValue(t, domain.NewCustomerAccountID, "customer-1")

	limited := domain.NewCommercialRegistry()
	contractLimitedTo(t, limited, "contract-1", "customer-1", "product-express")
	closure := domain.ResolveCommercialClosure(limited, key, nil)
	if closure.Outcome() != domain.NoApplicableBasis || closure.Reason() != domain.ServiceProductBasisRequired ||
		len(closure.UnresolvedBases()) != 1 || closure.UnresolvedBases()[0] != domain.ServiceProductObject {
		t.Fatalf("outcome = %q reason = %q unresolved = %v", closure.Outcome(), closure.Reason(), closure.UnresolvedBases())
	}

	open := domain.NewCommercialRegistry()
	contractForAccount(t, open, "contract-1", "customer-1")
	if outcome := domain.ResolveCommercialClosure(open, key, nil).Outcome(); outcome != domain.UniquelyResolved {
		t.Fatalf("不限产品的合同 outcome = %q", outcome)
	}
}

// Covers: 可用产品写了就至少一个、每个一次；没写与写了空列表是两件事，后者不读成不限。
func TestContractServiceProductsRefuseEmptyAndRepeated(t *testing.T) {
	contract, err := domain.NewCustomerContract(effectiveIn(t, domain.NewCommercialRegistry(), domain.CustomerContractObject, "contract-1", "v1", "sha256:c1", "scope-a"),
		commercialValue(t, domain.NewCustomerAccountID, "customer-1"), domain.CommercialObjectID{}, nil)
	if err != nil {
		t.Fatal(err)
	}
	for name, products := range map[string][]domain.CommercialObjectID{
		"空列表": {}, "重复": objectIDs(t, "p-1", "p-2", "p-1"), "有一项是空的": {{}},
	} {
		if _, err := contract.WithServiceProducts(products); !errors.Is(err, domain.ErrInvalidContractServiceProducts) {
			t.Errorf("%s：err = %v", name, err)
		}
		body := customerContractBody(t, nil)
		body.ServiceProducts = products
		if _, err := domain.CanonicalizePublicationContent(domain.PublicationContent{Kind: domain.CustomerContractObject, CustomerContract: &body}); !errors.Is(err, domain.ErrInvalidContractServiceProducts) {
			t.Errorf("%s：规范化 err = %v", name, err)
		}
	}
	unlimited, err := contract.WithServiceProducts(nil)
	if err != nil || unlimited.ServiceProducts() != nil {
		t.Fatalf("没写：err = %v products = %v", err, unlimited.ServiceProducts())
	}
	limited, err := contract.WithServiceProducts(objectIDs(t, "p-2", "p-1"))
	if err != nil || len(limited.ServiceProducts()) != 2 || limited.ServiceProducts()[0].String() != "p-1" {
		t.Fatalf("写了两个：err = %v products = %v", err, limited.ServiceProducts())
	}
}

// Covers: 写明可用产品的合同文档写成 PCC-8、折得回同一份正文；换次序不是换正文，换产品才是；没写的文档不多一个字节。
func TestAContractWithServiceProductsIsCanonicalizedAsPCC8(t *testing.T) {
	limited := customerContractBody(t, notApplicableControl(t))
	limited.ServiceProducts = objectIDs(t, "SYN-PROD-B", "SYN-PROD-A")
	limited.SellPriceArrangement = sellPriceSources(t, "SYN-SCOPE-STANDARD")
	canonical := canonicalCustomerContract(t, limited)
	if canonical.Canonicalization() != "PCC-8" || !strings.HasPrefix(canonical.Digest().String(), "PCC-8:") ||
		!strings.Contains(string(canonical.Document()), `"serviceProducts":["SYN-PROD-A","SYN-PROD-B"]`) {
		t.Fatalf("document = %s", canonical.Document())
	}
	reordered := limited
	reordered.ServiceProducts = objectIDs(t, "SYN-PROD-A", "SYN-PROD-B")
	if canonicalCustomerContract(t, reordered).Digest() != canonical.Digest() {
		t.Fatal("换了产品的次序就换了摘要")
	}
	narrowed := limited
	narrowed.ServiceProducts = objectIDs(t, "SYN-PROD-A")
	if canonicalCustomerContract(t, narrowed).Digest() == canonical.Digest() {
		t.Fatal("去掉一个产品，摘要没变")
	}
	content, err := domain.RehydratePublicationContent("PCC-8", canonical.Document())
	if err != nil || content.CustomerContract == nil || len(content.CustomerContract.ServiceProducts) != 2 || content.CustomerContract.SellPriceArrangement == nil {
		t.Fatalf("折回：err = %v content = %#v", err, content.CustomerContract)
	}
	if canonicalCustomerContract(t, *content.CustomerContract).Digest() != canonical.Digest() {
		t.Fatal("折回再写，摘要变了")
	}

	unlimited := customerContractBody(t, notApplicableControl(t))
	plain := canonicalCustomerContract(t, unlimited)
	if plain.Canonicalization() != "PCC-1" || strings.Contains(string(plain.Document()), "serviceProducts") {
		t.Fatalf("没写可用产品的合同：%s", plain.Document())
	}
	for name, relabelled := range map[string]string{
		"没写却标 PCC-8": strings.Replace(string(plain.Document()), "PCC-1", "PCC-8", 1),
		"写了却标 PCC-3": strings.Replace(string(canonical.Document()), "PCC-8", "PCC-3", 1),
	} {
		version := "PCC-8"
		if strings.Contains(relabelled, "PCC-3") {
			version = "PCC-3"
		}
		if _, err := domain.RehydratePublicationContent(version, []byte(relabelled)); !errors.Is(err, domain.ErrCanonicalizationUnsupported) {
			t.Errorf("%s：err = %v", name, err)
		}
	}
}
