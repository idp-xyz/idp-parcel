package postgres_test

import (
	"context"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	adapter "go.idp.xyz/idp-parcel/internal/networkrouting/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	"go.idp.xyz/idp-parcel/internal/networkrouting/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
)

// 本文件对真实 PostgreSQL 16 证「每件包裹现在走哪条路」：六格现状各自由哪几张表联出来，改过路的交回改后的那份计划，没有当前
// 有效计划的交回最近那一份并说它怎么离场的；筛选、分面、租户与客户收窄同一口径。

type standingStores struct {
	decisionStores
	routes *adapter.InitialRoutes
	plans  *adapter.RoutePlanCatalogue
}

func newStandingStores(t *testing.T) standingStores {
	t.Helper()
	stores := standingStores{decisionStores: newDecisionStores(t)}
	var err error
	if stores.routes, err = adapter.NewInitialRoutes(stores.db); err != nil {
		t.Fatalf("构造初始路由库：%v", err)
	}
	if stores.plans, err = adapter.NewRoutePlanCatalogue(stores.db); err != nil {
		t.Fatalf("构造路由计划册读面：%v", err)
	}
	return stores
}

func (stores standingStores) formed(t *testing.T, tenant, parcel, version string) domain.InitialRouteJudgmentKey {
	t.Helper()
	key := routeKey(t, tenant, parcel)
	saveRoute(t, stores.transactor, t.Context(), stores.routes, ports.InitialRouteRecord{Key: key, Plan: formedPlan(t, key, version), HasPlan: true})
	return key
}

// layStandings 铺出六格各一件，另有改过路的两件（复核形成的与授权改路形成的）、后来才头一次定出路线的一件、后来比出并列的两件（还没定的与定了的）和他租户的一件。
func layStandings(t *testing.T, stores standingStores) {
	t.Helper()
	ctx := t.Context()
	within(t, stores.transactor, ctx, func(txCtx context.Context) error {
		if err := stores.routes.RecordNotFormed(txCtx, tiedNotFormed(t, routeKey(t, "tenant-1", "parcel-tie"))); err != nil {
			return err
		}
		return stores.routes.RecordNotFormed(txCtx, pendingNotFormed(t, routeKey(t, "tenant-1", "parcel-pending")))
	})

	inForce := stores.formed(t, "tenant-1", "parcel-in-force", "RPV-KEPT")
	within(t, stores.transactor, ctx, func(txCtx context.Context) error {
		return stores.reassessments.RecordNotJudged(txCtx, notJudged(t, inForce, "nj-in-force", ports.NotJudgedFreezeFormUnconfigured))
	})

	rerouted := stores.formed(t, "tenant-1", "parcel-rerouted", "RPV-R1")
	record := firstPlanFormedAt(t, rerouted, "trigger-rerouted", "RPV-R2", reassessedAtTS.Add(-time.Hour))
	saveReassessment(t, stores.transactor, ctx, stores.reassessments, record.Correlation, record)
	insertApplicabilityRow(t, stores.pool, ctx, "RPV-R1", "SUPERSEDED", "closure-7", "RPV-R2", reassessedAtTS)

	suggested := stores.formed(t, "tenant-1", "parcel-suggested", "RPV-S1")
	saveSuggestion(t, stores.decisionStores, suggested, "trigger-suggested", decisionSuggestionAt)
	insertApplicabilityRow(t, stores.pool, ctx, "RPV-S1", "LAPSED", "closure-7", "", reassessedAtTS)

	decided := stores.formed(t, "tenant-1", "parcel-decided", "RPV-D1")
	suggestion := saveSuggestion(t, stores.decisionStores, decided, "trigger-decided", decisionSuggestionAt)
	insertApplicabilityRow(t, stores.pool, ctx, "RPV-D1", "LAPSED", "closure-7", "", reassessedAtTS)
	saveDecision(t, stores.decisionStores, authorizedDecision(t, decided, suggestion, "RPV-D2"))

	noRoute := routeKey(t, "tenant-1", "parcel-no-route")
	saveRoute(t, stores.transactor, ctx, stores.routes, ports.InitialRouteRecord{Key: noRoute, NoRoute: noRouteJudgment(t, noRoute), HasNoRoute: true})

	// 建议过时之后没有新计划：原来那份失效着，也没有等人决定的。
	overtaken := stores.formed(t, "tenant-1", "parcel-overtaken", "RPV-O1")
	saveSuggestion(t, stores.decisionStores, overtaken, "trigger-overtaken", decisionSuggestionAt)
	saveOtherReassessment(t, stores.decisionStores, overtaken, "trigger-overtaken-later", decisionSuggestionAt.Add(time.Hour))
	insertApplicabilityRow(t, stores.pool, ctx, "RPV-O1", "LAPSED", "closure-7", "", reassessedAtTS)

	// 头一次没有路，后来复核定出了第一条：没改过路。
	firstLater := routeKey(t, "tenant-1", "parcel-first-later")
	saveRoute(t, stores.transactor, ctx, stores.routes, ports.InitialRouteRecord{Key: firstLater, NoRoute: noRouteJudgment(t, firstLater), HasNoRoute: true})
	formedLater := firstPlanFormedAt(t, firstLater, "trigger-first-later", "RPV-F1", reassessedAtTS.Add(-time.Hour))
	saveReassessment(t, stores.transactor, ctx, stores.reassessments, formedLater.Correlation, formedLater)

	// 头一次没有路，后来复核比出并列：等人定，没有哪份计划。定了的那一件，头一条路是人定的，没改过路。
	laterTied := routeKey(t, "tenant-1", "parcel-later-tied")
	saveRoute(t, stores.transactor, ctx, stores.routes, ports.InitialRouteRecord{Key: laterTied, NoRoute: noRouteJudgment(t, laterTied), HasNoRoute: true})
	saveTie(t, stores.decisionStores, laterTied, "trigger-later-tied")
	laterChosen := routeKey(t, "tenant-1", "parcel-later-chosen")
	saveRoute(t, stores.transactor, ctx, stores.routes, ports.InitialRouteRecord{Key: laterChosen, NoRoute: noRouteJudgment(t, laterChosen), HasNoRoute: true})
	saveDecision(t, stores.decisionStores, authorizedDecisionOver(t, laterChosen, saveTie(t, stores.decisionStores, laterChosen, "trigger-later-chosen"), "RPV-L1", domain.RoutePlanVersionID{}))

	stores.formed(t, "tenant-1", "parcel-concluded", "RPV-C1")
	insertApplicabilityRow(t, stores.pool, ctx, "RPV-C1", "CONCLUDED", "delivered", "", reassessedAtTS)

	stores.formed(t, "tenant-2", "parcel-theirs", "RPV-T1")
}

