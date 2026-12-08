package postgres_test

import (
	"testing"

	"go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	"go.idp.xyz/idp-parcel/internal/networkrouting/ports"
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

	rows, err := rowsOf(catalogue.ListInitialRoutes(ctx, tenant, 10, firstPage(t, ports.InitialRoutePages)))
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
