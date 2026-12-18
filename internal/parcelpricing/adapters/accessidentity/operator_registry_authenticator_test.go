package accessidentity_test

import (
	"context"
	"errors"
	"testing"
	"time"

	identity "go.idp.xyz/idp-parcel/internal/accessidentity"
	ppaccess "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/accessidentity"
	pricinghttp "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/http"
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

type operatorRegister struct {
	faces []identity.CapabilityFace
	err   error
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
	for index, face := range register.faces {
		grant, err := identity.NewOperatorGrant(operatorTenant, "SYN-GRANT-"+string(rune('A'+index)), subject, face, interval, "SYN-BASIS-GRANT")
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

func authenticator(t *testing.T, verifier identity.OperatorCredentialVerifier, register operatorRegister) *ppaccess.OperatorRegistryAuthenticator {
	t.Helper()
	minter, err := identity.NewOperatorMinter(verifier, register, identity.UnconfiguredAdmissionScope{}, func() time.Time { return operatorNow })
	if err != nil {
		t.Fatal(err)
	}
	built, err := ppaccess.NewOperatorRegistryAuthenticator(minter)
	if err != nil {
		t.Fatal(err)
	}
	return built
}

func TestRegistryWriterAuthenticatesToTheBoundTenantWithoutAnAdmissionCheck(t *testing.T) {
	// 准入范围是未配置那一只：登记写面若判了准入，这里就会答不在准入范围。
	built := authenticator(t, operatorVerifier{}, operatorRegister{faces: []identity.CapabilityFace{identity.CapabilityRegistryConfigurationWrite}})
	operator, err := built.AuthenticateRegistryWrite(context.Background(), "presented.operator.token")
	if err != nil || operator.Tenant.String() != operatorTenant || operator.Operator != "https://id.syn.example/dex#SYN-OPERATOR-01" {
		t.Fatalf("operator = %+v, err = %v", operator, err)
	}
}

// Covers: 票 price-card-import/04「操作者主体消费面」——批准门要的授予集由这里从信封译出：持有的能力面逐格译成授予名，没持有的不进。
func TestTheGrantSetCarriesTheFacesTheEnvelopeHolds(t *testing.T) {
	both := authenticator(t, operatorVerifier{}, operatorRegister{faces: []identity.CapabilityFace{
		identity.CapabilityRegistryConfigurationWrite, identity.CapabilityMasterDataAndOperationsRead,
	}})
	operator, err := both.AuthenticateRegistryWrite(context.Background(), "presented.operator.token")
	if err != nil || len(operator.Grants) != 2 ||
		operator.Grants[0] != "REGISTRY_CONFIGURATION_WRITE" || operator.Grants[1] != "MASTER_DATA_AND_OPERATIONS_READ" {
		t.Fatalf("grants = %v, err = %v", operator.Grants, err)
	}
	writerOnly := authenticator(t, operatorVerifier{}, operatorRegister{faces: []identity.CapabilityFace{identity.CapabilityRegistryConfigurationWrite}})
	operator, err = writerOnly.AuthenticateRegistryWrite(context.Background(), "presented.operator.token")
	if err != nil || len(operator.Grants) != 1 || operator.Grants[0] != "REGISTRY_CONFIGURATION_WRITE" {
		t.Fatalf("grants = %v, err = %v", operator.Grants, err)
	}
}

func TestRegistryGradesTranslateIntoPricingGrades(t *testing.T) {
	writer := operatorRegister{faces: []identity.CapabilityFace{identity.CapabilityRegistryConfigurationWrite}}
	cases := map[string]struct {
		verifier identity.OperatorCredentialVerifier
		register operatorRegister
		token    string
		want     error
	}{
		"issuer parameters unset": {identity.UnconfiguredOperatorCredentialVerifier{}, writer, "t", pricinghttp.ErrAccessChannelNotConfigured},
		"token missing":           {operatorVerifier{}, writer, "", pricinghttp.ErrOperatorCredentialRejected},
		"only a read grant":       {operatorVerifier{}, operatorRegister{faces: []identity.CapabilityFace{identity.CapabilityMasterDataAndOperationsRead}}, "t", pricinghttp.ErrOperatorNotGranted},
		"issuer key set down":     {operatorVerifier{err: identity.ErrCredentialVerifierUnavailable}, writer, "t", pricinghttp.ErrIdentityDependencyUnavailable},
		"operator register down":  {operatorVerifier{}, operatorRegister{err: errors.New("down")}, "t", pricinghttp.ErrIdentityDependencyUnavailable},
	}
	grades := []error{pricinghttp.ErrAccessChannelNotConfigured, pricinghttp.ErrOperatorCredentialRejected, pricinghttp.ErrOperatorNotGranted, pricinghttp.ErrIdentityDependencyUnavailable}
	for name, testCase := range cases {
		t.Run(name, func(t *testing.T) {
			_, err := authenticator(t, testCase.verifier, testCase.register).AuthenticateRegistryWrite(context.Background(), testCase.token)
			for _, grade := range grades {
				if errors.Is(err, grade) != (grade == testCase.want) {
					t.Fatalf("err = %v: errors.Is(%v) = %v", err, grade, errors.Is(err, grade))
				}
			}
		})
	}
}

func TestDraftListingNeedsReadAlongsideIndependentApproval(t *testing.T) {
	const approve = identity.CapabilityPriceCardApproval
	const view = identity.CapabilityMasterDataAndOperationsRead
	const write = identity.CapabilityRegistryConfigurationWrite
	for _, c := range []struct {
		faces                []identity.CapabilityFace
		list, approval, edit bool
	}{
		{[]identity.CapabilityFace{approve}, false, true, false},
		{[]identity.CapabilityFace{view}, false, false, false},
		{[]identity.CapabilityFace{identity.CapabilityReferenceReview, view}, false, false, false},
		{[]identity.CapabilityFace{approve, view}, true, true, false},
		{[]identity.CapabilityFace{write}, true, true, true},
	} {
		auth := authenticator(t, operatorVerifier{}, operatorRegister{faces: c.faces})
		for name, pair := range map[string]struct {
			auth *ppaccess.OperatorRegistryAuthenticator
			want bool
		}{
			"查阅":   {auth.ForPriceCardDraftRead(), c.list},
			"批准入口": {auth.ForApproval(approve), c.approval},
			"配置写":  {auth, c.edit},
		} {
			_, err := pair.auth.AuthenticateRegistryWrite(t.Context(), "SYN-TOKEN")
			if (err == nil) != pair.want || err != nil && !errors.Is(err, pricinghttp.ErrOperatorNotGranted) {
				t.Fatalf("%s %v: %v", name, c.faces, err)
			}
		}
	}
}