func (stores standingStores) list(t *testing.T, tenant string, customers customerscope.Visibility, limit int, raw string) cataloguepage.Result[ports.ParcelRouteStandingRow] {
	t.Helper()
	query, err := ports.ParcelRouteStandingPages.DecodeRaw(raw)
	if err != nil {
		t.Fatalf("解出 %q：%v", raw, err)
	}
	page, err := stores.plans.ListParcelRouteStandings(t.Context(), scalar(t, domain.NewTenantID, tenant), customers, limit, query)
	if err != nil {
		t.Fatalf("列现状 %q：%v", raw, err)
	}
	return page
}

func TestEachParcelShowsWhereItsRouteStandsAgainstARealDatabase(t *testing.T) {
	stores := newStandingStores(t)
	layStandings(t, stores)
	page := stores.list(t, "tenant-1", customerscope.All(), 50, "")
	if len(page.Rows) != 12 || page.Total != 12 || page.Next != "" {
		t.Fatalf("列出 %d 件、总数 %d、下一页 %q，应为 12 件一页", len(page.Rows), page.Total, page.Next)
	}
	byParcel := map[string]ports.ParcelRouteStandingRow{}
	for _, row := range page.Rows {
		byParcel[row.DeclaredParcelID] = row
	}
	for parcel, want := range map[string]struct {
		standing      ports.ParcelRouteStanding
		version       string
		source        ports.ParcelRoutePlanSource
		applicability string
	}{
		"parcel-tie":          {standing: ports.ParcelRouteChoicePending},
		"parcel-pending":      {standing: ports.ParcelRouteNotFormed},
		"parcel-in-force":     {ports.ParcelRoutePlanInForce, "RPV-KEPT", ports.ParcelRoutePlanFromInitialRoute, "CURRENTLY_EFFECTIVE"},
		"parcel-rerouted":     {ports.ParcelRoutePlanInForce, "RPV-R2", ports.ParcelRoutePlanFromReassessment, "CURRENTLY_EFFECTIVE"},
		"parcel-suggested":    {ports.ParcelRouteReroutePending, "RPV-S1", ports.ParcelRoutePlanFromInitialRoute, "LAPSED"},
		"parcel-decided":      {ports.ParcelRoutePlanInForce, "RPV-D2", ports.ParcelRoutePlanFromRerouteChoice, "CURRENTLY_EFFECTIVE"},
		"parcel-no-route":     {standing: ports.ParcelRouteNoCurrentRoute},
		"parcel-overtaken":    {ports.ParcelRouteNoCurrentRoute, "RPV-O1", ports.ParcelRoutePlanFromInitialRoute, "LAPSED"},
		"parcel-concluded":    {ports.ParcelRouteConcluded, "RPV-C1", ports.ParcelRoutePlanFromInitialRoute, "CONCLUDED"},
		"parcel-later-tied":   {standing: ports.ParcelRouteReroutePending},
		"parcel-later-chosen": {ports.ParcelRoutePlanInForce, "RPV-L1", ports.ParcelRoutePlanFromRerouteChoice, "CURRENTLY_EFFECTIVE"},
		"parcel-first-later":  {ports.ParcelRoutePlanInForce, "RPV-F1", ports.ParcelRoutePlanFromReassessment, "CURRENTLY_EFFECTIVE"},
	} {
		row, listed := byParcel[parcel]
		if !listed || row.Standing != want.standing || (row.Plan != nil) != (want.version != "") {
			t.Fatalf("%s：在册 %v、现状 %q、带计划 %v，应为 %q、%q", parcel, listed, row.Standing, row.Plan != nil, want.standing, want.version)
		}
		if row.Plan == nil {
			continue
		}
		if row.Plan.Version != want.version || row.Plan.Source != want.source || row.Plan.Applicability != want.applicability ||
			len(row.Plan.Legs) != 2 || row.Plan.Legs[0].Reference != want.version+"#1" || row.Plan.EffectiveFrom.IsZero() {
			t.Errorf("%s 的计划 = %+v，应为 %s（%s，%s）两段", parcel, *row.Plan, want.version, want.source, want.applicability)
		}
		left := want.applicability != "CURRENTLY_EFFECTIVE"
		if left != !row.Plan.LeftAt.IsZero() || left != (row.Plan.LeftBasis != "") {
			t.Errorf("%s 离场时刻 %v、依据 %q，与 %s 对不上", parcel, row.Plan.LeftAt, row.Plan.LeftBasis, want.applicability)
		}
		if rerouted := parcel == "parcel-rerouted" || parcel == "parcel-decided"; row.Plan.Rerouted != rerouted {
			t.Errorf("%s 改过路 = %v，应为 %v", parcel, row.Plan.Rerouted, rerouted)
		}
	}
	for _, parcel := range []string{"parcel-suggested", "parcel-overtaken"} {
		if row := byParcel[parcel]; !row.WaitingSince.Equal(row.Plan.LeftAt) || row.WaitingSince.Equal(row.JudgedAt) {
			t.Errorf("%s 从 %v 等起，应从原来那条走不了的 %v 起", parcel, row.WaitingSince, row.Plan.LeftAt)
		}
	}
	for _, parcel := range []string{"parcel-tie", "parcel-pending", "parcel-no-route", "parcel-later-tied"} {
		if row := byParcel[parcel]; !row.WaitingSince.Equal(row.JudgedAt) {
			t.Errorf("%s 从 %v 等起，应从停住的 %v 起", parcel, row.WaitingSince, row.JudgedAt)
		}
	}
	if review := byParcel["parcel-overtaken"].Review; review == nil || review.CandidateState != "NO_QUALIFIED_CANDIDATES" || !review.ReviewedAt.Equal(reassessedAtTS.Add(time.Hour)) {
		t.Errorf("没有路可走那一件最近一次复核 = %+v，应取后来那一次", review)
	}
	if byParcel["parcel-no-route"].Review != nil || byParcel["parcel-suggested"].Review != nil || byParcel["parcel-first-later"].Review != nil {
		t.Error("没复核过的、不是没有路可走的也带了最近一次复核")
	}

	if tie := byParcel["parcel-tie"].NotFormed; tie == nil || tie.Reason != "CANDIDATES_TIED" || len(tie.TiedCandidates) != 2 || tie.TiedCandidates[0] != "SYN-LINE-A@1" {
		t.Errorf("并列那一件 = %+v", tie)
	}
	if pending := byParcel["parcel-pending"].NotFormed; pending == nil || pending.Reason != "CANDIDATE_COSTS_PENDING" || len(pending.PendingCosts) != 1 || pending.PendingCosts[0].Ordinal != 2 {
		t.Errorf("成本待判断那一件 = %+v", pending)
	}
	recheck := byParcel["parcel-in-force"].Recheck
	if recheck == nil || recheck.Reason != "FREEZE_FORM_UNCONFIGURED" || !recheck.TriggerOccurredAt.Equal(notJudgedTriggerAt) {
		t.Errorf("没判成的复核 = %+v", recheck)
	}
	compared := func(parcel string) (qualified, eliminated int) {
		for _, candidate := range byParcel[parcel].Candidates {
			switch {
			case candidate.Outcome == "QUALIFIED" && candidate.ID != "":
				qualified++
			case candidate.Outcome == "ELIMINATED" && candidate.Reason != "":
				eliminated++
			}
		}
		return qualified, eliminated
	}
	if qualified, _ := compared("parcel-in-force"); qualified == 0 {
		t.Errorf("定了路线的那一件没带比过的线路：%+v", byParcel["parcel-in-force"].Candidates)
	}
	if qualified, _ := compared("parcel-tie"); qualified != 2 {
		t.Errorf("并列那一件比过的线路 = %+v，应有两家合格", byParcel["parcel-tie"].Candidates)
	}
	if qualified, eliminated := compared("parcel-no-route"); qualified != 0 || eliminated == 0 {
		t.Errorf("没有路可走那一件 = %+v，应全部淘汰且各带原因", byParcel["parcel-no-route"].Candidates)
	}
	if len(byParcel["parcel-pending"].Candidates) != 0 {
		t.Errorf("成本待判断的登记不带候选，却答了 %+v", byParcel["parcel-pending"].Candidates)
	}
	if byParcel["parcel-rerouted"].Recheck != nil || byParcel["parcel-in-force"].NotFormed != nil {
		t.Error("没有的格被填上了")
	}
}

