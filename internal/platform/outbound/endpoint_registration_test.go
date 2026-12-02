package outbound_test

import (
	"errors"
	"testing"

	"go.idp.xyz/idp-parcel/internal/platform/outbound"
)

// Covers: dox/decisions.md「面单渠道」——出向端点的地址只收绝对的 https（回环上的 http 给本机沙箱替身用）、不带账号口令；
// 想借回环那一格溜进来的几种写法都被拒。
func TestParseEndpointAddressOnlyAdmitsHTTPSOrLoopbackHTTP(t *testing.T) {
	for _, address := range []string{
		"https://apis.syn.example", "https://apis.syn.example/base/", "HTTPS://apis.syn.example",
		"http://127.0.0.1:8089", "http://localhost:8089", "http://[::1]:8089",
	} {
		if _, err := outbound.ParseEndpointAddress(address); err != nil {
			t.Errorf("%s 被拒：%v", address, err)
		}
	}
	for _, address := range []string{
		"", "/labels/v3", "apis.syn.example", "ftp://apis.syn.example", "http://apis.syn.example",
		"http://localhost.evil.example", "http://127.0.0.1@evil.example", "https://user:pw@apis.syn.example",
		"http://10.0.0.5:8089",
	} {
		if _, err := outbound.ParseEndpointAddress(address); !errors.Is(err, outbound.ErrEndpointRegistrationRefused) {
			t.Errorf("%s：err = %v, want ErrEndpointRegistrationRefused", address, err)
		}
	}
}

// Covers: dox/decisions.md「面单渠道」——凭据变量名是 <前缀><租户段>__<名字>：别的租户的变量、没带租户段的变量、短标识的
// 租户够长标识租户的变量、别的前缀下的变量都不算这个租户的。
func TestCredentialVariableBelongsToItsTenantOnly(t *testing.T) {
	const prefix = "IDP_PARCEL_SYN_"
	if segment := outbound.CredentialTenantSegment("syn.Tenant-01"); segment != "SYN_TENANT_01" {
		t.Fatalf("租户段 = %q, want SYN_TENANT_01", segment)
	}
	if shape := outbound.CredentialVariableShape(prefix, "SYN-TENANT-01"); shape != "IDP_PARCEL_SYN_SYN_TENANT_01__<NAME>" {
		t.Fatalf("shape = %q", shape)
	}
	cases := []struct {
		tenant, name string
		belongs      bool
	}{
		{"SYN-TENANT-01", "IDP_PARCEL_SYN_SYN_TENANT_01__USPS", true},
		{"SYN-TENANT-01", "IDP_PARCEL_SYN_SYN_TENANT_01__USPS_PROD_2", true},
		{"SYN-TENANT-01", "IDP_PARCEL_SYN_SYN_TENANT_02__USPS", false},
		{"SYN-TENANT-01", "IDP_PARCEL_SYN_USPS", false},
		{"SYN-TENANT-01", "IDP_PARCEL_SYN_SYN_TENANT_01_USPS", false},
		{"SYN-TENANT-01", "IDP_PARCEL_SYN_SYN_TENANT_01__", false},
		{"SYN-TENANT-01", "IDP_PARCEL_SYN_SYN_TENANT_01__usps", false},
		{"SYN-TENANT-01", "IDP_PARCEL_OTHER_SYN_TENANT_01__USPS", false},
		{"SYN-TENANT-01", "DATABASE_URL", false},
		{"SYN", "IDP_PARCEL_SYN_SYN_TENANT_01__USPS", false},
		{"SYN", "IDP_PARCEL_SYN_SYN___USPS", false},
		{"", "IDP_PARCEL_SYN___USPS", false},
	}
	for _, testCase := range cases {
		if got := outbound.CredentialVariableBelongsTo(prefix, testCase.tenant, testCase.name); got != testCase.belongs {
			t.Errorf("tenant %q name %q = %v, want %v", testCase.tenant, testCase.name, got, testCase.belongs)
		}
	}
}
