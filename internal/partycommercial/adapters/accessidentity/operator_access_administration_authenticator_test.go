package accessidentity_test

import (
	"context"
	"errors"
	"testing"
	"time"

	identity "go.idp.xyz/idp-parcel/internal/accessidentity"
	pcaccess "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/accessidentity"
	commercialhttp "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/http"
)

func administrationAuthenticator(t *testing.T, register operatorRegister) *pcaccess.OperatorAccessAdministrationAuthenticator {
	t.Helper()
	minter, err := identity.NewOperatorMinter(operatorVerifier{}, register, identity.UnconfiguredAdmissionScope{}, func() time.Time { return operatorNow })
	if err != nil {
		t.Fatal(err)
	}
	built, err := pcaccess.NewOperatorAccessAdministrationAuthenticator(minter)
	if err != nil {
		t.Fatal(err)
	}
	return built
}

// Covers: 审批职责规则登记面的认证——以操作者接入管理能力面铸信封：持这一格的人认证到绑定的租户并带出主体引用；只持登记册
// 配置写的人答未授予，规则约束的那一格授予登不了规则。
func TestAccessAdministrationIsAuthenticatedOnItsOwnFace(t *testing.T) {
	administrator := administrationAuthenticator(t, operatorRegister{faces: []identity.CapabilityFace{identity.CapabilityOperatorAccessAdministration}})
	operator, err := administrator.AuthenticateAccessAdministration(context.Background(), "presented.operator.token")
	if err != nil || operator.Tenant.String() != operatorTenant ||
		operator.Operator.Reference().String() != "https://id.syn.example/dex#SYN-OPERATOR-01" {
		t.Fatalf("operator = %+v, err = %v", operator, err)
	}

	writer := administrationAuthenticator(t, operatorRegister{faces: []identity.CapabilityFace{
		identity.CapabilityRegistryConfigurationWrite, identity.CapabilityMasterDataAndOperationsRead,
	}})
	if _, err := writer.AuthenticateAccessAdministration(context.Background(), "presented.operator.token"); !errors.Is(err, commercialhttp.ErrOperatorNotGranted) {
		t.Fatalf("只持登记册配置写与查阅读：err = %v，want 未授予", err)
	}
	if _, err := administrator.AuthenticateAccessAdministration(context.Background(), ""); !errors.Is(err, commercialhttp.ErrOperatorCredentialRejected) {
		t.Fatalf("不带令牌：err = %v，want 凭据被拒", err)
	}
}

// Covers: 可以要求的等级就是信封会译进授予集的那几格——登记面认的等级，批准门都比得到。
func TestHoldableApproverLevelsAreTheLevelsAnEnvelopeCanCarry(t *testing.T) {
	var names []string
	for _, level := range (pcaccess.HoldableApproverLevels{}).HoldableApproverLevels() {
		names = append(names, level.String())
	}
	held := authenticator(t, operatorVerifier{}, operatorRegister{faces: []identity.CapabilityFace{
		identity.CapabilityRegistryConfigurationWrite, identity.CapabilityMasterDataAndOperationsRead,
		identity.CapabilityOperatorAccessAdministration,
	}})
	operator, err := held.AuthenticateRegistryWrite(context.Background(), "presented.operator.token")
	if err != nil {
		t.Fatal(err)
	}
	carried := operator.Operator.Levels()
	if len(names) == 0 || len(names) != len(carried) {
		t.Fatalf("可以要求的等级 %v，信封带出的 %v", names, carried)
	}
	for index, level := range carried {
		if level.String() != names[index] {
			t.Fatalf("可以要求的等级 %v，信封带出的 %v", names, carried)
		}
	}
}
