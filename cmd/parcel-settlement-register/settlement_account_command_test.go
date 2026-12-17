package main

import (
	"strings"
	"testing"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

func TestTheAllocationFormCommandTranslatesBeforeTheTransaction(t *testing.T) {
	raw := []byte(`{
		"tenantId": "SYN-T1",
		"ruleVersion": "rule-1/v1",
		"form": "BY_WEIGHT"
	}`)
	dispatch, err := commandFor(commandAllocationForm, raw)
	if err != nil || dispatch == nil {
		t.Fatalf("allocation-form 译装失败：dispatch=%v err=%v", dispatch, err)
	}
	if _, err := commandFor(commandAllocationForm, []byte(`{"tenantId":"SYN-T1","ruleVersion":"rule-1/v1","form":"BY_WEIGHT","basis":1}`)); err == nil {
		t.Fatal("权重被收成分法登记")
	}
	if _, err := commandFor(commandAllocationForm, []byte(`{"tenantId":"SYN-T1","ruleVersion":"rule-1/v1","form":"EQUAL"}`)); err == nil {
		t.Fatal("均摊被收成一套分法")
	}
}

func TestTheBuyEvaluationTriggerCommandTranslatesBeforeTheTransaction(t *testing.T) {
	raw := []byte(`{
		"tenantId": "SYN-T1",
		"occurrenceReason": "BOOKING",
		"moment": "OCCURRENCE_FORMED"
	}`)
	dispatch, err := commandFor(commandBuyEvaluationTrigger, raw)
	if err != nil || dispatch == nil {
		t.Fatalf("buy-evaluation-trigger 译装失败：dispatch=%v err=%v", dispatch, err)
	}
	if _, err := commandFor(commandBuyEvaluationTrigger, []byte(`{"tenantId":"SYN-T1","occurrenceReason":"BOOKING","moment":"SETTLEMENT_PERIOD"}`)); err == nil {
		t.Fatal("结算周期被收成触发时点")
	}
	if _, err := commandFor(commandBuyEvaluationTrigger, []byte(`{"tenantId":"SYN-T1","occurrenceReason":"BOOKING","moment":"OCCURRENCE_FORMED","reasons":["CANCEL"]}`)); err == nil {
		t.Fatal("预列的发生项清单被收成触发登记")
	}
	// 费用项目一格（ADR-0208）：给了就随行登记；给空串不是「没给」，按坏值拒，不登一行没有费用项目的触发。
	if _, err := commandFor(commandBuyEvaluationTrigger, []byte(`{"tenantId":"SYN-T1","occurrenceReason":"ACTUAL_FULFILLMENT","moment":"OCCURRENCE_FORMED","feeItem":"SYN-FEE-ITEM-TRUNK-COST-01"}`)); err != nil {
		t.Fatalf("带费用项目的触发登记译装失败：%v", err)
	}
	if _, err := commandFor(commandBuyEvaluationTrigger, []byte(`{"tenantId":"SYN-T1","occurrenceReason":"ACTUAL_FULFILLMENT","moment":"OCCURRENCE_FORMED","feeItem":" "}`)); err == nil {
		t.Fatal("空白费用项目被收成触发登记")
	}
}

func TestTheAccountingConnectorCommandTranslatesBeforeTheTransaction(t *testing.T) {
	raw := []byte(`{
		"tenantId": "SYN-T1",
		"exchangeKind": "SUPPLIER_BILL",
		"counterparty": "SYN-SUPPLIER",
		"form": "CANONICAL"
	}`)
	dispatch, err := commandFor(commandAccountingConnector, raw)
	if err != nil || dispatch == nil {
		t.Fatalf("accounting-connector 译装失败：dispatch=%v err=%v", dispatch, err)
	}
	if _, err := commandFor(commandAccountingConnector, []byte(`{"tenantId":"SYN-T1","exchangeKind":"SUPPLIER_BILL","counterparty":"SYN-SUPPLIER","form":"SAP_IDOC"}`)); err == nil {
		t.Fatal("财务系统报文被收成连接器形态")
	}
	if _, err := commandFor(commandAccountingConnector, []byte(`{"tenantId":"SYN-T1","exchangeKind":"SUPPLIER_BILL","counterparty":"SYN-SUPPLIER","form":"CANONICAL","mapping":{"column":"A"}}`)); err == nil {
		t.Fatal("格式映射被收成连接器登记")
	}
}

func TestTheChargeAttributionCommandTranslatesBeforeTheTransaction(t *testing.T) {
	raw := []byte(`{
		"tenantId": "SYN-T1",
		"feeItem": "BASE",
		"form": "SOURCE_OCCURRED"
	}`)
	dispatch, err := commandFor(commandChargeAttribution, raw)
	if err != nil || dispatch == nil {
		t.Fatalf("charge-attribution 译装失败：dispatch=%v err=%v", dispatch, err)
	}
	if _, err := commandFor(commandChargeAttribution, []byte(`{"tenantId":"SYN-T1","feeItem":"BASE","form":"DELIVERED"}`)); err == nil {
		t.Fatal("签收被收成归属日形态")
	}
	// 时区与截单时刻登在对账安排上（ADR-0269 决定二）：旧写法按未知字段拒，不另存一份。
	if _, err := commandFor(commandChargeAttribution, []byte(`{"tenantId":"SYN-T1","feeItem":"BASE","form":"SOURCE_OCCURRED","timeZone":"UTC","cutoffMinute":1080}`)); err == nil {
		t.Fatal("费用项目一册又收下了时区与截单时刻")
	}
}

func TestTheStatementArrangementCommandTranslatesBeforeTheTransaction(t *testing.T) {
	raw := []byte(`{"tenantId":"SYN-T1","accountId":"SYN-ACCOUNT-1","timeZone":"Asia/Shanghai","cutoffMinute":0}`)
	dispatch, err := commandFor(commandStatementArrangement, raw)
	if err != nil || dispatch == nil {
		t.Fatalf("statement-arrangement 译装失败：dispatch=%v err=%v", dispatch, err)
	}
	for name, body := range map[string]string{
		"缺截单时刻":   `{"tenantId":"SYN-T1","accountId":"SYN-ACCOUNT-1","timeZone":"UTC"}`,
		"缺时区":     `{"tenantId":"SYN-T1","accountId":"SYN-ACCOUNT-1","cutoffMinute":1080}`,
		"服务器时区":   `{"tenantId":"SYN-T1","accountId":"SYN-ACCOUNT-1","timeZone":"Local","cutoffMinute":1080}`,
		"截单时刻越界":  `{"tenantId":"SYN-T1","accountId":"SYN-ACCOUNT-1","timeZone":"UTC","cutoffMinute":1440}`,
		"缺账户":     `{"tenantId":"SYN-T1","timeZone":"UTC","cutoffMinute":1080}`,
		"带对账周期日历": `{"tenantId":"SYN-T1","accountId":"SYN-ACCOUNT-1","timeZone":"UTC","cutoffMinute":1080,"period":"MONTHLY"}`,
	} {
		if _, err := commandFor(commandStatementArrangement, []byte(body)); err == nil {
			t.Fatalf("%s 被收成对账安排", name)
		}
	}
}

func TestTheSettlementMomentCommandTranslatesBeforeTheTransaction(t *testing.T) {
	raw := []byte(`{"tenantId":"SYN-T1","moment":"CONFIRM"}`)
	dispatch, err := commandFor(commandSettlementMoment, raw)
	if err != nil || dispatch == nil {
		t.Fatalf("settlement-moment 译装失败：dispatch=%v err=%v", dispatch, err)
	}
	if _, err := commandFor(commandSettlementMoment, []byte(`{"tenantId":"SYN-T1","moment":"CONFIRM","cutoff":"18:00"}`)); err == nil {
		t.Fatal("钟点被收成结算触发")
	}
	if _, err := commandFor(commandSettlementMoment, []byte(`{"tenantId":"SYN-T1","moment":"ON_DELIVERY"}`)); err == nil {
		t.Fatal("签收时点被收成结算触发")
	}
}

func TestTheSettlementAccountCommandTranslatesBeforeTheTransaction(t *testing.T) {
	raw := []byte(`{
		"tenantId": "SYN-T1",
		"accountId": "ACCT-1",
		"legalEntityId": "LE-1",
		"counterpartyId": "CP-1",
		"direction": "RECEIVABLE",
		"currency": "CNY",
		"settlementPolicyId": "settle-1",
		"responsibilityBasis": "CONTRACT-1"
	}`)
	dispatch, err := commandFor(commandSettlementAccount, raw)
	if err != nil || dispatch == nil {
		t.Fatalf("settlement-account 译装失败：dispatch=%v err=%v", dispatch, err)
	}
	if _, err := commandFor(commandSettlementAccount, []byte(`{"reconciliationCycle":"MONTHLY"}`)); err == nil {
		t.Fatal("对账周期仍被收成结算账户命令")
	}
}

func TestAccountAnswerKeepsReplayRegisteredAndConflictApart(t *testing.T) {
	registered, code := accountAnswer(commandSettlementAccount, ports.SettlementAccountRegistered, "ACCT-1")
	if code != exitRegistered || !strings.Contains(registered, "ACCT-1") {
		t.Fatalf("registered = %q code=%d", registered, code)
	}
	replay, code := accountAnswer(commandSettlementAccount, ports.SettlementAccountReplay, "ACCT-1")
	if code != exitRegistered || !strings.Contains(replay, "已存在") {
		t.Fatalf("replay = %q code=%d", replay, code)
	}
	conflict, code := accountAnswer(commandSettlementAccount, ports.SettlementAccountConflict, "ACCT-1")
	if code != exitConflict || !strings.Contains(conflict, "冲突") {
		t.Fatalf("conflict = %q code=%d", conflict, code)
	}
}

func TestTheCatalogueCommandsTranslateBeforeTheTransaction(t *testing.T) {
	raw := []byte(`{
		"tenantId": "SYN-T1",
		"supplierId": "SUP-1",
		"legalEntityId": "LE-1",
		"auditorId": "https://issuer.example#AUDITOR-1"
	}`)
	dispatch, err := commandFor(commandSupplierAuditAuthority, raw)
	if err != nil || dispatch == nil {
		t.Fatalf("supplier-audit-authority 译装失败：%v", err)
	}
	if _, err := commandFor(commandSupplierPayableAccount, []byte(`{"accountId":"ACCT-1","extra":1}`)); err == nil {
		t.Fatal("未知字段仍被收成应付账户查问")
	}
	registered, code := catalogueAnswer(commandAmountGrammar, ports.CatalogueRegistered, "contract-clause-7")
	if code != exitRegistered || !strings.Contains(registered, "contract-clause-7") {
		t.Fatalf("registered = %q code=%d", registered, code)
	}
	conflict, code := catalogueAnswer(commandAmountGrammar, ports.CatalogueConflict, "contract-clause-7")
	if code != exitConflict || !strings.Contains(conflict, "冲突") {
		t.Fatalf("conflict = %q code=%d", conflict, code)
	}

	grammar := []byte(`{
		"tenantId": "SYN-T1",
		"subjectKind": "RECOVERY_CONTRACT",
		"subjectRef": "contract-clause-7",
		"limitMinor": 5000,
		"ratioBasisPoints": 8000,
		"deductibleMinor": 1000
	}`)
	if _, err := commandFor(commandAmountGrammar, grammar); err != nil {
		t.Fatalf("amount-grammar 译装失败：%v", err)
	}
	if _, err := commandFor(commandAmountGrammar, []byte(`{"tenantId":"SYN-T1","subjectKind":"RECOVERY_CONTRACT","subjectRef":"contract-clause-7","limitMinor":1,"ratioBasisPoints":10001,"deductibleMinor":0}`)); err == nil {
		t.Fatal("超出万分比 10000 的比例被收成文法登记")
	}
	ceiling := []byte(`{
		"tenantId": "SYN-T1",
		"supplierId": "SUP-1",
		"legalEntityId": "LE-1",
		"currency": "USD",
		"ceilingMinor": 12000
	}`)
	if _, err := commandFor(commandAuditEscalationCeiling, ceiling); err != nil {
		t.Fatalf("audit-escalation-ceiling 译装失败：%v", err)
	}
	if _, err := commandFor(commandAuditEscalationCeiling, []byte(`{"tenantId":"SYN-T1","supplierId":"SUP-1","legalEntityId":"LE-1","currency":"USD","ceilingMinor":-1}`)); err == nil {
		t.Fatal("负上限被收成越权升级登记")
	}
	fee := []byte(`{
		"tenantId": "SYN-T1",
		"ruleRef": "periodic-1/v1",
		"form": "MINIMUM_SPEND",
		"minimumMinor": 80000
	}`)
	if _, err := commandFor(commandPeriodicFee, fee); err != nil {
		t.Fatalf("periodic-fee 译装失败：%v", err)
	}
	if _, err := commandFor(commandPeriodicFee, []byte(`{"tenantId":"SYN-T1","ruleRef":"periodic-1/v1","form":"MINIMUM_SPEND","minimumMinor":1,"committedQuantity":1}`)); err == nil {
		t.Fatal("最低消费行收下了保底量")
	}
}

// Covers: AT-SA-220、AT-SA-224——确认条件与对账周期两条命令在事务之前译装：载荷形状与取值不对当场拒，不开事务。
func TestTheConditionAndCycleCommandsTranslateBeforeTheTransaction(t *testing.T) {
	for command, body := range map[string]string{
		commandChargeConfirmationCondition: `{"tenantId":"SYN-T1","feeItem":"SYN-FEE-1","basisKind":"EFFECTIVE_DELIVERY_FINALIZED"}`,
		commandStatementCycle:              `{"tenantId":"SYN-T1","accountId":"ACCT-1","kind":"MONTHLY","closingMonthDay":0,"since":"2026-10-01"}`,
	} {
		if dispatch, err := commandFor(command, []byte(body)); err != nil || dispatch == nil {
			t.Fatalf("%s 译装失败：dispatch=%v err=%v", command, dispatch, err)
		}
	}
	for name, tc := range map[string]struct{ command, body string }{
		"不认得的依据种类": {commandChargeConfirmationCondition, `{"tenantId":"SYN-T1","feeItem":"SYN-FEE-1","basisKind":"DELIVERED"}`},
		"月截 29 号":  {commandStatementCycle, `{"tenantId":"SYN-T1","accountId":"ACCT-1","kind":"MONTHLY","closingMonthDay":29,"since":"2026-10-01"}`},
		"周截不点星期几":  {commandStatementCycle, `{"tenantId":"SYN-T1","accountId":"ACCT-1","kind":"WEEKLY","since":"2026-10-01"}`},
		"周期带截单时刻":  {commandStatementCycle, `{"tenantId":"SYN-T1","accountId":"ACCT-1","kind":"DAILY","since":"2026-10-01","cutoffMinute":0}`},
	} {
		if _, err := commandFor(tc.command, []byte(tc.body)); err == nil {
			t.Fatalf("%s 被收下了", name)
		}
	}
}
