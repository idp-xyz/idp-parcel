package postgres_test

import (
	"context"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	bentoapp "go.idp.xyz/idp-bento-go/application"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	adapter "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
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

// 合同说了不做——正文里某个费用范围那一格、或合同级声明——都经 LoadForScope 进登记册，闭包不再去找控制策略。固定后
// 按标识读回的那一份也要说同一句话：键与标识照旧对得上，提交前重解仍然成立。
func TestAStoredContractThatWaivesControlResolvesWithoutAControlPolicy(t *testing.T) {
	cases := map[string]bool{"这个费用范围不做": false, "整份合同不做": true}
	for name, wholeContract := range cases {
		t.Run(name, func(t *testing.T) {
			repository, transactor, pool := newPublications(t)
			ctx := t.Context()
			contract := effectiveContract(t, "contract-1", "v1", "digest-contract-1")
			mustSaveVersion(t, transactor, ctx, repository, contract)
			var bindings []domain.FinancialControlBinding
			if !wholeContract {
				binding, err := domain.NewInapplicableFinancialControl(
					pcValue(t, domain.NewChargeScopeReference, "charge-express"), pcValue(t, domain.NewInapplicabilityBasis, "clause-no-control"))
				if err != nil {
					t.Fatalf("控制绑定：%v", err)
				}
				bindings = append(bindings, binding)
			}
			content, err := domain.NewCustomerContract(contract, pcValue(t, domain.NewCustomerAccountID, "customer-1"),
				pcValue(t, domain.NewCommercialObjectID, "rules-1"), bindings)
			if err != nil {
				t.Fatalf("组合同正文：%v", err)
			}
			mustSaveDeclaration(t, transactor, func(txCtx context.Context) (ports.DeclarationSaveOutcome, error) {
				return repository.SaveCustomerContractContent(txCtx, content)
			}, ports.DeclarationSaved)
			if wholeContract {
				if _, err := pool.Exec(ctx, `INSERT INTO party_commercial.pre_acceptance_control_declaration
					(tenant_id, object_kind, object_id, version_label, requirement, not_applicable_basis)
					VALUES ('tenant-1', 2, 'contract-1', 'v1', 'NOT_APPLICABLE', 'clause-no-control')`); err != nil {
					t.Fatalf("登记合同级声明：%v", err)
				}
			}
			for _, control := range []string{"control-1", "control-2"} {
				mustSaveVersion(t, transactor, ctx, repository,
					effectiveVersionOfKind(t, domain.PreAcceptanceFinancialControlPolicyObject, control, "v1", "digest-"+control))
			}

			registry, err := repository.LoadForScope(ctx, pcTenant(t, "tenant-1"), pcScope(t))
			if err != nil {
				t.Fatalf("读登记册：%v", err)
			}
			policyVersion := effectiveVersionOfKind(t, domain.SettlementPolicyObject, "settlement-1", "v1", "digest-settlement-1")
			if _, err := registry.Register(policyVersion); err != nil {
				t.Fatalf("登记结算政策：%v", err)
			}
			registry.RegisterSettlementPolicy(expressSettlementPolicy(t, policyVersion))

			key := closureKeyFor(t, "customer-1",
				domain.CustomerContractObject, domain.PreAcceptanceFinancialControlPolicyObject, domain.SettlementPolicyObject)
			key.Settlement = expressSettlementSelector(t)
			closure := domain.ResolveCommercialClosure(registry, key, nil)
			if closure.Outcome() != domain.UniquelyResolved {
				t.Fatalf("outcome = %q（conflicting=%v unresolved=%v），要唯一解析", closure.Outcome(), closure.ConflictingBases(), closure.UnresolvedBases())
			}

			resolutions, fixing := resolutionsOn(t, pool)
			if err := fixing.WithinTransaction(ctx, func(txCtx context.Context) error {
				_, err := resolutions.Save(txCtx, closure)
				return err
			}); err != nil {
				t.Fatalf("固定解析：%v", err)
			}
			fixed, found, err := resolutions.LoadResolution(ctx, pcTenant(t, "tenant-1"), closure.ResolutionID())
			if err != nil || !found {
				t.Fatalf("读回解析：found=%v err=%v", found, err)
			}
			if validated := domain.ValidateClosureBeforeDecision(registry, fixed, nil); validated.Outcome() != domain.UniquelyResolved {
				t.Fatalf("读回的解析提交前重解 outcome = %q（reason=%q），登记册没变就应当仍然成立", validated.Outcome(), validated.Reason())
			}
		})
	}
}

// expressSettlementSelector 与 expressSettlementPolicy 逐维对齐：闭包按键上三维加解出的那一版合同命中这份政策。
func expressSettlementSelector(t *testing.T) domain.SettlementSelector {
	t.Helper()
	return domain.SettlementSelector{
		Counterparty: pcValue(t, domain.NewCounterpartyReference, "customer-1"),
		ChargeScope:  pcValue(t, domain.NewChargeScopeReference, "charge-express"),
		Currency:     pcValue(t, domain.NewCurrencyCode, "SYN"),
	}
}

func expressSettlementPolicy(t *testing.T, version domain.CommercialVersion) domain.SettlementPolicy {
	t.Helper()
	interval, err := domain.NewEffectiveInterval(effectiveAtRow, effectiveAtRow.Add(90*24*time.Hour))
	if err != nil {
		t.Fatalf("有效区间：%v", err)
	}
	selector := expressSettlementSelector(t)
	applicability, err := domain.NewSettlementApplicability(
		pcValue(t, domain.NewLegalEntityReference, "legal-1"), selector.Counterparty,
		pcValue(t, domain.NewCommercialVersionLabel, "contract-1/v1"), selector.ChargeScope, selector.Currency, interval)
	if err != nil {
		t.Fatalf("结算适用范围：%v", err)
	}
	policy, err := domain.NewSettlementPolicy(version, domain.PrepaidMethod, applicability)
	if err != nil {
		t.Fatalf("结算政策：%v", err)
	}
	return policy
}

// resolutionsOn 在同一个池上另起解析库与它自己的事务入口：写口只认开在同一个框架 DB 上的事务。
func resolutionsOn(t *testing.T, pool *pgxpool.Pool) (*adapter.CommercialResolutions, bentoapp.Transactor) {
	t.Helper()
	db, err := bentopg.NewDB(pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatalf("构造框架 DB：%v", err)
	}
	resolutions, err := adapter.NewCommercialResolutions(db)
	if err != nil {
		t.Fatalf("构造解析库：%v", err)
	}
	return resolutions, db.Transactor()
}
