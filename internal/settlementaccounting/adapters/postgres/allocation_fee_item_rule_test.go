package postgres_test

import (
	"context"
	"errors"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	adapter "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

func TestAllocationFeeItemRulesRefuseToRunOutsideATransaction(t *testing.T) {
	rules, err := adapter.NewAllocationFeeItemRules(catalogueDB(t))
	if err != nil {
		t.Fatal(err)
	}
	rule, err := domain.NewAllocationRuleVersionReference("SYN-RULE/v1")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := rules.SaveAllocationFeeItemRule(t.Context(), registerTenant(t), "SYN-FEE", rule, time.Now()); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatalf("事务外 Save 应答 ErrTransactionRequired，实得：%v", err)
	}
}

func TestOperatingConversionsRefuseToRunOutsideATransaction(t *testing.T) {
	conversions, err := adapter.NewOperatingConversions(catalogueDB(t))
	if err != nil {
		t.Fatal(err)
	}
	conversion, err := domain.NewOperatingConversion("SGD", "CNY", "SYN-FX-SGD-CNY")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := conversions.SaveOperatingConversion(t.Context(), registerTenant(t), conversion, time.Now()); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatalf("事务外 Save 应答 ErrTransactionRequired，实得：%v", err)
	}
}

// 费用项目上登规则，那一版另登分法：两处都登了才答得出；同一项目登另一版是冲突，不覆盖。
func TestAFeeItemRuleAnswersOnlyWithItsForm(t *testing.T) {
	db := catalogueDB(t)
	rules, err := adapter.NewAllocationFeeItemRules(db)
	if err != nil {
		t.Fatal(err)
	}
	tenant := registerTenant(t)
	rule, err := domain.NewAllocationRuleVersionReference("SYN-RULE-FREIGHT/v1")
	if err != nil {
		t.Fatal(err)
	}
	save := func(version string) ports.CatalogueRegistrationEffect {
		t.Helper()
		other, err := domain.NewAllocationRuleVersionReference(version)
		if err != nil {
			t.Fatal(err)
		}
		var effect ports.CatalogueRegistrationEffect
		saWithin(t, db.Transactor(), t.Context(), func(txCtx context.Context) error {
			var err error
			effect, err = rules.SaveAllocationFeeItemRule(txCtx, tenant, "SYN-FEE-FREIGHT", other, time.Now())
			return err
		})
		return effect
	}
	if got := save("SYN-RULE-FREIGHT/v1"); got != ports.CatalogueRegistered {
		t.Fatalf("首登 = %d", got)
	}
	if got := save("SYN-RULE-FREIGHT/v1"); got != ports.CatalogueReplay {
		t.Fatalf("同内容重登 = %d", got)
	}
	if got := save("SYN-RULE-FREIGHT/v2"); got != ports.CatalogueConflict {
		t.Fatalf("同一项目登另一版 = %d", got)
	}
	if _, found, err := rules.SharedAllocationRule(t.Context(), tenant, "SYN-FEE-FREIGHT"); err != nil || found {
		t.Fatalf("那一版没登分法应答未配置：found=%v err=%v", found, err)
	}
	forms, err := adapter.NewAllocationForms(db)
	if err != nil {
		t.Fatal(err)
	}
	registration, err := domain.NewAllocationFormRegistration(rule, domain.AllocationByWeight)
	if err != nil {
		t.Fatal(err)
	}
	saWithin(t, db.Transactor(), t.Context(), func(txCtx context.Context) error {
		_, err := forms.SaveAllocationForm(txCtx, tenant, registration, time.Now())
		return err
	})
	got, found, err := rules.SharedAllocationRule(t.Context(), tenant, "SYN-FEE-FREIGHT")
	if err != nil || !found || got.Rule.String() != "SYN-RULE-FREIGHT/v1" || got.Form != domain.AllocationByWeight {
		t.Fatalf("规则与分法 = %+v found=%v err=%v", got, found, err)
	}
	if _, found, _ := rules.SharedAllocationRule(t.Context(), tenant, "SYN-FEE-OTHER"); found {
		t.Fatal("别的费用项目不应借这一条")
	}
}
