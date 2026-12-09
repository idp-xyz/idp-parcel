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
	if !strings.Contains(result.Refusal(), "先在「外部资金事实」采用它") {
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
