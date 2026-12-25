package postgres_test

import (
	"context"
	"testing"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// 快照上只存组成项的来源标识；读口对着来源查回供应商、费用项目与段，应付经它所依的那一版预期成本认出同样几格。
// 预期成本上没记供应商时取发生项上的承运方。
func TestOperatingComponentsReadBackTheirSupplierFeeItemAndSegment(t *testing.T) {
	ctx := t.Context()
	db, pool, handler, catalogue := directOperatingStack(t)
	tenant := "SYN-DIRECT-LABELS"
	parcel := "SYN-PARCEL-LABELS"
	seedServiceForm(t, pool, tenant, parcel, "SYN-PRODUCT-LABELS", "LABEL_CHANNEL_SERVICE")
	seedCustomerCharge(t, pool, tenant, parcel, "SYN-CHG-LABELS", "2026-11-20", true)
	seedExpectedCost(t, pool, tenant, parcel, "occ-labels", "occ-v1", "cost-labels", "", 4000)
	seedPayable(t, pool, tenant, "claim-labels", "2026-11-20", "cost-labels", "pay-labels", 4500)
	adoptBoth(t, db, tenant)
	saWithin(t, db.Transactor(), ctx, func(txCtx context.Context) error {
		return handler.AfterParcel(txCtx, directTenantID(t, tenant), directRef(t, parcel))
	})

	seen := map[string]ports.OperatingComponentEntry{}
	for _, row := range listDirectResults(t, catalogue, directTenantID(t, tenant)) {
		for _, component := range row.Components {
			seen[component.Source] = component
		}
	}
	if charge := seen["SYN-CHG-LABELS"]; charge.FeeItem != "freight" || charge.Supplier != "" || charge.Segment != "" {
		t.Fatalf("客户费用一项：%+v", charge)
	}
	for _, source := range []string{"cost-labels", "pay-labels"} {
		component, ok := seen[source]
		if !ok || component.Supplier != "provider" || component.FeeItem != "freight" || component.Segment != "scope" || component.Declaration != "" {
			t.Fatalf("%s 没认出供应商、费用项目与段：%+v（组成 %+v）", source, component, seen)
		}
	}
}
