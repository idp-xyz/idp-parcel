package application_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelpricing/application"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
)

// 本文件证价卡发布审批职责规则登记的编排：规则册的三格各译一格答案，没有租户的、要求一格没人持得到的授予的规则都不到
// 规则册，依赖故障未决不吞。册上一租户一条的判定由真库用例证。

type approvalDutyRuleRegistryDouble struct {
	outcome ports.PriceCardApprovalDutyRuleSaveOutcome
	err     error
	saved   []domain.PriceCardApprovalDutyRule
}

func (double *approvalDutyRuleRegistryDouble) LoadPriceCardApprovalDutyRule(context.Context, domain.TenantID, time.Time) (domain.PriceCardApprovalDutyRule, bool, error) {
	return domain.PriceCardApprovalDutyRule{}, false, nil
}

func (double *approvalDutyRuleRegistryDouble) SavePriceCardApprovalDutyRule(_ context.Context, rule domain.PriceCardApprovalDutyRule) (ports.PriceCardApprovalDutyRuleSaveOutcome, error) {
	double.saved = append(double.saved, rule)
	return double.outcome, double.err
}

func approvalDutyRule(t *testing.T, distinct bool, grant string) domain.PriceCardApprovalDutyRule {
	t.Helper()
	var required domain.OperatorGrant
	if grant != "" {
		required = mustValue(t, domain.NewOperatorGrant, grant)
	}
	rule, err := domain.NewPriceCardApprovalDutyRule(mustValue(t, domain.NewTenantID, "tenant-1"), distinct, required)
	if err != nil {
		t.Fatalf("构造规则：%v", err)
	}
	return rule
}

func TestARegisteredPriceCardApprovalDutyRuleAnswersInTheRegisterAlgebra(t *testing.T) {
	rule := approvalDutyRule(t, true, "")
	for saved, want := range map[ports.PriceCardApprovalDutyRuleSaveOutcome]application.RegisterPriceCardApprovalDutyRuleOutcome{
		ports.PriceCardApprovalDutyRuleSaved:             application.PriceCardApprovalDutyRuleRecorded,
		ports.PriceCardApprovalDutyRuleAlreadyRegistered: application.PriceCardApprovalDutyRuleAlreadyOnRegister,
		ports.PriceCardApprovalDutyRuleContentConflict:   application.PriceCardApprovalDutyRuleConflict,
	} {
		registry := &approvalDutyRuleRegistryDouble{outcome: saved}
		handler, err := application.NewRegisterPriceCardApprovalDutyRuleHandler(registry, someHoldableGrants)
		if err != nil {
			t.Fatal(err)
		}
		outcome, err := handler.Handle(context.Background(), application.RegisterPriceCardApprovalDutyRuleCommand{Rule: rule})
		if err != nil || outcome != want || len(registry.saved) != 1 {
			t.Fatalf("%s：outcome = %s err = %v saved=%d", saved, outcome, err, len(registry.saved))
		}
	}

	registry := &approvalDutyRuleRegistryDouble{outcome: ports.PriceCardApprovalDutyRuleSaved}
	handler, _ := application.NewRegisterPriceCardApprovalDutyRuleHandler(registry, someHoldableGrants)
	if outcome, err := handler.Handle(context.Background(), application.RegisterPriceCardApprovalDutyRuleCommand{}); err != nil ||
		outcome != application.PriceCardApprovalDutyRuleNotAccepted || len(registry.saved) != 0 {
		t.Fatalf("零值规则：outcome = %s err = %v saved=%d", outcome, err, len(registry.saved))
	}
	unholdable := approvalDutyRule(t, false, "SYN-GRANT-NOBODY-HOLDS")
	if outcome, err := handler.Handle(context.Background(), application.RegisterPriceCardApprovalDutyRuleCommand{Rule: unholdable}); err != nil ||
		outcome != application.PriceCardApprovalDutyRuleGrantNotHoldable || len(registry.saved) != 0 {
		t.Fatalf("持不到的授予：outcome = %s err = %v saved=%d", outcome, err, len(registry.saved))
	}
	registry.err = errors.New("rule register down")
	if outcome, err := handler.Handle(context.Background(), application.RegisterPriceCardApprovalDutyRuleCommand{Rule: rule}); err == nil ||
		outcome != application.PriceCardApprovalDutyRuleUndecided {
		t.Fatalf("规则册故障：outcome = %s err = %v", outcome, err)
	}
	if _, err := application.NewRegisterPriceCardApprovalDutyRuleHandler(nil, someHoldableGrants); err == nil {
		t.Fatal("没有规则册也装起来了")
	}
	if _, err := application.NewRegisterPriceCardApprovalDutyRuleHandler(registry, nil); err == nil {
		t.Fatal("不知道哪些授予持得到也装起来了")
	}
}
