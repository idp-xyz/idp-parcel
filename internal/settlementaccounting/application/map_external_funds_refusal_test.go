package application_test

import (
	"context"
	"strings"
	"testing"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// 管理台的核销签直接摆`未受理`的原因：映射一个没采用的事实、核销引用一个不在册的映射、撤销一个不在册的核销，各说要改哪一格。
// 映射落行时记下提交方，只作审计。
func TestARefusedFundsDecisionSaysWhatToFix(t *testing.T) {
	fixture := newFundsFixture(t)
	ctx := context.Background()
	result, err := fixture.handler.Map(ctx, principalMapCommand(t, "mapping-before-adoption"))
	mustFunds(t, result, err, application.FundsNotAccepted, "事实未采用")
	if !strings.Contains(result.Refusal(), "先在「登记收付款」里登记它") {
		t.Fatalf("事实未采用的原因 = %q", result.Refusal())
	}

	if _, err := fixture.handler.AdoptFact(ctx, adoptCommand(t, domain.FundsReceiptConfirmed)); err != nil {
		t.Fatalf("adopt: %v", err)
	}
	result, err = fixture.handler.Apply(ctx, applyCommand(t))
	mustFunds(t, result, err, application.FundsNotAccepted, "映射不在册")
	if !strings.Contains(result.Refusal(), "mapping-1") || !strings.Contains(result.Refusal(), "先映射，再核销") {
		t.Fatalf("映射不在册的原因 = %q", result.Refusal())
	}

	tenant, _ := domain.NewTenantID("tenant-1")
	result, err = fixture.handler.Reverse(ctx, application.ReverseApplicationCommand{
		TenantID: tenant, Application: "application-never", Basis: "reversal-basis-1", ReversedAt: fundsAppliedAt})
	mustFunds(t, result, err, application.FundsNotAccepted, "核销不在册")
	if !strings.Contains(result.Refusal(), "application-never") {
		t.Fatalf("核销不在册的原因 = %q", result.Refusal())
	}

	mapped := principalMapCommand(t, "mapping-principal")
	mapped.OperationEvidence = "OPERATOR/https://id.syn.example/dex#SYN-FINANCE-01"
	result, err = fixture.handler.Map(ctx, mapped)
	mustFunds(t, result, err, application.FundsMapped, "认作")
	if result.Refusal() != "" {
		t.Fatalf("形成格带了原因：%q", result.Refusal())
	}
	for _, record := range fixture.mappings.records {
		if record.OperationEvidence != mapped.OperationEvidence {
			t.Fatalf("映射行的提交方 = %q", record.OperationEvidence)
		}
	}
}

// Covers: 收付方向——到账不付应付与赔付，付出去的钱不进客户的对账单与账户；答的是哪一种收付款、该登记成什么，并指着目标类别
// 那一格。被拒的什么都不落。
func TestFundsOnTheWrongSideAreRefusedSayingWhatToRegisterInstead(t *testing.T) {
	for _, refused := range []struct {
		funds  domain.FundsFactKind
		target domain.SettlementTargetKind
		says   string
	}{
		{domain.FundsReceiptConfirmed, domain.TargetPayable, "「已付出」"},
		{domain.FundsReceiptConfirmed, domain.TargetCustomerCompensation, "「已付出」"},
		{domain.FundsPaymentConfirmed, domain.TargetStatement, "「资金退回」"},
		{domain.FundsPaymentConfirmed, domain.TargetAccount, "「资金退回」"},
		{domain.FundsPaymentConfirmed, domain.TargetRecoveryAcknowledgement, "只能核到供应商应付"},
		{domain.FundsReturned, domain.TargetCustomerCompensation, "撤销它的核销"},
	} {
		what := refused.funds.String() + " 到 " + refused.target.String()
		fixture := newFundsFixture(t)
		ctx := context.Background()
		fixture.claims.register("tenant-1", refused.target, "TARGET-1", "USD", 5000)
		if _, err := fixture.handler.AdoptFact(ctx, adoptCommand(t, refused.funds)); err != nil {
			t.Fatalf("adopt: %v", err)
		}
		result, err := fixture.handler.Map(ctx, claimMapCommand(t, "mapping-off", refused.target, "TARGET-1"))
		mustFunds(t, result, err, application.FundsNotAccepted, what)
		if !strings.Contains(result.Refusal(), refused.says) || result.RefusalField() != "targetKind" {
			t.Fatalf("%s 的原因 = %q（格 %q），要说出 %s", what, result.Refusal(), result.RefusalField(), refused.says)
		}
		if len(fixture.mappings.records) != 0 {
			t.Fatalf("%s 被拒却落了映射", what)
		}
	}
}
