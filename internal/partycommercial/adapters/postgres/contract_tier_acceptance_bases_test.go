package postgres_test

import (
	"context"
	"testing"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
)

// 本文件对真实 PostgreSQL 证两层选法的装载半边：规则包正文绑的客户合同、合同正文控制绑定指名的财务控制策略，
// 都经 LoadForScope 进登记册，闭包据以按合同分层。少了装载，领域那半边的两层在真库上永远只剩一层。

func closureKeyFor(t *testing.T, account string, bases ...domain.CommercialObjectKind) domain.ClosureResolutionKey {
	t.Helper()
	single := contractKey(t, account)
	return domain.ClosureResolutionKey{
		TenantID:             single.TenantID,
		CustomerAccountID:    single.CustomerAccountID,
		LegalEntityCandidate: single.LegalEntityCandidate,
		Scope:                single.Scope,
		Purpose:              single.Purpose,
		Anchor:               single.Anchor,
		RequiredBases:        bases,
	}
}

// 两份规则包各绑一份合同、一份没有正文行：单依据解析只看产品默认，解出没绑的那一份。绑定没装载进册的话，
// 三份都是候选，答适用冲突。
func TestStoredRulePackageContractBindingsSetBoundPackagesApartFromTheProductDefault(t *testing.T) {
	repository, transactor, pool := newPublications(t)
	ctx := t.Context()
	for _, objectID := range []string{"rules-qinghe", "rules-chengchuan", "rules-default"} {
		mustSaveVersion(t, transactor, ctx, repository, effectiveRulePackage(t, objectID, "v1"))
	}
	for objectID, contract := range map[string]string{"rules-qinghe": "contract-qinghe", "rules-chengchuan": "contract-chengchuan"} {
		declareRulePackageContent(t, pool, rulePackageContentRow{
			tenant: "tenant-1", objectID: objectID, label: "v1",
			product: "product-a", contract: contract, legal: "legal-1",
			scope: pcScope(t).String(), startsAt: effectiveAtRow, endsAt: nil,
		})
	}

	registry, err := repository.LoadForScope(ctx, pcTenant(t, "tenant-1"), pcScope(t))
	if err != nil {
		t.Fatalf("读登记册：%v", err)
	}
	key := contractKey(t, "customer-1")
	key.RequiredBasis = domain.AcceptanceRulePackageObject
	result := domain.ResolveCommercialBasis(registry, key, nil)
	adopted, _ := result.AdoptedVersion()
	if result.Outcome() != domain.UniquelyResolved || adopted.ObjectID().String() != "rules-default" {
		t.Fatalf("outcome = %q adopted = %q，要唯一解出产品默认 rules-default", result.Outcome(), adopted.ObjectID())
	}
}

// 两户各一份合同、合同正文各绑一份财务控制，同范围两份策略：各户闭包解出自己合同指名的那一份。
func TestStoredContractControlBindingsSelectTheNamedFinancialControl(t *testing.T) {
	repository, transactor, _ := newPublications(t)
	ctx := t.Context()
	chargeScope := pcValue(t, domain.NewChargeScopeReference, "charge-freight")
	for _, pair := range [][3]string{{"contract-1", "customer-1", "control-1"}, {"contract-2", "customer-2", "control-2"}} {
		contract := effectiveContract(t, pair[0], "v1", "digest-"+pair[0])
		mustSaveVersion(t, transactor, ctx, repository, contract)
		binding, err := domain.NewAppliedFinancialControl(chargeScope, pcValue(t, domain.NewCommercialObjectID, pair[2]))
		if err != nil {
			t.Fatalf("控制绑定：%v", err)
		}
		content, err := domain.NewCustomerContract(contract, pcValue(t, domain.NewCustomerAccountID, pair[1]),
			pcValue(t, domain.NewCommercialObjectID, "rules-1"), []domain.FinancialControlBinding{binding})
		if err != nil {
			t.Fatalf("组合同正文：%v", err)
		}
		mustSaveDeclaration(t, transactor, func(txCtx context.Context) (ports.DeclarationSaveOutcome, error) {
			return repository.SaveCustomerContractContent(txCtx, content)
		}, ports.DeclarationSaved)
		mustSaveVersion(t, transactor, ctx, repository,
			effectiveVersionOfKind(t, domain.PreAcceptanceFinancialControlPolicyObject, pair[2], "v1", "digest-"+pair[2]))
	}

	registry, err := repository.LoadForScope(ctx, pcTenant(t, "tenant-1"), pcScope(t))
	if err != nil {
		t.Fatalf("读登记册：%v", err)
	}
	for account, want := range map[string]string{"customer-1": "control-1", "customer-2": "control-2"} {
		closure := domain.ResolveCommercialClosure(registry,
			closureKeyFor(t, account, domain.CustomerContractObject, domain.PreAcceptanceFinancialControlPolicyObject), nil)
		if closure.Outcome() != domain.UniquelyResolved {
			t.Fatalf("%s：outcome = %q（reason=%q），要唯一解析", account, closure.Outcome(), closure.Reason())
		}
		adopted, _ := closure.AdoptedFor(domain.PreAcceptanceFinancialControlPolicyObject)
		if got := adopted.Version().ObjectID().String(); got != want {
			t.Fatalf("%s 采用了 %q, want %q", account, got, want)
		}
	}
}
