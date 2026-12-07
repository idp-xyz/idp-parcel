package pricinghttp_test

import (
	"errors"
	"strings"
	"testing"

	pricinghttp "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/http"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
)

// 试算载荷的 plan：指名一版已登记的价卡试算。带了它，范围、方向与服务产品都不许再带（取卡上的）；引用立不住是畸形请求。
func TestEstimatePayloadTranslatesANamedCard(t *testing.T) {
	tenant, err := domain.NewTenantID("SYN-TENANT-01")
	if err != nil {
		t.Fatalf("tenant: %v", err)
	}
	const body = `"basisAt":"2026-06-01T08:00:00Z","weight":{"value":"1","unit":"KG"}`

	payload, err := pricinghttp.DecodeEstimatePayload(strings.NewReader(`{"plan":{"id":"SYN-PLAN-COST-01","version":"v1"},` + body + `}`))
	if err != nil {
		t.Fatalf("decode: %v", err)
	}
	command, err := payload.Command(tenant)
	if err != nil || command.Plan == nil || command.Plan.ID() != "SYN-PLAN-COST-01" || command.Plan.Version() != "v1" ||
		command.Plan.Kind() != domain.ArtifactPricingPlan || command.Scope.String() != "" || command.Direction != "" {
		t.Fatalf("command = %+v err = %v", command, err)
	}

	for name, raw := range map[string]string{
		"另带范围":   `{"plan":{"id":"SYN-PLAN-COST-01","version":"v1"},"scope":"SYN-SCOPE-01",` + body + `}`,
		"另带方向":   `{"plan":{"id":"SYN-PLAN-COST-01","version":"v1"},"direction":"BUY",` + body + `}`,
		"另带服务产品": `{"plan":{"id":"SYN-PLAN-COST-01","version":"v1"},"serviceProduct":"SYN-PROD-CN-SG-FBA",` + body + `}`,
		"缺版本":    `{"plan":{"id":"SYN-PLAN-COST-01","version":""},` + body + `}`,
	} {
		decoded, err := pricinghttp.DecodeEstimatePayload(strings.NewReader(raw))
		if err != nil {
			t.Fatalf("%s: decode: %v", name, err)
		}
		if _, err := decoded.Command(tenant); !errors.Is(err, pricinghttp.ErrMalformedRequest) {
			t.Fatalf("%s: err = %v，want 畸形请求", name, err)
		}
	}
}
