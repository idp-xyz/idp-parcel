package settlementhttp_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"testing"

	settlementhttp "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/http"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

type stubFeeItems struct {
	entries   []ports.FeeItemEntry
	err       error
	gotTenant string
}

func (stub *stubFeeItems) ListFeeItems(_ context.Context, tenant domain.TenantID) ([]ports.FeeItemEntry, error) {
	stub.gotTenant = tenant.String()
	return stub.entries, stub.err
}

// Covers: GET /settlement-fee-items——按认证出的租户读目录，每个编码一行带最新名称与版次；还没起名的编码不带 name；读不回答
// NO_ANSWER_FORMED。
func TestFeeItemsQueryTranscribesTheCatalogue(t *testing.T) {
	stub := &stubFeeItems{entries: []ports.FeeItemEntry{
		{FeeItem: "SYN-FEE-CUSTOMS", Revision: 1, RegisteredAt: catalogueBaseAt},
		{FeeItem: "SYN-FEE-FREIGHT", Name: "运费", Revision: 2, RegisteredAt: catalogueBaseAt},
	}}
	response := serveGet(settlementhttp.NewQueryFeeItemsEndpoint(grantedIntake(), stub), "/settlement-fee-items")
	if response.Code != http.StatusOK || stub.gotTenant == "" {
		t.Fatalf("%d %s tenant=%q", response.Code, response.Body.String(), stub.gotTenant)
	}
	var body struct {
		Outcome string           `json:"outcome"`
		Items   []map[string]any `json:"items"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if body.Outcome != "FEE_ITEMS_LISTED" || len(body.Items) != 2 {
		t.Fatalf("目录走样：%s", response.Body.String())
	}
	if _, named := body.Items[0]["name"]; named || body.Items[0]["feeItem"] != "SYN-FEE-CUSTOMS" {
		t.Fatalf("没起名的编码不带 name：%v", body.Items[0])
	}
	if body.Items[1]["name"] != "运费" || body.Items[1]["revision"] != float64(2) || body.Items[1]["registeredAt"] == "" {
		t.Fatalf("改过名的那一项走样：%v", body.Items[1])
	}
	failed := serveGet(settlementhttp.NewQueryFeeItemsEndpoint(grantedIntake(), &stubFeeItems{err: errors.New("db down")}), "/settlement-fee-items")
	if failed.Code != http.StatusInternalServerError || problemCode(t, failed) != "NO_ANSWER_FORMED" {
		t.Fatalf("读不回要答 NO_ANSWER_FORMED：%d %s", failed.Code, failed.Body.String())
	}
}
