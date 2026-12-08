package domain_test

import (
	"errors"
	"testing"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

// 本文件钉接单规则包与接受前财务控制策略的两层选法：闭包先解出这一户的客户合同，再按合同取这两类——
// 规则包取正文适用性绑在这份合同上的那一份（合同层），合同层零候选才回落到没绑任何合同的那一份（产品默认）；
// 财务控制取合同正文控制绑定指名的那一份，合同没指名才回落到按范围选。同一层多候选仍是`适用冲突`。
//
// 起因是上线验收第 11 步：同一范围、同一服务产品下两户各签一份合同、各配一份规则包与财务控制，按范围选
// 必然两个候选，受理停在适用冲突，而这正是登记页引着登的形态。

func rulePackageBoundTo(t *testing.T, registry *domain.CommercialRegistry, objectID, contract string) domain.CommercialVersion {
	t.Helper()
	version := effectiveIn(t, registry, domain.AcceptanceRulePackageObject, objectID, "v1", "sha256:"+objectID, "scope-a")
	if contract != "" {
		if err := registry.RegisterAcceptanceRulePackageContract(version, commercialValue(t, domain.NewCommercialObjectID, contract)); err != nil {
			t.Fatalf("register rule package contract: %v", err)
		}
	}
	return version
}

func contractNamingControl(t *testing.T, registry *domain.CommercialRegistry, objectID, account string, policies ...string) domain.CommercialVersion {
	t.Helper()
	version := contractForAccount(t, registry, objectID, account)
	for _, policy := range policies {
		if err := registry.RegisterCustomerContractControlPolicy(version, commercialValue(t, domain.NewCommercialObjectID, policy)); err != nil {
			t.Fatalf("register contract control policy: %v", err)
		}
	}
	return version
}

func acceptanceClosure(t *testing.T, registry *domain.CommercialRegistry, account string, bases ...domain.CommercialObjectKind) domain.CommercialClosure {
	t.Helper()
	key := closureKey(t, "scope-a", append([]domain.CommercialObjectKind{domain.CustomerContractObject}, bases...)...)
	key.CustomerAccountID = commercialValue(t, domain.NewCustomerAccountID, account)
	return domain.ResolveCommercialClosure(registry, key, nil)
}

func adoptedObject(t *testing.T, closure domain.CommercialClosure, kind domain.CommercialObjectKind) string {
	t.Helper()
	if closure.Outcome() != domain.UniquelyResolved {
		t.Fatalf("outcome = %q, want UNIQUELY_RESOLVED（reason=%q）", closure.Outcome(), closure.Reason())
	}
	adopted, present := closure.AdoptedFor(kind)
	if !present {
		t.Fatalf("闭包没有采用 %s", kind)
	}
	return adopted.Version().ObjectID().String()
}

// 验收第 11 步的原样：两户各一份合同、各一份绑合同的规则包，同范围同产品。各户解出自己的那一份。
func TestEachCustomerAdoptsTheRulePackageBoundToItsOwnContract(t *testing.T) {
	registry := domain.NewCommercialRegistry()
	contractForAccount(t, registry, "contract-qinghe", "customer-qinghe")
	contractForAccount(t, registry, "contract-chengchuan", "customer-chengchuan")
	rulePackageBoundTo(t, registry, "rules-qinghe", "contract-qinghe")
	rulePackageBoundTo(t, registry, "rules-chengchuan", "contract-chengchuan")

	for account, want := range map[string]string{"customer-qinghe": "rules-qinghe", "customer-chengchuan": "rules-chengchuan"} {
		closure := acceptanceClosure(t, registry, account, domain.AcceptanceRulePackageObject)
		if got := adoptedObject(t, closure, domain.AcceptanceRulePackageObject); got != want {
			t.Fatalf("%s 采用了 %q, want %q", account, got, want)
		}
	}
}

// 合同层零候选回落到产品默认；绑在别户合同上的那一份两层都不进，回落也不能落到它上面。
func TestACustomerWithoutItsOwnRulePackageFallsBackToTheProductDefault(t *testing.T) {
	registry := domain.NewCommercialRegistry()
	contractForAccount(t, registry, "contract-qinghe", "customer-qinghe")
	contractForAccount(t, registry, "contract-lanyu", "customer-lanyu")
	rulePackageBoundTo(t, registry, "rules-qinghe", "contract-qinghe")
	rulePackageBoundTo(t, registry, "rules-default", "")

	closure := acceptanceClosure(t, registry, "customer-lanyu", domain.AcceptanceRulePackageObject)
	if got := adoptedObject(t, closure, domain.AcceptanceRulePackageObject); got != "rules-default" {
		t.Fatalf("蓝屿采用了 %q, want rules-default", got)
	}
	closure = acceptanceClosure(t, registry, "customer-qinghe", domain.AcceptanceRulePackageObject)
	if got := adoptedObject(t, closure, domain.AcceptanceRulePackageObject); got != "rules-qinghe" {
		t.Fatalf("青禾采用了 %q, want rules-qinghe：合同层在场时不该看产品默认", got)
	}
}

// 没有产品默认、也没有自己那一份：别户的规则包不顶上，答`无适用依据`。
func TestAnotherCustomersRulePackageIsNeverAdopted(t *testing.T) {
	registry := domain.NewCommercialRegistry()
	contractForAccount(t, registry, "contract-qinghe", "customer-qinghe")
	contractForAccount(t, registry, "contract-lanyu", "customer-lanyu")
	rulePackageBoundTo(t, registry, "rules-qinghe", "contract-qinghe")

	closure := acceptanceClosure(t, registry, "customer-lanyu", domain.AcceptanceRulePackageObject)
	if closure.Outcome() != domain.NoApplicableBasis {
		t.Fatalf("outcome = %q, want NO_APPLICABLE_BASIS", closure.Outcome())
	}
}

// 同一层两份仍是冲突：合同层两份绑同一合同，或产品层两份都不绑。系统不挑。
func TestTwoRulePackagesInTheSameTierStillConflict(t *testing.T) {
	t.Run("合同层", func(t *testing.T) {
		registry := domain.NewCommercialRegistry()
		contractForAccount(t, registry, "contract-qinghe", "customer-qinghe")
		rulePackageBoundTo(t, registry, "rules-a", "contract-qinghe")
		rulePackageBoundTo(t, registry, "rules-b", "contract-qinghe")
		rulePackageBoundTo(t, registry, "rules-default", "")
		if outcome := acceptanceClosure(t, registry, "customer-qinghe", domain.AcceptanceRulePackageObject).Outcome(); outcome != domain.ApplicabilityConflict {
			t.Fatalf("outcome = %q, want APPLICABILITY_CONFLICT：合同层冲突不该被产品默认盖过", outcome)
		}
	})
	t.Run("产品层", func(t *testing.T) {
		registry := domain.NewCommercialRegistry()
		contractForAccount(t, registry, "contract-lanyu", "customer-lanyu")
		rulePackageBoundTo(t, registry, "rules-default-a", "")
		rulePackageBoundTo(t, registry, "rules-default-b", "")
		if outcome := acceptanceClosure(t, registry, "customer-lanyu", domain.AcceptanceRulePackageObject).Outcome(); outcome != domain.ApplicabilityConflict {
			t.Fatalf("outcome = %q, want APPLICABILITY_CONFLICT", outcome)
		}
	})
}

// 单依据解析没有合同那一维，只看产品默认：绑了合同的那几份不参选。
func TestASingleBasisRulePackageResolutionSeesOnlyTheProductDefault(t *testing.T) {
	registry := domain.NewCommercialRegistry()
	rulePackageBoundTo(t, registry, "rules-qinghe", "contract-qinghe")
	rulePackageBoundTo(t, registry, "rules-default", "")
	result := domain.ResolveCommercialBasis(registry, resolutionKey(t, "scope-a", domain.AcceptanceRulePackageObject), nil)
	adopted, present := result.AdoptedVersion()
	if result.Outcome() != domain.UniquelyResolved || !present || adopted.ObjectID().String() != "rules-default" {
		t.Fatalf("outcome = %q adopted = %q, want rules-default", result.Outcome(), adopted.ObjectID())
	}
}

// 验收第 11 步的另一半：同范围两份财务控制，合同各指名一份。各户解出自己合同指名的那一份。
func TestEachCustomerAdoptsTheFinancialControlItsContractNames(t *testing.T) {
	registry := domain.NewCommercialRegistry()
	contractNamingControl(t, registry, "contract-sh", "customer-sh", "control-sh")
	contractNamingControl(t, registry, "contract-sz", "customer-sz", "control-sz")
	effectiveIn(t, registry, domain.PreAcceptanceFinancialControlPolicyObject, "control-sh", "v1", "sha256:sh", "scope-a")
	effectiveIn(t, registry, domain.PreAcceptanceFinancialControlPolicyObject, "control-sz", "v1", "sha256:sz", "scope-a")

	for account, want := range map[string]string{"customer-sh": "control-sh", "customer-sz": "control-sz"} {
		closure := acceptanceClosure(t, registry, account, domain.PreAcceptanceFinancialControlPolicyObject)
		if got := adoptedObject(t, closure, domain.PreAcceptanceFinancialControlPolicyObject); got != want {
			t.Fatalf("%s 采用了 %q, want %q", account, got, want)
		}
	}
}

// 合同没指名任何财务控制：照旧按范围选，一份就是它，两份是冲突。
func TestAContractNamingNoFinancialControlFallsBackToTheScope(t *testing.T) {
	registry := domain.NewCommercialRegistry()
	contractNamingControl(t, registry, "contract-1", "customer-1")
	effectiveIn(t, registry, domain.PreAcceptanceFinancialControlPolicyObject, "control-only", "v1", "sha256:only", "scope-a")
	closure := acceptanceClosure(t, registry, "customer-1", domain.PreAcceptanceFinancialControlPolicyObject)
	if got := adoptedObject(t, closure, domain.PreAcceptanceFinancialControlPolicyObject); got != "control-only" {
		t.Fatalf("采用了 %q, want control-only", got)
	}
	effectiveIn(t, registry, domain.PreAcceptanceFinancialControlPolicyObject, "control-other", "v1", "sha256:other", "scope-a")
	if outcome := acceptanceClosure(t, registry, "customer-1", domain.PreAcceptanceFinancialControlPolicyObject).Outcome(); outcome != domain.ApplicabilityConflict {
		t.Fatalf("outcome = %q, want APPLICABILITY_CONFLICT", outcome)
	}
}

// 合同指名了，那一份却没生效：答`无适用依据`，不回落到范围里别的那一份——合同已经说了是哪一份。
func TestANamedFinancialControlThatIsNotInForceDoesNotFallBack(t *testing.T) {
	registry := domain.NewCommercialRegistry()
	contractNamingControl(t, registry, "contract-1", "customer-1", "control-missing")
	effectiveIn(t, registry, domain.PreAcceptanceFinancialControlPolicyObject, "control-other", "v1", "sha256:other", "scope-a")
	if outcome := acceptanceClosure(t, registry, "customer-1", domain.PreAcceptanceFinancialControlPolicyObject).Outcome(); outcome != domain.NoApplicableBasis {
		t.Fatalf("outcome = %q, want NO_APPLICABLE_BASIS", outcome)
	}
}

// 两个登记口只收自己那一类、只收非空标识。
func TestTheTierRegistrationsRefuseOtherKindsAndBlankReferences(t *testing.T) {
	registry := domain.NewCommercialRegistry()
	contract := effectiveIn(t, registry, domain.CustomerContractObject, "contract-1", "v1", "sha256:c1", "scope-a")
	rules := effectiveIn(t, registry, domain.AcceptanceRulePackageObject, "rules-1", "v1", "sha256:r1", "scope-a")
	id := commercialValue(t, domain.NewCommercialObjectID, "x")
	if err := registry.RegisterAcceptanceRulePackageContract(contract, id); !errors.Is(err, domain.ErrInvalidRulePackageApplicability) {
		t.Fatalf("合同也登了规则包的合同绑定：err = %v", err)
	}
	if err := registry.RegisterAcceptanceRulePackageContract(rules, domain.CommercialObjectID{}); !errors.Is(err, domain.ErrInvalidRulePackageApplicability) {
		t.Fatalf("空合同被登了：err = %v", err)
	}
	if err := registry.RegisterCustomerContractControlPolicy(rules, id); !errors.Is(err, domain.ErrInvalidCustomerContract) {
		t.Fatalf("规则包也登了控制绑定：err = %v", err)
	}
	if err := registry.RegisterCustomerContractControlPolicy(contract, domain.CommercialObjectID{}); !errors.Is(err, domain.ErrInvalidCustomerContract) {
		t.Fatalf("空策略被登了：err = %v", err)
	}
}
