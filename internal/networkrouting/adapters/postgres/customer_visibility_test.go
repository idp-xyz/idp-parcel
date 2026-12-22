package postgres_test

import (
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	adapter "go.idp.xyz/idp-parcel/internal/networkrouting/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/networkrouting/ports"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
)

// Covers: 路由各册按行上的客户账户收窄（ADR-0385）——只看得见头一家的只见头一家那一条，总数同收，什么都没授的一条也没有；其余各册
// 在同一份收窄下答得出。
func TestRouteRegistersShowOnlyVisibleCustomersAgainstARealDatabase(t *testing.T) {
	stores := newDecisionStores(t)
	db, err := bentopg.NewDB(stores.pool, bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatal(err)
	}
	ties, err := adapter.NewInitialRouteTieDecisions(db)
	if err != nil {
		t.Fatal(err)
	}
	for _, account := range []string{"SYN-ACC-1", "SYN-ACC-2"} {
		key := synJudgmentKey(t, [5]string{account, "SYN-REQ-" + account, "SYN-BASELINE-1", "SYN-PARCEL-1", "SYN-PURPOSE-A"})
		insertJudgmentRow(t, stores.pool, t.Context(), keyRowOf(key), "", time.Now())
		insertReassessmentRowOn(t, stores.pool, t.Context(), keyRowOf(key), "SYN-COR-"+account, "STILL_APPLICABLE", "SYN-PLAN-1#v1", "", "", time.Now())
	}
	plans, err := adapter.NewRoutePlanCatalogue(db)
	if err != nil {
		t.Fatal(err)
	}
	unformed, err := adapter.NewInitialRoutes(db)
	if err != nil {
		t.Fatal(err)
	}
	tenant := pagingTenantID(t)
	for who, test := range map[string]struct {
		customers customerscope.Visibility
		want      int
	}{
		"只看得见头一家的": {customerscope.New(false, []string{"SYN-ACC-1"}), 1},
		"看得见全部的":   {customerscope.All(), 2},
		"什么都没授的":   {customerscope.Visibility{}, 0},
	} {
		t.Run(who, func(t *testing.T) {
			routes, err := plans.ListInitialRoutes(t.Context(), tenant, test.customers, 50, firstPage(t, ports.InitialRoutePages))
			if err != nil || len(routes.Rows) != test.want || int(routes.Total) != test.want {
				t.Fatalf("初始路由 %d 条、总数 %d（%v），应为 %d", len(routes.Rows), routes.Total, err, test.want)
			}
			reviews, err := plans.ListRouteReassessments(t.Context(), tenant, test.customers, 50, firstPage(t, ports.RouteReassessmentPages))
			if err != nil || len(reviews.Rows) != test.want || int(reviews.Total) != test.want {
				t.Fatalf("路由复核 %d 条、总数 %d（%v），应为 %d", len(reviews.Rows), reviews.Total, err, test.want)
			}
			if _, err := stores.catalogue.ListRerouteSuggestions(t.Context(), tenant, test.customers, 50, firstPage(t, ports.RerouteSuggestionPages)); err != nil {
				t.Errorf("改派建议收窄后答不出：%v", err)
			}
			if _, err := ties.ListInitialRouteTies(t.Context(), tenant, test.customers, 50, firstPage(t, ports.InitialRouteTiePages)); err != nil {
				t.Errorf("并列待选收窄后答不出：%v", err)
			}
			if _, err := unformed.ListInitialRoutesNotFormed(t.Context(), tenant, test.customers, 50, firstPage(t, ports.InitialRouteNotFormedPages)); err != nil {
				t.Errorf("初始路由未形成收窄后答不出：%v", err)
			}
		})
	}
}
