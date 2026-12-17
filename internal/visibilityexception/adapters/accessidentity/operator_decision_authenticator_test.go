package accessidentity_test

import (
	"context"
	"errors"
	"testing"
	"time"

	identity "go.idp.xyz/idp-parcel/internal/accessidentity"
	veaccess "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/accessidentity"
	visibilityhttp "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/http"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
)

// decisionRegister 是一本只登了「运营决定」授予的操作者册：每种决定一行授予。
type decisionRegister struct {
	kinds []identity.DecisionKind
	// customers 是另登的客户可见授予；空即一位客户都看不见。
	customers []string
}

func (register decisionRegister) FindOperator(_ context.Context, subject identity.OperatorSubject) (identity.OperatorStanding, bool, error) {
	binding, err := identity.NewOperatorBinding(subject, operatorTenant, "SYN-BASIS-BINDING")
	if err != nil {
		return identity.OperatorStanding{}, false, err
	}
	interval, err := identity.NewEffectiveInterval(operatorNow.Add(-time.Hour), time.Time{})
	if err != nil {
		return identity.OperatorStanding{}, false, err
	}
	var grants []identity.RecordedGrant
	for index, kind := range register.kinds {
		grant, err := identity.NewOperationDecisionGrant(operatorTenant, "SYN-DECISION-"+string(rune('A'+index)), subject, kind, interval, "SYN-BASIS-GRANT")
		if err != nil {
			return identity.OperatorStanding{}, false, err
		}
		recorded, err := identity.NewRecordedGrant(grant, nil)
		if err != nil {
			return identity.OperatorStanding{}, false, err
		}
		grants = append(grants, recorded)
	}
	for _, account := range register.customers {
		scope, err := identity.NewDataVisibility(identity.DataVisibilityCustomerAccount, account)
		if err != nil {
			return identity.OperatorStanding{}, false, err
		}
		grant, err := identity.NewDataVisibilityGrant(operatorTenant, "SYN-SIGHT-"+account, subject, scope, interval, "SYN-BASIS-GRANT")
		if err != nil {
			return identity.OperatorStanding{}, false, err
		}
		recorded, err := identity.NewRecordedGrant(grant, nil)
		if err != nil {
			return identity.OperatorStanding{}, false, err
		}
		grants = append(grants, recorded)
	}
	standing, err := identity.NewOperatorStanding(binding, grants)
	return standing, err == nil, err
}

type admittingEverything struct{}

func (admittingEverything) Admits(context.Context, string, identity.AdmissionRequirement, time.Time) (bool, error) {
	return true, nil
}

func decisionAuthenticator(t *testing.T, register decisionRegister, admission identity.AdmissionScope) *veaccess.OperatorDecisionAuthenticator {
	t.Helper()
	minter, err := identity.NewOperatorMinter(operatorVerifier{}, register, admission, func() time.Time { return operatorNow })
	if err != nil {
		t.Fatal(err)
	}
	built, err := veaccess.NewOperatorDecisionAuthenticator(minter)
	if err != nil {
		t.Fatal(err)
	}
	return built
}

// Covers: 异常案件三种决定的认证——持有接单授予的操作者按接单认证，交回册上绑定的租户与「发行方#sub」形的操作者；同一
// 个人拿接单的授予认证关闭，答未授予（授予粒度等于权力粒度）；运营决定带准入要求，准入范围没登时答不在准入范围。
func TestACaseDecisionNeedsItsOwnGrantAndAnAdmittedWrite(t *testing.T) {
	onlyTakeUp := decisionRegister{kinds: []identity.DecisionKind{identity.DecisionExceptionCaseTakeUp}}

	granted := decisionAuthenticator(t, onlyTakeUp, admittingEverything{})
	operator, err := granted.AuthenticateOperatorDecision(context.Background(), "presented.operator.token", visibilityhttp.OperatorDecisionExceptionCaseTakeUp)
	if err != nil || operator.Tenant.String() != operatorTenant || operator.Operator != "https://id.syn.example/dex#SYN-OPERATOR-01" {
		t.Fatalf("operator = %+v, err = %v", operator, err)
	}
	if _, err := granted.AuthenticateOperatorDecision(context.Background(), "presented.operator.token", visibilityhttp.OperatorDecisionExceptionCaseClosure); !errors.Is(err, visibilityhttp.ErrOperatorNotGranted) {
		t.Fatalf("err = %v, want ErrOperatorNotGranted——能接单不等于能关闭", err)
	}

	outside := decisionAuthenticator(t, onlyTakeUp, identity.UnconfiguredAdmissionScope{})
	if _, err := outside.AuthenticateOperatorDecision(context.Background(), "presented.operator.token", visibilityhttp.OperatorDecisionExceptionCaseTakeUp); !errors.Is(err, visibilityhttp.ErrOutsideAdmissionScope) {
		t.Fatalf("err = %v, want ErrOutsideAdmissionScope", err)
	}
}

// 替客户办事的口（登记索赔、撤回索赔）按操作者册上的客户可见范围收窄：点名的只看得见那一位，登了全部的谁都看得见，没登的一位都
// 看不见——漏登不等于全部。
func TestADecisionCarriesWhichCustomersTheOperatorMaySee(t *testing.T) {
	for name, test := range map[string]struct {
		customers   []string
		own, others bool
	}{
		"点名一位": {customers: []string{"SYN-ACCOUNT-01"}, own: true},
		"全部":   {customers: []string{identity.DataVisibilityAll}, own: true, others: true},
		"没登":   {},
	} {
		t.Run(name, func(t *testing.T) {
			register := decisionRegister{kinds: []identity.DecisionKind{identity.DecisionClaimRecordOnBehalf}, customers: test.customers}
			operator, err := decisionAuthenticator(t, register, admittingEverything{}).
				AuthenticateOperatorDecision(context.Background(), "presented.operator.token", visibilityhttp.OperatorDecisionClaimRecordOnBehalf)
			if err != nil {
				t.Fatal(err)
			}
			for account, want := range map[string]bool{"SYN-ACCOUNT-01": test.own, "SYN-ACCOUNT-02": test.others} {
				reference, err := domain.NewCustomerAccountReference(account)
				if err != nil {
					t.Fatal(err)
				}
				if got := operator.Customers(reference); got != want {
					t.Errorf("看得见 %s = %v，want %v", account, got, want)
				}
			}
		})
	}
}
