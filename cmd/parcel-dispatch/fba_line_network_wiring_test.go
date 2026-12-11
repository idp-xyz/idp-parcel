package main

import (
	"path/filepath"
	"slices"
	"testing"

	nrdomain "go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	nrports "go.idp.xyz/idp-parcel/internal/networkrouting/ports"
)

// demoFBALineSeeds 是按产品圈的演示线路那一节的目录（相对本包）：直飞连接、它的衔接缓冲、只登给 FBA 头程产品的线路与段计价区域。
var demoFBALineSeeds = filepath.Join("..", "..", "scripts", "demo-seeds", "data", "network-fba-line")

const (
	demoTrunkCandidate   = "SYN-LINE-CN-SG-01@1"
	demoFBALineCandidate = "SYN-LINE-CN-SG-FBA-01@1"
)

// carriedPostalRouteFor 是 carriedPostalRoute 那条邮编路线，另带委托采用的服务产品；product 为空即没带产品。
func carriedPostalRouteFor(t *testing.T, product string) nrports.RequestCarriedContent {
	t.Helper()
	carried := carriedPostalRoute()
	if product != "" {
		carried.ServiceProduct = mustNR(t, nrdomain.NewServiceProductReference, product)
	}
	return carried
}

// Covers: 线路按委托采用的服务产品圈——演示种子 network-fba-line 一节登进去之后，同一条 CN→SG 邮编路线经生产装配的初始路由
// 证据视图：采用 FBA 头程产品的委托得到两条候选（采用的三段干线与只登给它的直飞线），逐层评估后两条都合格，同一张成本卡下
// 直飞线两段各 85 CNY 合 17000 分、干线三段合 25500 分，比价选得出直飞线；采用快递产品的与没带产品的委托候选空间里只有
// 干线，直飞线不出现也不留淘汰记录。
func TestTheFBALineIsACandidateOnlyForParcelsOfTheFBAProduct(t *testing.T) {
	fixture := newSYNVerticalFixture(t)
	acceptDeclaredDemoParcel(t, fixture)
	registerDemoNetworkSeeds(t, fixture.db)
	registerNetworkSeedsFrom(t, fixture.db, demoFBALineSeeds, func(string) bool { return true })
	registerDemoCostCard(t, fixture.db)
	registerDemoZoneCatalogue(t, fixture.db)
	seedWiringCustomsCatalog(t, fixture.db, demoTenant, true)

	view, err := initialRouteEvidence(fixture.db, systemClock{}, customsApplicabilitySource(fixture.db))
	if err != nil {
		t.Fatalf("构造初始路由证据视图：%v", err)
	}
	key := wiringRouteKey(t, demoTenant)
	candidatesOf := func(product string) (nrports.InitialRouteEvidence, []string) {
		t.Helper()
		evidence, configured, err := view.LoadInitialRouteEvidence(t.Context(), key, carriedPostalRouteFor(t, product))
		if err != nil || !configured {
			t.Fatalf("产品 %q：LoadInitialRouteEvidence configured=%v err=%v", product, configured, err)
		}
		var ids []string
		for _, path := range evidence.Paths {
			ids = append(ids, path.Candidate.String())
		}
		slices.Sort(ids)
		return evidence, ids
	}

	for _, product := range []string{"", "SYN-PROD-CN-SG-EXPRESS"} {
		if _, ids := candidatesOf(product); !slices.Equal(ids, []string{demoTrunkCandidate}) {
			t.Fatalf("产品 %q 的候选 = %v，想要只有 %s", product, ids, demoTrunkCandidate)
		}
	}

	evidence, ids := candidatesOf("SYN-PROD-CN-SG-FBA")
	if !slices.Equal(ids, []string{demoTrunkCandidate, demoFBALineCandidate}) {
		t.Fatalf("FBA 产品的候选 = %v，想要干线与直飞线两条", ids)
	}
	for _, path := range evidence.Paths {
		if path.Candidate.String() != demoFBALineCandidate {
			continue
		}
		if len(path.Legs) != 2 || path.Legs[0].From().String() != "SYN-NODE-SHA-HUB" || path.Legs[0].To().String() != "SYN-NODE-SIN-HUB" ||
			path.Legs[1].To().String() != "SYN-NODE-SIN-LM" || !path.HasDelivery {
			t.Fatalf("直飞线候选 = %+v，想要上海枢纽 → 新加坡枢纽 → 末端两段加一段交付段", path)
		}
	}

	candidates, _, err := nrdomain.EvaluateServiceAreas(evidence.ServiceAreas)
	if err != nil {
		t.Fatalf("服务区域：%v", err)
	}
	if candidates, err = nrdomain.EvaluateRouteRequirements(candidates, evidence.RouteRequirements); err != nil {
		t.Fatalf("服务要求：%v", err)
	}
	if candidates, err = nrdomain.EvaluatePathExecutability(candidates, evidence.PathExecutability); err != nil {
		t.Fatalf("可执行性：%v", err)
	}
	if candidates, _, err = nrdomain.EvaluateHardConstraints(candidates, evidence.HardConstraints); err != nil {
		t.Fatalf("硬约束：%v", err)
	}
	if candidates, err = nrdomain.EvaluateTimeFeasibility(candidates, evidence.Projections, evidence.CommittedBound); err != nil {
		t.Fatalf("时间可行性：%v", err)
	}
	var qualified []string
	for _, candidate := range candidates {
		if candidate.Outcome() == nrdomain.CandidateQualified {
			qualified = append(qualified, candidate.ID().String())
		}
	}
	slices.Sort(qualified)
	if !slices.Equal(qualified, []string{demoTrunkCandidate, demoFBALineCandidate}) {
		t.Fatalf("合格候选 = %v，想要两条都合格：%+v", qualified, candidates)
	}

	costs, err := routeCosts(fixture.db, systemClock{}).LoadCandidateCosts(
		t.Context(), key, nrdomain.NewPreRouteFactsPoint(), evidence, carriedPostalRouteFor(t, "SYN-PROD-CN-SG-FBA"))
	if err != nil {
		t.Fatalf("候选成本取数侧：err = %v，want 交回成本事实", err)
	}
	priced := map[string]int64{}
	for _, fact := range costs.Facts {
		if fact.State() != nrdomain.CandidateCostPriced {
			t.Fatalf("候选 %s 的成本 = %s，想要已出价", fact.Candidate(), fact.State())
		}
		priced[fact.Candidate().String()] = fact.AmountMinor()
	}
	if len(priced) != 2 || priced[demoTrunkCandidate] != 25500 || priced[demoFBALineCandidate] != 17000 {
		t.Fatalf("候选成本 = %v，想要干线 25500（三段各 85 CNY）、直飞线 17000（两段各 85 CNY）", priced)
	}
}