func TestParcelRouteStandingsFilterCountAndPageAgainstARealDatabase(t *testing.T) {
	stores := newStandingStores(t)
	layStandings(t, stores)

	counts := func(facet []cataloguepage.FacetCount) map[string]int64 {
		found := map[string]int64{}
		for _, count := range facet {
			found[count.Value] = count.Count
		}
		return found
	}
	filtered := stores.list(t, "tenant-1", customerscope.All(), 50, "standing=PLAN_IN_FORCE")
	standings, rechecks := counts(filtered.Facets["standing"]), counts(filtered.Facets["recheckOpen"])
	if filtered.Total != 5 || standings["PLAN_IN_FORCE"] != 5 || standings["NO_CURRENT_ROUTE"] != 2 || standings["CHOICE_PENDING"] != 1 ||
		standings["NOT_FORMED"] != 1 || standings["REROUTE_PENDING"] != 2 || standings["CONCLUDED"] != 1 {
		t.Errorf("按现状筛：%d 件、分面 %v", filtered.Total, standings)
	}
	if rechecks["true"] != 1 || rechecks["false"] != 4 {
		t.Errorf("复核没判成的分面 = %v，应跟着现状这一维收窄", rechecks)
	}
	reasons := counts(filtered.Facets["recheckReason"])
	if reasons["FREEZE_FORM_UNCONFIGURED"] != 1 || reasons["NO_ROUTING_HISTORY"] != 0 {
		t.Errorf("复核没判成的原因分面 = %v", reasons)
	}
	if unformed := counts(stores.list(t, "tenant-1", customerscope.All(), 50, "").Facets["notFormedReason"]); unformed["CANDIDATE_COSTS_PENDING"] != 1 || len(unformed) != 8 {
		t.Errorf("没定出的原因分面 = %v，并列不该在里面", unformed)
	}
	for raw, want := range map[string]int64{
		"notFormedReason=CANDIDATE_COSTS_PENDING":     1,
		"notFormedReason=RANKING_FORM_NOT_CONFIGURED": 0,
		"recheckReason=FREEZE_FORM_UNCONFIGURED":      1,
		"recheckOpen=true":                            1,
		"parcel=parcel-tie&parcel=parcel-decided":     2,
		"parcel=parcel":                               0,
		"q=parcel-re":                                 1,
		"shipment=request-1":                          12,
		"customer=customer-b":                         0,
		"standing=NOT_FORMED&standing=CHOICE_PENDING": 2,
	} {
		if page := stores.list(t, "tenant-1", customerscope.All(), 50, raw); page.Total != want || int64(len(page.Rows)) != want {
			t.Errorf("%q 答 %d 件、总数 %d，应为 %d", raw, len(page.Rows), page.Total, want)
		}
	}

	seen := map[string]bool{}
	for page := stores.list(t, "tenant-1", customerscope.All(), 4, ""); ; {
		for _, row := range page.Rows {
			if seen[row.DeclaredParcelID] {
				t.Fatalf("%s 翻页时出现两次", row.DeclaredParcelID)
			}
			seen[row.DeclaredParcelID] = true
		}
		if page.Next == "" {
			break
		}
		page = stores.list(t, "tenant-1", customerscope.All(), 4, "after="+page.Next)
	}
	if len(seen) != 12 {
		t.Errorf("四件一页翻完得 %d 件，应为 12", len(seen))
	}

	var last time.Time
	waited := 0
	for page := stores.list(t, "tenant-1", customerscope.All(), 3, "sort=waitingSince"); ; {
		for _, row := range page.Rows {
			if row.WaitingSince.Before(last) {
				t.Fatalf("%s 从 %v 等起，排在 %v 后面", row.DeclaredParcelID, row.WaitingSince, last)
			}
			last = row.WaitingSince
			waited++
		}
		if page.Next == "" {
			break
		}
		page = stores.list(t, "tenant-1", customerscope.All(), 3, "sort=waitingSince&after="+page.Next)
	}
	if waited != 12 {
		t.Errorf("按等了多久三件一页翻完得 %d 件，应为 12", waited)
	}

	if page := stores.list(t, "tenant-2", customerscope.All(), 50, ""); page.Total != 1 || page.Rows[0].DeclaredParcelID != "parcel-theirs" {
		t.Errorf("他租户答 %d 件", page.Total)
	}
	if page := stores.list(t, "tenant-1", customerscope.New(false, []string{"customer-b"}), 50, ""); page.Total != 0 || counts(page.Facets["standing"])["PLAN_IN_FORCE"] != 0 {
		t.Errorf("看不见这家客户的答了 %d 件、分面 %v", page.Total, page.Facets)
	}
	if _, err := stores.plans.ListParcelRouteStandings(t.Context(), scalar(t, domain.NewTenantID, "tenant-1"), customerscope.All(), 0, firstPage(t, ports.ParcelRouteStandingPages)); err == nil {
		t.Error("limit 0 没被拒")
	}
}

