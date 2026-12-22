package accessidentity_test

import (
	"context"
	"errors"
	"testing"
	"time"

	identity "go.idp.xyz/idp-parcel/internal/accessidentity"
	veaccess "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/accessidentity"
	visibilityhttp "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/http"
)

func operationsReader(t *testing.T, verifier identity.OperatorCredentialVerifier, register operatorRegister) *veaccess.OperatorOperationsReadAuthenticator {
	t.Helper()
	minter, err := identity.NewOperatorMinter(verifier, register, identity.UnconfiguredAdmissionScope{}, func() time.Time { return operatorNow })
	if err != nil {
		t.Fatal(err)
	}
	built, err := veaccess.NewOperatorOperationsReadAuthenticator(minter)
	if err != nil {
		t.Fatal(err)
	}
	return built
}

// Covers: 票 operator-channel/35——查阅读认证方以主数据与运营查阅读铸信封，认证到操作者绑定的租户。准入范围是未配置那一只：
// 这一面若判了准入，这里就会答不在准入范围。
func TestOperationsReaderAuthenticatesToTheBoundTenantWithoutAnAdmissionCheck(t *testing.T) {
	built := operationsReader(t, operatorVerifier{}, operatorRegister{faces: []identity.CapabilityFace{identity.CapabilityMasterDataAndOperationsRead}})
	tenant, customers, err := built.AuthenticateOperationsRead(context.Background(), "presented.operator.token")
	if err != nil || tenant.String() != operatorTenant {
		t.Fatalf("tenant = %q, err = %v", tenant.String(), err)
	}
	// 没授过客户范围的什么都看不见，不当成看得见全部。
	if customers.All() || len(customers.Accounts()) != 0 {
		t.Fatalf("没授客户范围却看得见客户：%v", customers.Accounts())
	}
}

// Covers: 同上——接入身份能力的格逐格译成 visibilityhttp 的格。只持登记册配置写的操作者在这一面答未授予：两格是册上平列的
// 授予，持写不等于持读。
func TestOperationsReadGradesTranslateIntoVisibilityGrades(t *testing.T) {
	reader := operatorRegister{faces: []identity.CapabilityFace{identity.CapabilityMasterDataAndOperationsRead}}
	cases := map[string]struct {
		verifier identity.OperatorCredentialVerifier
		register operatorRegister
		token    string
		want     error
	}{
		"issuer parameters unset": {identity.UnconfiguredOperatorCredentialVerifier{}, reader, "t", visibilityhttp.ErrAccessChannelNotConfigured},
		"token missing":           {operatorVerifier{}, reader, "", visibilityhttp.ErrOperatorCredentialRejected},
		"only a write grant":      {operatorVerifier{}, operatorRegister{faces: []identity.CapabilityFace{identity.CapabilityRegistryConfigurationWrite}}, "t", visibilityhttp.ErrOperatorNotGranted},
		"issuer key set down":     {operatorVerifier{err: identity.ErrCredentialVerifierUnavailable}, reader, "t", visibilityhttp.ErrIdentityDependencyUnavailable},
		"operator register down":  {operatorVerifier{}, operatorRegister{err: errors.New("down")}, "t", visibilityhttp.ErrIdentityDependencyUnavailable},
	}
	grades := []error{visibilityhttp.ErrAccessChannelNotConfigured, visibilityhttp.ErrOperatorCredentialRejected, visibilityhttp.ErrOperatorNotGranted, visibilityhttp.ErrIdentityDependencyUnavailable}
	for name, testCase := range cases {
		t.Run(name, func(t *testing.T) {
			_, _, err := operationsReader(t, testCase.verifier, testCase.register).AuthenticateOperationsRead(context.Background(), testCase.token)
			for _, grade := range grades {
				if errors.Is(err, grade) != (grade == testCase.want) {
					t.Fatalf("err = %v: errors.Is(%v) = %v", err, grade, errors.Is(err, grade))
				}
			}
		})
	}
}
