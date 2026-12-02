package accessidentity_test

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	identity "go.idp.xyz/idp-parcel/internal/accessidentity"
	psaccess "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/accessidentity"
	shipmenthttp "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/http"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
)

const operatorTenant = "SYN-TENANT-01"

var operatorNow = time.Date(2026, 9, 25, 3, 0, 0, 0, time.UTC)

type operatorVerifier struct{ err error }

func (verifier operatorVerifier) VerifyOperatorCredential(_ context.Context, credential identity.OperatorCredential) (identity.OperatorSubject, error) {
	if verifier.err != nil {
		return identity.OperatorSubject{}, verifier.err
	}
	if credential.Token() == "" {
		return identity.OperatorSubject{}, identity.ErrCredentialRejected
	}
	return identity.NewOperatorSubject("https://id.syn.example/dex", "SYN-OPERATOR-01")
}

// operatorRegister 的 customers 是点名看得见的客户账户，写 identity.DataVisibilityAll 即全部；不写是没授这一类。
type operatorRegister struct {
	kinds     []identity.DecisionKind
	customers []string
	err       error
}

func (register operatorRegister) FindOperator(_ context.Context, subject identity.OperatorSubject) (identity.OperatorStanding, bool, error) {
	if register.err != nil {
		return identity.OperatorStanding{}, false, register.err
	}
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
		grant, err := identity.NewOperationDecisionGrant(operatorTenant, fmt.Sprintf("SYN-GRANT-%d", index), subject, kind, interval, "SYN-BASIS-GRANT")
		if err != nil {
			return identity.OperatorStanding{}, false, err
		}
		recorded, err := identity.NewRecordedGrant(grant, nil)
		if err != nil {
			return identity.OperatorStanding{}, false, err
		}
		grants = append(grants, recorded)
	}
	for index, reference := range register.customers {
		visibility, err := identity.NewDataVisibility(identity.DataVisibilityCustomerAccount, reference)
		if err != nil {
			return identity.OperatorStanding{}, false, err
		}
		grant, err := identity.NewDataVisibilityGrant(operatorTenant, fmt.Sprintf("SYN-GRANT-VISIBILITY-%d", index), subject, visibility, interval, "SYN-BASIS-GRANT")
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

type operatorAdmission struct {
	admitted bool
	err      error
}

func (admission operatorAdmission) Admits(context.Context, string, identity.AdmissionRequirement, time.Time) (bool, error) {
	return admission.admitted, admission.err
}

func authenticator(t *testing.T, verifier identity.OperatorCredentialVerifier, register operatorRegister, admission operatorAdmission) *psaccess.OperatorAuthenticator {
	t.Helper()
	minter, err := identity.NewOperatorMinter(verifier, register, admission, func() time.Time { return operatorNow })
	if err != nil {
		t.Fatal(err)
	}
	built, err := psaccess.NewOperatorAuthenticator(minter)
	if err != nil {
		t.Fatal(err)
	}
	return built
}

func TestGrantedOperatorAuthenticatesToTheBoundTenantAndItsIssuerQualifiedReference(t *testing.T) {
	built := authenticator(t, operatorVerifier{}, operatorRegister{kinds: []identity.DecisionKind{identity.DecisionManualReviewCompletion}}, operatorAdmission{admitted: true})
	operator, err := built.AuthenticateOperatorDecision(context.Background(), "presented.operator.token", shipmenthttp.OperatorDecisionManualReviewCompletion)
	if err != nil || operator.Tenant.String() != operatorTenant || operator.Operator != "https://id.syn.example/dex#SYN-OPERATOR-01" {
		t.Fatalf("operator = %+v, err = %v", operator, err)
	}
}

// Covers: 认证出的身份带着信封上的客户可见范围——没授这一类是什么都看不见，点名的只看得见点名的，显式的全部才是全部。
// 它不是这一口的门：没授可见范围照样认证得过，收不收窄由读它的口定。
func TestTheAuthenticatedOperatorCarriesItsCustomerVisibility(t *testing.T) {
	kinds := []identity.DecisionKind{identity.DecisionShipmentRequestRecordOnBehalf}
	account := func(raw string) domain.CustomerAccountID {
		id, err := domain.NewCustomerAccountID(raw)
		if err != nil {
			t.Fatal(err)
		}
		return id
	}
	for name, probe := range map[string]struct {
		customers []string
		sees      map[string]bool
	}{
		"没授":   {nil, map[string]bool{"SYN-ACCOUNT-01": false, "SYN-ACCOUNT-02": false}},
		"点名一个": {[]string{"SYN-ACCOUNT-01"}, map[string]bool{"SYN-ACCOUNT-01": true, "SYN-ACCOUNT-02": false}},
		"全部":   {[]string{identity.DataVisibilityAll}, map[string]bool{"SYN-ACCOUNT-01": true, "SYN-ACCOUNT-02": true}},
	} {
		built := authenticator(t, operatorVerifier{}, operatorRegister{kinds: kinds, customers: probe.customers}, operatorAdmission{admitted: true})
		operator, err := built.AuthenticateOperatorDecision(context.Background(), "t", shipmenthttp.OperatorDecisionShipmentRequestRecordOnBehalf)
		if err != nil {
			t.Fatalf("%s：认证 %v", name, err)
		}
		for raw, want := range probe.sees {
			if got := operator.Customers.Sees(account(raw)); got != want {
				t.Errorf("%s：看得见 %s = %v, want %v", name, raw, got, want)
			}
		}
	}
}

func TestEveryPSDecisionMapsToItsOwnDecisionKind(t *testing.T) {
	decisions := map[shipmenthttp.OperatorDecision]identity.DecisionKind{
		shipmenthttp.OperatorDecisionManualReviewCompletion: identity.DecisionManualReviewCompletion,
		shipmenthttp.OperatorDecisionActiveRejection:        identity.DecisionActiveRejection,
		shipmenthttp.OperatorDecisionAuthorizedDisposition:  identity.DecisionAuthorizedDisposition,
	}
	for decision, kind := range decisions {
		for other, otherKind := range decisions {
			built := authenticator(t, operatorVerifier{}, operatorRegister{kinds: []identity.DecisionKind{otherKind}}, operatorAdmission{admitted: true})
			_, err := built.AuthenticateOperatorDecision(context.Background(), "t", decision)
			if (other == decision) != (err == nil) {
				t.Fatalf("decision %s with a grant for %s (%s): err = %v", decision, other, kind, err)
			}
		}
	}
}

func TestIdentityGradesTranslateIntoParcelShipmentGrades(t *testing.T) {
	granted := operatorRegister{kinds: []identity.DecisionKind{identity.DecisionManualReviewCompletion}}
	cases := map[string]struct {
		verifier  identity.OperatorCredentialVerifier
		register  operatorRegister
		admission operatorAdmission
		token     string
		want      error
	}{
		"issuer parameters unset":    {identity.UnconfiguredOperatorCredentialVerifier{}, granted, operatorAdmission{admitted: true}, "t", shipmenthttp.ErrAccessChannelNotConfigured},
		"token missing":              {operatorVerifier{}, granted, operatorAdmission{admitted: true}, "", shipmenthttp.ErrOperatorCredentialRejected},
		"no grant":                   {operatorVerifier{}, operatorRegister{}, operatorAdmission{admitted: true}, "t", shipmenthttp.ErrOperatorNotGranted},
		"outside admission":          {operatorVerifier{}, granted, operatorAdmission{}, "t", shipmenthttp.ErrOutsideAdmissionScope},
		"issuer key set unreachable": {operatorVerifier{err: identity.ErrCredentialVerifierUnavailable}, granted, operatorAdmission{admitted: true}, "t", shipmenthttp.ErrIdentityDependencyUnavailable},
		"register down":              {operatorVerifier{}, operatorRegister{err: errors.New("down")}, operatorAdmission{admitted: true}, "t", shipmenthttp.ErrIdentityDependencyUnavailable},
		"admission unreadable":       {operatorVerifier{}, granted, operatorAdmission{err: errors.New("down")}, "t", shipmenthttp.ErrIdentityDependencyUnavailable},
	}
	grades := []error{shipmenthttp.ErrAccessChannelNotConfigured, shipmenthttp.ErrOperatorCredentialRejected, shipmenthttp.ErrOperatorNotGranted, shipmenthttp.ErrOutsideAdmissionScope, shipmenthttp.ErrIdentityDependencyUnavailable}
	for name, testCase := range cases {
		t.Run(name, func(t *testing.T) {
			_, err := authenticator(t, testCase.verifier, testCase.register, testCase.admission).
				AuthenticateOperatorDecision(context.Background(), testCase.token, shipmenthttp.OperatorDecisionManualReviewCompletion)
			for _, grade := range grades {
				if errors.Is(err, grade) != (grade == testCase.want) {
					t.Fatalf("err = %v: errors.Is(%v) = %v", err, grade, errors.Is(err, grade))
				}
			}
		})
	}
}
