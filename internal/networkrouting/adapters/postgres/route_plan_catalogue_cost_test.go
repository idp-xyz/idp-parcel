package postgres_test

import (
	"strings"
	"testing"

	"go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	"go.idp.xyz/idp-parcel/internal/networkrouting/ports"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
)

// Covers: 路线规划册把计划里逐段成本出处挂到对应那一段上透出——哪张卡、比较金额与币种、包裹事实依据、评价标识；内部段多带
// 政策引用；没有出处的段（交付段没挂依据、旧计划）不长出成本。运营看路线时要看得出它为什么最便宜、各段花多少。
func TestInitialRouteCatalogueListsTheCostCitedOnEachLeg(t *testing.T) {
	catalogue, pool := newRoutePlanCatalogue(t)
	ctx := t.Context()
	tenant := scalar(t, domain.NewTenantID, "tenant-a")

	plan := []byte(`{"version":"SYN-PLAN-1#v1","selected":"SYN-CAND-1",
		"candidates":[{"id":"SYN-CAND-1","outcome":"QUALIFIED"}],
		"legs":[
			{"from":"SYN-NODE-A","to":"SYN-NODE-B","responsible":"SYN-CONN-A-B@1",
			 "earliest":"2026-08-02T08:00:00Z","latest":"2026-08-02T10:00:00Z","window_basis":"CONNECTION/SYN-CONN-A-B@1"},
			{"from":"SYN-NODE-B","to":"SYN-NODE-C","responsible":"SYN-CONN-B-C@1",
			 "earliest":"2026-08-02T11:00:00Z","latest":"2026-08-02T13:00:00Z","window_basis":"CONNECTION/SYN-CONN-B-C@1"},
			{"from":"SYN-NODE-C","to":"SYN-NODE-D","responsible":"SYN-CONN-C-D@1",
			 "earliest":"2026-08-02T14:00:00Z","latest":"2026-08-02T16:00:00Z","window_basis":"CONNECTION/SYN-CONN-C-D@1"}],
		"cost_citations":[
			{"ordinal":3,"evaluation_id":"EST-3","plan_reference":"SYN-PLAN-BUY-3/v1",
			 "comparison_amount":"27.285","comparison_currency":"CNY","facts_basis":"PHYSICAL"},
			{"ordinal":1,"evaluation_id":"EST-1","plan_reference":"SYN-PLAN-INTERNAL/v1","policy_reference":"SYN-POLICY-1@1",
			 "comparison_amount":"4.5","comparison_currency":"CNY"}],
		"strategy":"SYN-RS@1","view_revision":"1",
		"judged_at":"2026-08-02T08:00:00Z","effective_from":"2026-08-02T08:00:00Z"}`)
	if _, err := pool.Exec(ctx,
		`INSERT INTO network_routing.initial_route
			(tenant_id, customer_account_id, shipment_request_id, acceptance_baseline,
			 declared_parcel_id, service_purpose, conclusion, plan_version, plan, no_route, recorded_at)
		 VALUES ('tenant-a', 'SYN-ACC-1', 'SYN-REQ-1', 'SYN-BASELINE-1', 'SYN-PARCEL-1', 'DELIVERY',
		         'ROUTE_FORMED', 'SYN-PLAN-1#v1', $1, NULL, $2)`,
		plan, routePlanBaseAt,
	); err != nil {
		t.Fatalf("插成计划行：%v", err)
	}

	rows, err := rowsOf(catalogue.ListInitialRoutes(ctx, tenant, customerscope.All(), 10, firstPage(t, ports.InitialRoutePages)))
	if err != nil {
		t.Fatalf("上列初始路由：%v", err)
	}
	if len(rows) != 1 || len(rows[0].Legs) != 3 {
		t.Fatalf("上列 = %+v", rows)
	}
	legs := rows[0].Legs
	internal := legs[0].Cost
	if internal == nil || internal.PlanReference != "SYN-PLAN-INTERNAL/v1" || !internal.HasPolicy ||
		internal.PolicyReference != "SYN-POLICY-1@1" || internal.ComparisonAmount != "4.5" ||
		internal.ComparisonCurrency != "CNY" || internal.FactsBasis != "DECLARATION" || internal.EvaluationID != "EST-1" {
		t.Fatalf("第 1 段成本 = %+v（缺席的事实依据读回即客户声明）", internal)
	}
	if legs[1].Cost != nil {
		t.Fatalf("没有出处的第 2 段长出了成本：%+v", legs[1].Cost)
	}
	outsourced := legs[2].Cost
	if outsourced == nil || outsourced.PlanReference != "SYN-PLAN-BUY-3/v1" || outsourced.HasPolicy ||
		outsourced.ComparisonAmount != "27.285" || outsourced.FactsBasis != "PHYSICAL" || outsourced.EvaluationID != "EST-3" {
		t.Fatalf("第 3 段成本 = %+v", outsourced)
	}
}

