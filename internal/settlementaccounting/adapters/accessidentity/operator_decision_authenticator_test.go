package accessidentity_test

import (
	"context"
	"errors"
	"testing"
	"time"

	identity "go.idp.xyz/idp-parcel/internal/accessidentity"
	saaccess "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/accessidentity"
	settlementhttp "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/http"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

type decisionVerifier struct{}

func (decisionVerifier) VerifyOperatorCredential(_ context.Context, credential identity.OperatorCredential) (identity.OperatorSubject, error) {
	if credential.Token() == "" {
		return identity.OperatorSubject{}, identity.ErrCredentialRejected
	}
	return identity.NewOperatorSubject("https://id.syn.example/dex", "SYN-FINANCE-01")
}

// decisionRegister 是操作者册的替身：主体绑演示租户，逐种持有给定的运营决定授予。
type decisionRegister struct{ kinds []identity.DecisionKind }

func (register decisionRegister) FindOperator(_ context.Context, subject identity.OperatorSubject) (identity.OperatorStanding, bool, error) {
	binding, err := identity.NewOperatorBinding(subject, "SYN-TENANT-01", "SYN-BASIS-BINDING")
	if err != nil {
		return identity.OperatorStanding{}, false, err
	}
	interval, err := identity.NewEffectiveInterval(fundsNow.Add(-time.Hour), time.Time{})
	if err != nil {
		return identity.OperatorStanding{}, false, err
	}
	var grants []identity.RecordedGrant
	for index, kind := range register.kinds {
		grant, err := identity.NewOperationDecisionGrant("SYN-TENANT-01", "SYN-GRANT-D"+string(rune('A'+index)), subject, kind, interval, "SYN-BASIS-GRANT")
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

// decisionAdmission 只放行列出的事实类型，记下被问的要求。
type decisionAdmission struct {
	admitted map[string]bool
	asked    *[]identity.AdmissionRequirement
}

func (scope decisionAdmission) Admits(_ context.Context, _ string, requirement identity.AdmissionRequirement, _ time.Time) (bool, error) {
	*scope.asked = append(*scope.asked, requirement)
	return scope.admitted[requirement.FactKind], nil
}

func decisionAuthenticator(t *testing.T, register decisionRegister, scope identity.AdmissionScope) *saaccess.OperatorDecisionAuthenticator {
	t.Helper()
	minter, err := identity.NewOperatorMinter(decisionVerifier{}, register, scope, func() time.Time { return fundsNow })
	if err != nil {
		t.Fatal(err)
	}
	built, err := saaccess.NewOperatorDecisionAuthenticator(minter)
	if err != nil {
		t.Fatal(err)
	}
	return built
}

// Covers: AT-SA-201（认证半边）——按外部资金事实采用这一种决定铸信封并判准入（能力 OPERATION_DECISION、事实类型取决定种类）；只持
// 监管凭证登记的操作者答无此种授予；准入范围没登答不在准入范围；没令牌答令牌不过。交回的操作者是「发行方#sub」。
func TestFundsAdoptionAuthenticatesItsOwnKindAndAsksTheAdmissionScope(t *testing.T) {
	var asked []identity.AdmissionRequirement
	built := decisionAuthenticator(t, decisionRegister{kinds: []identity.DecisionKind{identity.DecisionExternalFundsFactAdoption}},
		decisionAdmission{admitted: map[string]bool{"EXTERNAL_FUNDS_FACT_ADOPTION": true}, asked: &asked})

	operator, err := built.AuthenticateOperatorDecision(context.Background(), "presented.operator.token", settlementhttp.OperatorDecisionExternalFundsFactAdoption)
	if err != nil || operator.Tenant.String() != "SYN-TENANT-01" || operator.Operator != "https://id.syn.example/dex#SYN-FINANCE-01" {
		t.Fatalf("operator = %+v err = %v", operator, err)
	}
	if len(asked) != 1 || asked[0].Capability != "OPERATION_DECISION" || asked[0].FactKind != "EXTERNAL_FUNDS_FACT_ADOPTION" {
		t.Fatalf("准入要求 = %+v", asked)
	}
	if _, err := built.AuthenticateOperatorDecision(context.Background(), "", settlementhttp.OperatorDecisionExternalFundsFactAdoption); !errors.Is(err, settlementhttp.ErrOperatorCredentialRejected) {
		t.Fatalf("没令牌：err = %v", err)
	}

	credentialOnly := decisionAuthenticator(t, decisionRegister{kinds: []identity.DecisionKind{identity.DecisionRegulatoryCredentialRegistration}},
		decisionAdmission{admitted: map[string]bool{"EXTERNAL_FUNDS_FACT_ADOPTION": true}, asked: &asked})
	if _, err := credentialOnly.AuthenticateOperatorDecision(context.Background(), "presented.operator.token", settlementhttp.OperatorDecisionExternalFundsFactAdoption); !errors.Is(err, settlementhttp.ErrOperatorNotGranted) {
		t.Fatalf("只持凭证登记的去采用资金事实：err = %v", err)
	}
	unadmitted := decisionAuthenticator(t, decisionRegister{kinds: []identity.DecisionKind{identity.DecisionExternalFundsFactAdoption}},
		decisionAdmission{admitted: map[string]bool{}, asked: &asked})
	if _, err := unadmitted.AuthenticateOperatorDecision(context.Background(), "presented.operator.token", settlementhttp.OperatorDecisionExternalFundsFactAdoption); !errors.Is(err, settlementhttp.ErrOutsideAdmissionScope) {
		t.Fatalf("准入没登：err = %v", err)
	}
}

// visibilityRegister 在 decisionRegister 之上再授客户可见范围与主数据与运营查阅。
type visibilityRegister struct {
	decisionRegister
	accounts []string
}

func (register visibilityRegister) FindOperator(ctx context.Context, subject identity.OperatorSubject) (identity.OperatorStanding, bool, error) {
	interval, err := identity.NewEffectiveInterval(fundsNow.Add(-time.Hour), time.Time{})
	if err != nil {
		return identity.OperatorStanding{}, false, err
	}
	binding, err := identity.NewOperatorBinding(subject, "SYN-TENANT-01", "SYN-BASIS-BINDING")
	if err != nil {
		return identity.OperatorStanding{}, false, err
	}
	var grants []identity.RecordedGrant
	record := func(grant identity.OperatorGrant, err error) error {
		if err != nil {
			return err
		}
		recorded, err := identity.NewRecordedGrant(grant, nil)
		grants = append(grants, recorded)
		return err
	}
	for index, kind := range register.kinds {
		if err := record(identity.NewOperationDecisionGrant("SYN-TENANT-01", "SYN-GRANT-D"+string(rune('A'+index)), subject, kind, interval, "SYN-BASIS-GRANT")); err != nil {
			return identity.OperatorStanding{}, false, err
		}
	}
	if err := record(identity.NewOperatorGrant("SYN-TENANT-01", "SYN-GRANT-READ", subject, identity.CapabilityMasterDataAndOperationsRead, interval, "SYN-BASIS-GRANT")); err != nil {
		return identity.OperatorStanding{}, false, err
	}
	for _, account := range register.accounts {
		visibility, err := identity.NewDataVisibility(identity.DataVisibilityCustomerAccount, account)
		if err != nil {
			return identity.OperatorStanding{}, false, err
		}
		if err := record(identity.NewDataVisibilityGrant("SYN-TENANT-01", "SYN-GRANT-V-"+account, subject, visibility, interval, "SYN-BASIS-GRANT")); err != nil {
			return identity.OperatorStanding{}, false, err
		}
	}
	standing, err := identity.NewOperatorStanding(binding, grants)
	return standing, err == nil, err
}

// Covers: 查阅与运营决定两只认证方都把信封上的客户可见范围带出来——没授什么都看不见，点名的只看得见点名的，`*` 是全部。
func TestTheCustomerVisibilityOnTheEnvelopeReachesSettlement(t *testing.T) {
	for _, granted := range []struct {
		accounts          []string
		all, first, other bool
	}{
		{nil, false, false, false},
		{[]string{"SYN-ACCOUNT-01"}, false, true, false},
		{[]string{"*"}, true, true, true},
	} {
		register := visibilityRegister{decisionRegister{kinds: []identity.DecisionKind{identity.DecisionFundsMapping}}, granted.accounts}
		var asked []identity.AdmissionRequirement
		minter, err := identity.NewOperatorMinter(decisionVerifier{}, register, decisionAdmission{admitted: map[string]bool{"FUNDS_MAPPING": true}, asked: &asked},
			func() time.Time { return fundsNow })
		if err != nil {
			t.Fatal(err)
		}
		reading, err := saaccess.NewOperatorOperationsReadAuthenticator(minter)
		if err != nil {
			t.Fatal(err)
		}
		_, read, err := reading.AuthenticateOperationsRead(context.Background(), "presented.operator.token")
		if err != nil {
			t.Fatal(err)
		}
		deciding, err := saaccess.NewOperatorDecisionAuthenticator(minter)
		if err != nil {
			t.Fatal(err)
		}
		operator, err := deciding.AuthenticateOperatorDecision(context.Background(), "presented.operator.token", settlementhttp.OperatorDecisionFundsMapping)
		if err != nil {
			t.Fatal(err)
		}
		for _, visible := range []domain.CustomerVisibility{read, operator.Customers} {
			if visible.All() != granted.all || visible.Sees("SYN-ACCOUNT-01") != granted.first || visible.Sees("SYN-ACCOUNT-02") != granted.other {
				t.Errorf("授了 %v，看得见的 = %+v", granted.accounts, visible)
			}
		}
	}
}