// endParcel 直接在托运库里落一件包裹的当前终局或有效取消：本上下文只读托运发布的视图，不经它的写口。
func endParcel(t *testing.T, ctx context.Context, pool *pgxpool.Pool, tenant, parcel, by string, at time.Time) {
	t.Helper()
	statement := `INSERT INTO parcel_shipment.final_outcome
		(tenant_id, parcel_id, outcome_kind, outcome_version, content_digest, finalized, is_current, final_version, final_kind, rule_version, decision_ref, execution_ref, occurred_at, adopted_at)
		VALUES ($1, $2, 'EFFECTIVE_DELIVERY', 'SYN-ORV-1', 'SYN-DIGEST', true, true, 'SYN-FIN-' || $2, 'DELIVERED_FINAL', 'SYN-RULE', 'SYN-DECISION', 'SYN-EXECUTION', $3, $3)`
	if by == "CANCELLED" {
		statement = `INSERT INTO parcel_shipment.parcel_cancellation
		(tenant_id, request_key, parcel_id, content_digest, kind, cancellation_id, requester_ref, authority_ref, reason_ref, requested_at, decided_at)
		VALUES ($1, 'SYN-REQUEST-' || $2, $2, 'SYN-DIGEST', 'PARCEL_CANCELLED', 'SYN-CANCEL-' || $2, 'SYN-REQUESTER', 'SYN-AUTHORITY', 'SYN-REASON', $3, $3)`
	}
	if _, err := pool.Exec(ctx, statement, tenant, parcel, at); err != nil {
		t.Fatalf("落 %s 的了结：%v", parcel, err)
	}
}