// Covers: 路线规划册透出一次判断按哪个服务产品圈的、选中了哪条线路、按哪份策略排的——成计划行三格都带；委托没带产品的行
// 产品缺席；无路可走行没有计划，线路与策略缺席，但判断当时的产品照带（产品没有线路可走正是要在这里看出来的）；选中的候选
// 不是「线路@版本」形态的，线路一格缺席，不把别的标识当线路编码透出。
func TestInitialRouteCatalogueListsTheSelectedLineStrategyAndServiceProduct(t *testing.T) {
	catalogue, pool := newRoutePlanCatalogue(t)
	ctx := t.Context()
	tenant := scalar(t, domain.NewTenantID, "tenant-a")

	plan := []byte(`{"version":"SYN-PLAN-1#v1","selected":"SYN-LINE-FBA@3",
		"candidates":[{"id":"SYN-LINE-TRUNK@1","outcome":"QUALIFIED"},{"id":"SYN-LINE-FBA@3","outcome":"QUALIFIED"}],
		"legs":[{"from":"SYN-NODE-A","to":"SYN-NODE-B","responsible":"SYN-CONN-A-B@1",
			"earliest":"2026-08-02T08:00:00Z","latest":"2026-08-02T10:00:00Z","window_basis":"CONNECTION/SYN-CONN-A-B@1"}],
		"strategy":"SYN-RS@2","view_revision":"1",
		"judged_at":"2026-08-02T08:00:00Z","effective_from":"2026-08-02T08:00:00Z"}`)
	insert := func(parcel, conclusion string, planVersion *string, planJSON, noRoute []byte, product *string) {
		t.Helper()
		if _, err := pool.Exec(ctx,
			`INSERT INTO network_routing.initial_route
				(tenant_id, customer_account_id, shipment_request_id, acceptance_baseline,
				 declared_parcel_id, service_purpose, conclusion, plan_version, plan, no_route, recorded_at, service_product)
			 VALUES ('tenant-a', 'SYN-ACC-1', 'SYN-REQ-1', 'SYN-BASELINE-1', $1, 'NETWORK_SERVICE',
			         $2, $3, $4, $5, $6, $7)`,
			parcel, conclusion, planVersion, planJSON, noRoute, routePlanBaseAt, product,
		); err != nil {
			t.Fatalf("插 %s：%v", parcel, err)
		}
	}
	version, product := "SYN-PLAN-1#v1", "SYN-PROD-FBA"
	otherVersion := "SYN-PLAN-2#v1"
	otherPlan := []byte(strings.ReplaceAll(string(plan), "SYN-PLAN-1#v1", otherVersion))
	insert("SYN-PARCEL-PRODUCT", "ROUTE_FORMED", &version, plan, nil, &product)
	insert("SYN-PARCEL-PLAIN", "ROUTE_FORMED", &otherVersion, otherPlan, nil, nil)
	insert("SYN-PARCEL-NONE", "NO_CURRENT_ROUTE", nil, nil, []byte(`{"reasons":[]}`), &product)
	shapeVersion := "SYN-PLAN-3#v1"
	shapePlan := []byte(strings.ReplaceAll(strings.ReplaceAll(string(plan), "SYN-PLAN-1#v1", shapeVersion), "SYN-LINE-FBA@3", "SYN-CAND-1"))
	insert("SYN-PARCEL-OTHER-SHAPE", "ROUTE_FORMED", &shapeVersion, shapePlan, nil, nil)

	rows, err := rowsOf(catalogue.ListInitialRoutes(ctx, tenant, customerscope.All(), 10, firstPage(t, ports.InitialRoutePages)))
	if err != nil {
		t.Fatalf("上列初始路由：%v", err)
	}
	byParcel := map[string]ports.InitialRouteCatalogueRow{}
	for _, row := range rows {
		byParcel[row.DeclaredParcelID] = row
	}
	if len(byParcel) != 4 {
		t.Fatalf("上列 = %+v", rows)
	}
	if row := byParcel["SYN-PARCEL-PRODUCT"]; !row.HasServiceProduct || row.ServiceProduct != "SYN-PROD-FBA" ||
		row.SelectedLine != "SYN-LINE-FBA@3" || row.Strategy != "SYN-RS@2" {
		t.Fatalf("带产品的成计划行 = %+v", row)
	}
	if row := byParcel["SYN-PARCEL-PLAIN"]; row.HasServiceProduct || row.ServiceProduct != "" ||
		row.SelectedLine != "SYN-LINE-FBA@3" || row.Strategy != "SYN-RS@2" {
		t.Fatalf("没带产品的成计划行 = %+v", row)
	}
	if row := byParcel["SYN-PARCEL-NONE"]; !row.HasServiceProduct || row.ServiceProduct != "SYN-PROD-FBA" ||
		row.SelectedLine != "" || row.Strategy != "" {
		t.Fatalf("无路可走行 = %+v", row)
	}
	if row := byParcel["SYN-PARCEL-OTHER-SHAPE"]; row.SelectedLine != "" || row.Strategy != "SYN-RS@2" {
		t.Fatalf("选中候选不是线路版本形态的行 = %+v", row)
	}
}
