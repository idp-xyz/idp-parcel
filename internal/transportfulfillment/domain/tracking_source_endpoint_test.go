package domain_test

import (
	"errors"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
)

func trackingSourceEndpointSpec(t *testing.T) domain.TrackingSourceEndpointSpec {
	t.Helper()
	return domain.TrackingSourceEndpointSpec{
		Tenant:             mustRef(t, domain.NewTenantID, "SYN-TENANT-01"),
		Source:             mustRef(t, domain.NewTrackingSourceReference, "SYN-USPS"),
		Kind:               mustRef(t, domain.NewTrackingSourceKind, " usps "),
		Endpoint:           "https://apis-tem.syn.example",
		CredentialVar:      "IDP_PARCEL_TRACKING_SYN_TENANT_01__USPS",
		Timeout:            8 * time.Second,
		Assigner:           mustRef(t, domain.NewCredentialAssignerReference, "SYN-PARTY-USPS"),
		PullInterval:       30 * time.Minute,
		PullWindow:         14 * 24 * time.Hour,
		MaxSubjectsPerBeat: 20,
	}
}

// Covers: dox/contexts/transport-fulfillment.md「轨迹事实、单证、监管处置」——轨迹源端点的形状门：kind 归成大写；地址只收
// https（回环上的 http 给本机沙箱替身用）；凭据只记变量名，必须是本租户在 IDP_PARCEL_TRACKING_ 前缀下的名字——面单渠道
// 前缀下的、别的租户的都不行；超时、拉取间隔、拉取期与一拍份数一个都没有默认，缺了或不为正即拒；超时另有产品上界
// （MaxTrackingSourceTimeout），到上界为止收、过了即拒。
func TestATrackingSourceEndpointNeedsASafeAddressItsOwnCredentialAndEveryCadenceValue(t *testing.T) {
	endpoint, err := domain.NewTrackingSourceEndpoint(trackingSourceEndpointSpec(t))
	if err != nil {
		t.Fatalf("成立的端点被拒：%v", err)
	}
	if endpoint.Kind().String() != "USPS" || endpoint.Source().String() != "SYN-USPS" || endpoint.Assigner().String() != "SYN-PARTY-USPS" ||
		endpoint.Endpoint() != "https://apis-tem.syn.example" || endpoint.Timeout() != 8*time.Second ||
		endpoint.PullInterval() != 30*time.Minute || endpoint.PullWindow() != 14*24*time.Hour || endpoint.MaxSubjectsPerBeat() != 20 {
		t.Fatalf("endpoint = %+v", endpoint)
	}

	loopback := trackingSourceEndpointSpec(t)
	loopback.Endpoint = "http://127.0.0.1:8089"
	loopback.Timeout = domain.MaxTrackingSourceTimeout
	if _, err := domain.NewTrackingSourceEndpoint(loopback); err != nil {
		t.Fatalf("回环上的 http、超时正好在上界的端点被拒：%v", err)
	}

	for name, reshape := range map[string]func(*domain.TrackingSourceEndpointSpec){
		"plain http off loopback": func(spec *domain.TrackingSourceEndpointSpec) { spec.Endpoint = "http://apis.syn.example" },
		"userinfo":                func(spec *domain.TrackingSourceEndpointSpec) { spec.Endpoint = "https://user:pw@apis.syn.example" },
		"timeout above the bound": func(spec *domain.TrackingSourceEndpointSpec) {
			spec.Timeout = domain.MaxTrackingSourceTimeout + time.Millisecond
		},
		"label channel credential": func(spec *domain.TrackingSourceEndpointSpec) {
			spec.CredentialVar = "IDP_PARCEL_LABEL_SYN_TENANT_01__USPS"
		},
		"another tenant's credential": func(spec *domain.TrackingSourceEndpointSpec) {
			spec.CredentialVar = "IDP_PARCEL_TRACKING_SYN_TENANT_02__USPS"
		},
		"credential without tenant":  func(spec *domain.TrackingSourceEndpointSpec) { spec.CredentialVar = "IDP_PARCEL_TRACKING_USPS" },
		"no timeout":                 func(spec *domain.TrackingSourceEndpointSpec) { spec.Timeout = 0 },
		"no pull interval":           func(spec *domain.TrackingSourceEndpointSpec) { spec.PullInterval = 0 },
		"no pull window":             func(spec *domain.TrackingSourceEndpointSpec) { spec.PullWindow = 0 },
		"no subjects per beat":       func(spec *domain.TrackingSourceEndpointSpec) { spec.MaxSubjectsPerBeat = 0 },
		"negative subjects per beat": func(spec *domain.TrackingSourceEndpointSpec) { spec.MaxSubjectsPerBeat = -1 },
		"no tenant":                  func(spec *domain.TrackingSourceEndpointSpec) { spec.Tenant = domain.TenantID{} },
		"no source":                  func(spec *domain.TrackingSourceEndpointSpec) { spec.Source = domain.TrackingSourceReference{} },
		"no kind":                    func(spec *domain.TrackingSourceEndpointSpec) { spec.Kind = domain.TrackingSourceKind{} },
		"no assigner":                func(spec *domain.TrackingSourceEndpointSpec) { spec.Assigner = domain.CredentialAssignerReference{} },
	} {
		spec := trackingSourceEndpointSpec(t)
		reshape(&spec)
		if _, err := domain.NewTrackingSourceEndpoint(spec); !errors.Is(err, domain.ErrInvalidTrackingSourceEndpoint) {
			t.Errorf("%s: err = %v, want ErrInvalidTrackingSourceEndpoint", name, err)
		}
	}
}