// Covers: 托运答本次服务已经了结的件，不论路线停在哪一格都答已走完、带怎么了结的，不再算在等人动手的各队里，也不再提没判成的
// 复核；等人定的两册里它也不再待定。终局失效以后回到原来那一格。
func TestAParcelWhoseServiceEndedLeavesEveryRouteQueueAgainstARealDatabase(t *testing.T) {
	stores := newStandingStores(t)
	layStandings(t, stores)
	ctx, tenant := t.Context(), scalar(t, domain.NewTenantID, "tenant-1")
	ties, err := adapter.NewInitialRouteTieDecisions(stores.db)
	if err != nil {
		t.Fatal(err)
	}
	ended := map[string]string{
		"parcel-tie": "CANCELLED", "parcel-pending": "FINAL", "parcel-in-force": "FINAL", "parcel-suggested": "FINAL",
		"parcel-no-route": "CANCELLED", "parcel-later-tied": "FINAL",
	}
	at := reassessedAtTS.Add(48 * time.Hour)
	before := map[string]ports.ParcelRouteStanding{}
	for _, row := range stores.list(t, "tenant-1", customerscope.All(), 50, "").Rows {
		before[row.DeclaredParcelID] = row.Standing
	}
	for parcel, by := range ended {
		endParcel(t, ctx, stores.pool, "tenant-1", parcel, by, at)
		endParcel(t, ctx, stores.pool, "tenant-2", parcel, by, at)
	}
	endParcel(t, ctx, stores.pool, "tenant-2", "parcel-overtaken", "FINAL", at)

	page := stores.list(t, "tenant-1", customerscope.All(), 50, "")
	for _, row := range page.Rows {
		by, over := ended[row.DeclaredParcelID]
		if !over {
			if row.Ended != nil || row.Standing != before[row.DeclaredParcelID] {
				t.Errorf("没了结的 %s 答 %q、了结 %+v", row.DeclaredParcelID, row.Standing, row.Ended)
			}
			continue
		}
		if row.Standing != ports.ParcelRouteConcluded || row.Ended == nil || row.Ended.By != by || !row.Ended.At.Equal(at) || row.NotFormed != nil || row.Recheck != nil || row.Review != nil {
			t.Errorf("了结的 %s 答 %q、了结 %+v、没定出 %+v、没判成的复核 %+v", row.DeclaredParcelID, row.Standing, row.Ended, row.NotFormed, row.Recheck)
		}
	}
	for _, facet := range []struct{ dimension, value string }{{"standing", "CHOICE_PENDING"}, {"standing", "NOT_FORMED"}, {"standing", "REROUTE_PENDING"}, {"recheckOpen", "true"}, {"notFormedReason", "CANDIDATE_COSTS_PENDING"}} {
		for _, count := range page.Facets[facet.dimension] {
			if count.Value == facet.value && count.Count != 0 {
				t.Errorf("%s=%s 还数着 %d 件", facet.dimension, facet.value, count.Count)
			}
		}
	}

	suggestions, err := rowsOf(stores.catalogue.ListRerouteSuggestions(ctx, tenant, customerscope.All(), 50, firstPage(t, ports.RerouteSuggestionPages)))
	if err != nil {
		t.Fatal(err)
	}
	states := map[string]ports.RerouteSuggestionState{}
	for _, row := range suggestions {
		states[row.DeclaredParcelID] = row.State
	}
	if states["parcel-suggested"] != ports.RerouteSuggestionServiceEnded || states["parcel-later-tied"] != ports.RerouteSuggestionServiceEnded || states["parcel-decided"] != ports.RerouteSuggestionDecided {
		t.Errorf("建议各在 %v", states)
	}
	tied, err := rowsOf(ties.ListInitialRouteTies(ctx, tenant, customerscope.All(), 50, firstPage(t, ports.InitialRouteTiePages)))
	if err != nil || len(tied) != 1 || tied[0].State != ports.InitialRouteTieServiceEnded {
		t.Errorf("并列 = %+v，err=%v", tied, err)
	}

	if _, err := stores.pool.Exec(ctx, `UPDATE parcel_shipment.final_outcome SET is_current = false WHERE tenant_id = 'tenant-1'`); err != nil {
		t.Fatal(err)
	}
	for _, row := range stores.list(t, "tenant-1", customerscope.All(), 50, "").Rows {
		if want := before[row.DeclaredParcelID]; ended[row.DeclaredParcelID] == "FINAL" && (row.Standing != want || row.Ended != nil) {
			t.Errorf("终局失效以后 %s 答 %q，要回到 %q", row.DeclaredParcelID, row.Standing, want)
		}
	}
}
