package settlementhttp_test

import (
	"context"
	"errors"
	"testing"

	settlementhttp "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/http"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/registrationjson"
)

// 映射、核销与撤销三口各按自己那一种决定认证；租户取认证结果，提交操作者记成命令上的操作证据，载荷自报租户是坏报文。
func TestTheFundsDecisionIntakesAskTheirOwnDecisionAndRecordTheOperator(t *testing.T) {
	var asked []settlementhttp.OperatorDecision
	intake := operatorDecisionIntakeForTest(t, decisionAuthenticator{asked: &asked})
	const operator = "OPERATOR/https://id.syn.example/dex#SYN-FINANCE-01"

	mapped, err := intake.IntakeFundsMapping(context.Background(), commandRequest(`{"mappingRef":"SYN-MAP-01","factRef":"SYN-FUNDS-FACT-0801",
		"targetKind":"STATEMENT","targetRef":"SYN-STMT-01","basis":"SYN-RECEIPT-SLIP-01","mappedAt":"2026-12-09T10:00:00+08:00"}`))
	if err != nil || mapped.TenantID.String() != clientTenant || mapped.Target != "SYN-STMT-01" || mapped.OperationEvidence != operator {
		t.Fatalf("映射命令 = %+v err = %v", mapped, err)
	}
	applied, err := intake.IntakeFundsApplication(context.Background(), commandRequest(`{"applicationRef":"SYN-APP-01","factRef":"SYN-FUNDS-FACT-0801",
		"targetCurrency":"CNY","mappingRefs":["SYN-MAP-01"],"allocations":[{"mappingRef":"SYN-MAP-01","targetKind":"STATEMENT",
		"targetRef":"SYN-STMT-01","direction":"DEBIT","amountMinor":18200}],"basis":"SYN-RECEIPT-SLIP-01","appliedAt":"2026-12-09T10:05:00+08:00"}`))
	if err != nil || applied.TenantID.String() != clientTenant || len(applied.Allocations) != 1 || applied.OperationEvidence != operator {
		t.Fatalf("核销命令 = %+v err = %v", applied, err)
	}
	reversed, err := intake.IntakeFundsApplicationReversal(context.Background(), commandRequest(`{"applicationRef":"SYN-APP-01",
		"basis":"SYN-REVERSAL-NOTE-01","reversedAt":"2026-12-09T11:00:00+08:00"}`))
	if err != nil || reversed.TenantID.String() != clientTenant || reversed.Application != "SYN-APP-01" || reversed.OperationEvidence != operator {
		t.Fatalf("撤销命令 = %+v err = %v", reversed, err)
	}
	want := []settlementhttp.OperatorDecision{settlementhttp.OperatorDecisionFundsMapping,
		settlementhttp.OperatorDecisionFundsApplication, settlementhttp.OperatorDecisionFundsApplicationReversal}
	if len(asked) != 3 || asked[0] != want[0] || asked[1] != want[1] || asked[2] != want[2] {
		t.Fatalf("三口问的决定种类 = %v", asked)
	}

	_, err = intake.IntakeFundsApplicationReversal(context.Background(), commandRequest(`{"tenantId":"SYN-TENANT-02","applicationRef":"SYN-APP-01",
		"basis":"SYN-REVERSAL-NOTE-01","reversedAt":"2026-12-09T11:00:00+08:00"}`))
	if !errors.Is(err, settlementhttp.ErrMalformedRequest) && !errors.Is(err, registrationjson.ErrSelfReportedTenant) {
		t.Fatalf("自报租户：err = %v", err)
	}
}
