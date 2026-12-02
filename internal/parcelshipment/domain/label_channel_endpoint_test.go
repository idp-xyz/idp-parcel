package domain_test

import (
	"errors"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
)

func labelChannelEndpointSpec(t *testing.T) domain.LabelChannelEndpointSpec {
	t.Helper()
	return domain.LabelChannelEndpointSpec{
		Tenant:         mustValue(t, domain.NewTenantID, "SYN-TENANT-01"),
		ChannelAccount: mustValue(t, domain.NewChannelAccountReference, "SYN-ACCT-USPS"),
		Kind:           mustValue(t, domain.NewLabelChannelKind, " usps "),
		Endpoint:       "https://apis-tem.syn.example/",
		CredentialVar:  "IDP_PARCEL_LABEL_SYN_TENANT_01__USPS",
		Timeout:        8 * time.Second,
		Settings:       map[string]string{" mailClass ": "USPS_GROUND_ADVANTAGE"},
	}
}

// Covers: 渠道端点的形状门——kind 归成大写；固定取值的键去两端空白、交回的是副本；地址只收绝对的 https，回环上的 http 给
// 本机沙箱替身用；不带账号口令；凭据只记变量名，必带 IDP_PARCEL_LABEL_ 前缀、本租户的租户段与两个下划线——别的租户的
// 变量、没带租户段的变量、拿本租户段当前缀去够别的租户的变量都指名不了；超时必须给且为正（没有默认超时）。
func TestALabelChannelEndpointOnlyAdmitsASafeAddressANamedCredentialAndAnExplicitTimeout(t *testing.T) {
	endpoint, err := domain.NewLabelChannelEndpoint(labelChannelEndpointSpec(t))
	if err != nil {
		t.Fatalf("成立的端点被拒：%v", err)
	}
	if endpoint.Kind().String() != "USPS" || endpoint.Endpoint() != "https://apis-tem.syn.example/" || endpoint.Timeout() != 8*time.Second {
		t.Fatalf("endpoint = %+v", endpoint)
	}
	if value, found := endpoint.Setting("mailClass"); !found || value != "USPS_GROUND_ADVANTAGE" {
		t.Fatalf("mailClass = %q found = %v", value, found)
	}
	endpoint.Settings()["mailClass"] = "CHANGED"
	if value, _ := endpoint.Setting("mailClass"); value != "USPS_GROUND_ADVANTAGE" {
		t.Fatal("Settings() 交出了内部那一份")
	}

	if segment := domain.LabelChannelCredentialTenantSegment(mustValue(t, domain.NewTenantID, "syn.Tenant-01")); segment != "SYN_TENANT_01" {
		t.Fatalf("租户段 = %q, want SYN_TENANT_01", segment)
	}

	loopback := labelChannelEndpointSpec(t)
	loopback.Endpoint = "http://127.0.0.1:8089"
	if _, err := domain.NewLabelChannelEndpoint(loopback); err != nil {
		t.Fatalf("回环上的 http 被拒：%v", err)
	}

	for name, reshape := range map[string]func(*domain.LabelChannelEndpointSpec){
		"plain http off loopback": func(spec *domain.LabelChannelEndpointSpec) { spec.Endpoint = "http://apis.syn.example" },
		"relative address":        func(spec *domain.LabelChannelEndpointSpec) { spec.Endpoint = "/labels/v3" },
		"other scheme":            func(spec *domain.LabelChannelEndpointSpec) { spec.Endpoint = "ftp://apis.syn.example" },
		"userinfo":                func(spec *domain.LabelChannelEndpointSpec) { spec.Endpoint = "https://user:pw@apis.syn.example" },
		"unprefixed credential":   func(spec *domain.LabelChannelEndpointSpec) { spec.CredentialVar = "DATABASE_URL" },
		"another tenant's credential": func(spec *domain.LabelChannelEndpointSpec) {
			spec.CredentialVar = "IDP_PARCEL_LABEL_SYN_TENANT_02__USPS"
		},
		"credential without tenant segment": func(spec *domain.LabelChannelEndpointSpec) { spec.CredentialVar = "IDP_PARCEL_LABEL_USPS" },
		"credential with a single underscore after the tenant": func(spec *domain.LabelChannelEndpointSpec) {
			spec.CredentialVar = "IDP_PARCEL_LABEL_SYN_TENANT_01_USPS"
		},
		"credential with no name after the tenant": func(spec *domain.LabelChannelEndpointSpec) {
			spec.CredentialVar = "IDP_PARCEL_LABEL_SYN_TENANT_01__"
		},
		"a shorter tenant reaching a longer tenant's credential": func(spec *domain.LabelChannelEndpointSpec) {
			spec.Tenant = mustValue(t, domain.NewTenantID, "SYN")
			spec.CredentialVar = "IDP_PARCEL_LABEL_SYN_TENANT_01__USPS"
		},
		"a tenant reaching a credential whose tenant segment only adds an underscore": func(spec *domain.LabelChannelEndpointSpec) {
			spec.Tenant = mustValue(t, domain.NewTenantID, "SYN")
			spec.CredentialVar = "IDP_PARCEL_LABEL_SYN___USPS"
		},
		"lowercase credential": func(spec *domain.LabelChannelEndpointSpec) {
			spec.CredentialVar = "IDP_PARCEL_LABEL_SYN_TENANT_01__usps"
		},
		"bare prefix":        func(spec *domain.LabelChannelEndpointSpec) { spec.CredentialVar = "IDP_PARCEL_LABEL_" },
		"zero timeout":       func(spec *domain.LabelChannelEndpointSpec) { spec.Timeout = 0 },
		"blank settings key": func(spec *domain.LabelChannelEndpointSpec) { spec.Settings = map[string]string{"  ": "x"} },
		"no tenant":          func(spec *domain.LabelChannelEndpointSpec) { spec.Tenant = domain.TenantID{} },
		"no account":         func(spec *domain.LabelChannelEndpointSpec) { spec.ChannelAccount = domain.ChannelAccountReference{} },
		"no kind":            func(spec *domain.LabelChannelEndpointSpec) { spec.Kind = domain.LabelChannelKind{} },
	} {
		spec := labelChannelEndpointSpec(t)
		reshape(&spec)
		if _, err := domain.NewLabelChannelEndpoint(spec); !errors.Is(err, domain.ErrInvalidLabelChannelEndpoint) {
			t.Errorf("%s: err = %v, want ErrInvalidLabelChannelEndpoint", name, err)
		}
	}
}
