package accessidentity_test

import (
	"testing"

	psaccess "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/accessidentity"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

const onBehalfOperator = "https://id.syn.example/dex#SYN-OPERATOR-01"

func onBehalfIdentity(t *testing.T) domain.SourceIdentity {
	t.Helper()
	tenant, _ := domain.NewTenantID(operatorTenant)
	account, _ := domain.NewCustomerAccountID("SYN-ACCOUNT-01")
	source, _ := domain.NewSource("SYN-SOURCE")
	key, _ := domain.NewSourceRequestKey("SYN-KEY-01")
	identity, err := domain.NewSourceIdentity(tenant, account, source, key)
	if err != nil {
		t.Fatal(err)
	}
	return identity
}

// Covers: 运单代录的撤回授权（dox/decisions.md「运单代录」）——请求方是代录的操作者就答允许，授权引用写明凭的是运单代录、
// 哪个租户、哪个客户账户；请求方是别的写法一律不认，这只授权器不是谁来都放行。
func TestTheOnBehalfWithdrawalAuthorizerGrantsOnlyAnOperatorRecordingOnBehalf(t *testing.T) {
	requester, err := domain.NewOnBehalfWithdrawalRequester(onBehalfOperator)
	if err != nil {
		t.Fatal(err)
	}
	granted, err := psaccess.OnBehalfWithdrawalAuthorizer{}.AuthorizeWithdrawal(t.Context(),
		ports.WithdrawalAuthorizationQuery{Identity: onBehalfIdentity(t), Requester: requester})
	if err != nil {
		t.Fatalf("代录撤回授权：%v", err)
	}
	if granted.Outcome != ports.AuthorizationGranted ||
		granted.Authority.String() != "SHIPMENT-REQUEST-RECORD-ON-BEHALF/"+operatorTenant+"/SYN-ACCOUNT-01" {
		t.Fatalf("授权 = %+v", granted)
	}

	customer, err := domain.NewWithdrawalRequesterReference("SYN-CUSTOMER-CONTACT-01")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := (psaccess.OnBehalfWithdrawalAuthorizer{}).AuthorizeWithdrawal(t.Context(),
		ports.WithdrawalAuthorizationQuery{Identity: onBehalfIdentity(t), Requester: customer}); err == nil {
		t.Fatal("客户自己的请求方也被代录授权器放行了")
	}
}

// Covers: 运单代录的取消授权——允许的答复必须带规则依据：取消编排把它记成取消决定引用的授权，允许而说不出依据的答复
// 它按授权不可用留成未决（AUTHORITY_UNAVAILABLE），代录取消就永远成不了。别的请求方不认。
func TestTheOnBehalfCancellationAuthorityGrantsWithABasisOnlyAnOperatorRecordingOnBehalf(t *testing.T) {
	parcel, _ := domain.NewDeclaredParcelID("DPCL-1")
	requester, err := domain.NewOnBehalfCancellationRequester(onBehalfOperator)
	if err != nil {
		t.Fatal(err)
	}
	judgment, configured, err := psaccess.OnBehalfCancellationAuthority{}.JudgeCancellationAuthority(t.Context(), onBehalfIdentity(t), requester, parcel)
	if err != nil {
		t.Fatalf("代录取消授权：%v", err)
	}
	if !configured || !judgment.Granted ||
		judgment.Basis.String() != "SHIPMENT-REQUEST-RECORD-ON-BEHALF/"+operatorTenant+"/SYN-ACCOUNT-01" {
		t.Fatalf("判断 = %+v, configured = %t", judgment, configured)
	}
	if _, err := domain.NewCancellationAuthorityReference(judgment.Basis.String()); err != nil {
		t.Fatalf("依据立不成取消授权引用：%v", err)
	}

	customer, err := domain.NewCancellationRequesterReference("SYN-CUSTOMER-CONTACT-01")
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := (psaccess.OnBehalfCancellationAuthority{}).JudgeCancellationAuthority(t.Context(), onBehalfIdentity(t), customer, parcel); err == nil {
		t.Fatal("客户自己的请求方也被代录授权放行了")
	}
}
