package postgres_test

import (
	"context"
	"testing"
	"time"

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

// 答不出那一份照快照的检索收窄：按包裹（维内为或）、按口径、检索词逐字包含，各格空即不收窄。
func TestDispositionsNarrowByParcelBasisAndKeyword(t *testing.T) {
	ctx := t.Context()
	_, pool, _, catalogue := directOperatingStack(t)
	tenant := "SYN-DIRECT-NARROW"
	at := time.Date(2026, 11, 20, 1, 0, 0, 0, time.UTC)
	for _, row := range [][2]string{
		{"SYN-PARCEL-NARROW-A", "ESTIMATED"}, {"SYN-PARCEL-NARROW-A", "CONFIRMED"},
		{"SYN-PARCEL-NARROW-B", "CONFIRMED"}, {"SYN-PARCEL-OTHER-C", "CONFIRMED"},
	} {
		mustExec(t, pool, ctx, `
			INSERT INTO settlement_accounting.direct_operating_disposition (tenant_id, scope_ref, basis, disposition, recorded_at)
			VALUES ($1, $2, $3, 'INCOMPLETE_COST', $4)`, tenant, row[0], row[1], at)
	}
	scopesOf := func(filter ports.DirectOperatingDispositionFilter) []string {
		t.Helper()
		rows, err := catalogue.ListDirectOperatingDispositions(ctx, directTenantID(t, tenant), everyCustomer, filter)
		if err != nil {
			t.Fatal(err)
		}
		scopes := []string{}
		for _, row := range rows {
			scopes = append(scopes, row.Scope+"/"+row.Basis)
		}
		return scopes
	}
	cases := []struct {
		name   string
		filter ports.DirectOperatingDispositionFilter
		want   string
	}{
		{"不收窄", ports.DirectOperatingDispositionFilter{}, "SYN-PARCEL-NARROW-A/CONFIRMED SYN-PARCEL-NARROW-A/ESTIMATED SYN-PARCEL-NARROW-B/CONFIRMED SYN-PARCEL-OTHER-C/CONFIRMED"},
		{"按包裹", ports.DirectOperatingDispositionFilter{Scopes: []string{"SYN-PARCEL-NARROW-B", "SYN-PARCEL-OTHER-C"}}, "SYN-PARCEL-NARROW-B/CONFIRMED SYN-PARCEL-OTHER-C/CONFIRMED"},
		{"按口径", ports.DirectOperatingDispositionFilter{Bases: []string{"ESTIMATED"}}, "SYN-PARCEL-NARROW-A/ESTIMATED"},
		{"检索词不分大小写", ports.DirectOperatingDispositionFilter{Keyword: "narrow-"}, "SYN-PARCEL-NARROW-A/CONFIRMED SYN-PARCEL-NARROW-A/ESTIMATED SYN-PARCEL-NARROW-B/CONFIRMED"},
		{"检索词按字面，% 不是通配", ports.DirectOperatingDispositionFilter{Keyword: "%"}, ""},
	}
	for _, c := range cases {
		got := scopesOf(c.filter)
		joined := ""
		for index, scope := range got {
			if index > 0 {
				joined += " "
			}
			joined += scope
		}
		if joined != c.want {
			t.Fatalf("%s：got %q want %q", c.name, joined, c.want)
		}
	}
}
