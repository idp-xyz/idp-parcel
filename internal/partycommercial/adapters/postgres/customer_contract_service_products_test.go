package postgres_test

import (
	"context"
	"slices"
	"testing"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	adapter "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
)

func contractForProducts(t *testing.T, contract domain.CommercialVersion, products ...string) domain.CustomerContract {
	t.Helper()
	var ids []domain.CommercialObjectID
	for _, product := range products {
		ids = append(ids, pcValue(t, domain.NewCommercialObjectID, product))
	}
	content, err := contractOfAccount(t, contract, "customer-1").WithServiceProducts(ids)
	if err != nil {
		t.Fatalf("写明可用产品：%v", err)
	}
	return content
}

// Covers: 可用产品随正文落库、点读与目录都读得回、经 LoadForScope 收窄选合同；同一版换一组产品再登是内容冲突，没写与写了也是两份；
// 空数组进不了库。
func TestContractServiceProductsAreStoredReadAndUsedToChooseTheContract(t *testing.T) {
	repository, transactor, pool := newPublications(t)
	ctx := t.Context()
	limited := effectiveContract(t, "contract-1", "v1", "digest-1")
	unlimited := effectiveContract(t, "contract-2", "v1", "digest-2")
	mustSaveVersion(t, transactor, ctx, repository, limited)
	mustSaveVersion(t, transactor, ctx, repository, unlimited)
	save := func(content domain.CustomerContract, want ports.DeclarationSaveOutcome) {
		t.Helper()
		mustSaveDeclaration(t, transactor, func(txCtx context.Context) (ports.DeclarationSaveOutcome, error) {
			return repository.SaveCustomerContractContent(txCtx, content)
		}, want)
	}
	save(contractForProducts(t, limited, "SYN-PROD-B", "SYN-PROD-A"), ports.DeclarationSaved)
	save(contractForProducts(t, limited, "SYN-PROD-A", "SYN-PROD-B"), ports.DeclarationAlreadyRegistered)
	save(contractForProducts(t, limited, "SYN-PROD-A"), ports.DeclarationContentConflict)
	save(contractOfAccount(t, limited, "customer-1"), ports.DeclarationContentConflict)
	save(contractOfAccount(t, unlimited, "customer-2"), ports.DeclarationSaved)

	registry, err := repository.LoadForScope(ctx, pcTenant(t, "tenant-1"), pcScope(t))
	if err != nil {
		t.Fatalf("读登记册：%v", err)
	}
	for _, asked := range []struct {
		account, product string
		want             domain.ResolutionOutcome
	}{
		{"customer-1", "SYN-PROD-A", domain.UniquelyResolved},
		{"customer-1", "SYN-PROD-C", domain.NoApplicableBasis},
		{"customer-2", "SYN-PROD-C", domain.UniquelyResolved},
	} {
		key := contractKey(t, asked.account)
		key.ServiceProduct = pcValue(t, domain.NewCommercialObjectID, asked.product)
		if result := domain.ResolveCommercialBasis(registry, key, nil); result.Outcome() != asked.want {
			t.Fatalf("%s 要 %s：outcome = %q，要 %q", asked.account, asked.product, result.Outcome(), asked.want)
		}
	}

	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	contents, err := adapter.NewCustomerContractContents(db)
	if err != nil {
		t.Fatalf("构造合同正文读口：%v", err)
	}
	read, found, err := contents.LoadCustomerContract(ctx, pcTenant(t, "tenant-1"), limited)
	if err != nil || !found || len(read.ServiceProducts()) != 2 || read.ServiceProducts()[0].String() != "SYN-PROD-A" {
		t.Fatalf("点读：found = %v err = %v products = %v", found, err, read.ServiceProducts())
	}
	catalogue, err := adapter.NewOperationsCatalogue(db)
	if err != nil {
		t.Fatalf("构造目录：%v", err)
	}
	rows, err := rowsOf(catalogue.ListCustomerContracts(ctx, pcTenant(t, "tenant-1"), 10, firstPage(t, ports.CustomerContractPages)))
	if err != nil || len(rows) != 2 {
		t.Fatalf("目录：%d 行 err = %v", len(rows), err)
	}
	for _, row := range rows {
		want := []string(nil)
		if row.ObjectID == "contract-1" {
			want = []string{"SYN-PROD-A", "SYN-PROD-B"}
		}
		if !slices.Equal(row.ServiceProductIDs, want) || (want == nil) != (row.ServiceProductIDs == nil) {
			t.Fatalf("%s 的可用产品 = %v，要 %v", row.ObjectID, row.ServiceProductIDs, want)
		}
	}

	if _, err := pool.Exec(ctx, `UPDATE party_commercial.customer_contract_content SET service_product_ids = '{}' WHERE object_id = 'contract-2'`); err == nil {
		t.Fatal("空的可用产品列表进了库")
	}
}
