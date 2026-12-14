package documentnumber_test

import (
	"context"
	"errors"
	"testing"

	"go.idp.xyz/idp-parcel/internal/platform/docnumber"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/documentnumber"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

type issuerDouble struct {
	answer   docnumber.Assignment
	err      error
	requests []docnumber.IssueRequest
}

func (double *issuerDouble) Assign(_ context.Context, request docnumber.IssueRequest) (docnumber.Assignment, error) {
	double.requests = append(double.requests, request)
	return double.answer, double.err
}

// accountsDouble 是结算账户册的替身：account 为零值时答不在册。
type accountsDouble struct {
	account domain.SettlementAccount
	found   bool
}

func (double accountsDouble) FindByID(context.Context, domain.TenantID, domain.SettlementAccountID) (domain.SettlementAccount, bool, error) {
	return double.account, double.found, nil
}

func registeredAccount(t *testing.T) accountsDouble {
	t.Helper()
	must := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	legalEntity, err := domain.NewLegalEntityReference("SYN-LE-01")
	must(err)
	counterparty, err := domain.NewSettlementCounterpartyReference("SYN-CUSTOMER-01")
	must(err)
	currency, err := domain.NewCurrencyCode("CNY")
	must(err)
	policy, err := domain.NewSettlementPolicyReference("SYN-POLICY-01")
	must(err)
	key, err := domain.NewSettlementAccountKey(legalEntity, counterparty, domain.ChargeReceivable, currency, policy)
	must(err)
	id, err := domain.NewSettlementAccountID("SYN-ACCOUNT-01")
	must(err)
	basis, err := domain.NewResponsibilityBasis("SYN-CONTRACT-01")
	must(err)
	account, err := domain.NewSettlementAccount(id, key, domain.SettlementCounterpartyReference{}, false, basis)
	must(err)
	return accountsDouble{account: account, found: true}
}

// Covers: ADR-0025 全函数翻译——编号组件的取到号、时区未配置、撞号逐格落到端口的同名格；请求的租户、类型、开立方业务时区与「是否已用」原样交过去；
// 编号组件的错误原样上抛（调用方据此回滚开立事务）；多出来的一格不悄悄落到哪一格上。
func TestTheAssignerTranslatesEveryAssignmentOutcome(t *testing.T) {
	tenant, err := domain.NewTenantID("SYN-TENANT-01")
	if err != nil {
		t.Fatal(err)
	}
	used := func(context.Context, string) (bool, error) { return false, nil }
	request := ports.DocumentNumberRequest{
		Tenant: tenant, Type: domain.StatementDisputeDocumentNumberType.Code, IssuerTimeZone: "Asia/Shanghai", IsUsed: used,
	}
	for name, tc := range map[string]struct {
		answer docnumber.Assignment
		want   ports.DocumentNumberAssignment
	}{
		"assigned": {
			docnumber.Assignment{Outcome: docnumber.NumberAssigned, Number: "DSP-202611-00001"},
			ports.DocumentNumberAssignment{Outcome: ports.DocumentNumberAssigned, Number: "DSP-202611-00001"},
		},
		"time zone unconfigured": {
			docnumber.Assignment{Outcome: docnumber.NumberingTimeZoneNotConfigured},
			ports.DocumentNumberAssignment{Outcome: ports.DocumentNumberTimeZoneUnconfigured},
		},
		"collision": {
			docnumber.Assignment{Outcome: docnumber.NumberingRuleCollision, Skipped: docnumber.MaxSkippedNumbers},
			ports.DocumentNumberAssignment{Outcome: ports.DocumentNumberRuleCollision},
		},
		"too long": {
			docnumber.Assignment{Outcome: docnumber.NumberTooLong, Skipped: 1},
			ports.DocumentNumberAssignment{Outcome: ports.DocumentNumberTooLong},
		},
	} {
		issuer := &issuerDouble{answer: tc.answer}
		assigner, err := documentnumber.NewAssigner(issuer, registeredAccount(t))
		if err != nil {
			t.Fatal(err)
		}
		got, err := assigner.AssignDocumentNumber(t.Context(), request)
		if err != nil || got != tc.want {
			t.Fatalf("%s: %+v %v", name, got, err)
		}
		sent := issuer.requests[0]
		if sent.Tenant != "SYN-TENANT-01" || sent.Type != "STATEMENT_DISPUTE" || sent.IssuerTimeZone != "Asia/Shanghai" || sent.IsUsed == nil ||
			sent.Context[docnumber.ContextLegalEntity] != "SYN-LE-01" {
			t.Fatalf("%s: 交给编号组件的请求 = %+v", name, sent)
		}
	}

	// 账户不在册时法人留空交过去，由编号组件按规则用没用到法人决定成不成。
	unregistered := &issuerDouble{answer: docnumber.Assignment{Outcome: docnumber.NumberAssigned, Number: "DSP-202611-00002"}}
	offRegister, _ := documentnumber.NewAssigner(unregistered, accountsDouble{})
	if _, err := offRegister.AssignDocumentNumber(t.Context(), request); err != nil || unregistered.requests[0].Context[docnumber.ContextLegalEntity] != "" {
		t.Fatalf("账户不在册：%+v %v", unregistered.requests, err)
	}

	failing, _ := documentnumber.NewAssigner(&issuerDouble{err: docnumber.ErrTransactionRequired}, registeredAccount(t))
	if _, err := failing.AssignDocumentNumber(t.Context(), request); !errors.Is(err, docnumber.ErrTransactionRequired) {
		t.Fatalf("错误没原样上抛：%v", err)
	}
	unknown, _ := documentnumber.NewAssigner(&issuerDouble{answer: docnumber.Assignment{Outcome: "SOMETHING_NEW"}}, registeredAccount(t))
	if got, err := unknown.AssignDocumentNumber(t.Context(), request); err == nil {
		t.Fatalf("多出来的一格被落到了 %+v", got)
	}
	if _, err := documentnumber.NewAssigner(nil, registeredAccount(t)); err == nil {
		t.Fatal("没有编号组件也装了起来")
	}
}
