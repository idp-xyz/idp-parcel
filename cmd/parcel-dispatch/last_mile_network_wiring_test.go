package main

import (
	"path/filepath"
	"testing"
	"time"

	nrdomain "go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	nrports "go.idp.xyz/idp-parcel/internal/networkrouting/ports"
)

// demoLastMileSeeds 是只做尾程的演示网络那一节的目录（相对本包）：本地服务区、单节点线路与交付段的段计价区域。
var demoLastMileSeeds = filepath.Join("..", "..", "scripts", "demo-seeds", "data", "network-last-mile")

// lastMileCarried 是随请求携带的 SG 本地地理解析投影：寄件与收件都落在本地服务区覆盖的邮编前缀 73 下。
func lastMileCarried() nrports.RequestCarriedContent {
	return nrports.RequestCarriedContent{Geo: nrdomain.NewGeoResolutionProjection(
		nrdomain.NewGeoResolutionSide("SG", true, "730001", true),
		nrdomain.NewGeoResolutionSide("SG", true, "731002", true))}
}

// Covers: 只做尾程的租户用一个派送站开网——演示种子 network-last-mile 一节登进去之后，SG 本地一单经生产装配的初始路由证据
// 视图得到候选 SYN-LINE-SG-LM-01@1：零段节点间段、一段交付段（末端站 → SYN-AREA-SG-LOCAL@1，窗口取末端日历修订 2 的派送时长），
// 逐层评估后它是唯一合格候选；CN→SG 那条干线因始发区域不覆盖 SG 出局，但不让整个判断停下。成本一格：交付段挂了依据，
// 取数侧交回它的成本事实而不是跳过；卡绑的分区目录没有 73→73 的行，所以如实待判断——出价是租户给目录补行的事。
func TestASoleNodeDemoNetworkRoutesALocalParcelThroughProductionWiring(t *testing.T) {
	db := newWiringDB(t)
	registerDemoNetworkSeeds(t, db)
	registerNetworkSeedsFrom(t, db, demoLastMileSeeds, func(string) bool { return true })
	registerDemoCostCard(t, db)
	registerDemoZoneCatalogue(t, db)
	seedWiringCustomsCatalog(t, db, demoTenant, true)

	view, err := initialRouteEvidence(db, systemClock{}, customsApplicabilitySource(db))
	if err != nil {
		t.Fatalf("构造初始路由证据视图：%v", err)
	}
	key := wiringRouteKey(t, demoTenant)
	evidence, configured, err := view.LoadInitialRouteEvidence(t.Context(), key, lastMileCarried())
	if err != nil || !configured {
		t.Fatalf("LoadInitialRouteEvidence：configured=%v err=%v", configured, err)
	}

	const lastMile = "SYN-LINE-SG-LM-01@1"
	var path nrports.CandidatePath
	found := false
	for _, candidate := range evidence.Paths {
		if candidate.Candidate.String() == lastMile {
			path, found = candidate, true
		}
	}
	if !found {
		t.Fatalf("候选路径 = %+v，想要含 %s", evidence.Paths, lastMile)
	}
	// 收件地同时落在本地区与采用的 SG 全境区里：交付段的终点引覆盖它的全部区域版本（并列、按名排序），不挑其一。
	scope, isDelivery := path.Delivery.DeliveryScope()
	if len(path.Legs) != 0 || !path.HasDelivery || !isDelivery || path.Delivery.From().String() != "SYN-NODE-SIN-LM" ||
		scope.String() != "SYN-AREA-SG-LOCAL@1+SYN-AREA-SG@1" || path.Delivery.Window().Basis().String() != "NODE/SYN-NODE-SIN-LM@2" ||
		path.Delivery.Window().Latest().Sub(path.Delivery.Window().Earliest()) != 240*time.Minute {
		t.Fatalf("单节点候选 = %+v，想要零段 + 一段交付段 SYN-NODE-SIN-LM → SYN-AREA-SG-LOCAL@1+SYN-AREA-SG@1、240 分钟", path)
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
	if len(qualified) != 1 || qualified[0] != lastMile {
		t.Fatalf("合格候选 = %v，想要只有 %s：%+v", qualified, lastMile, candidates)
	}

	costs, err := routeCosts(db, systemClock{}).LoadCandidateCosts(t.Context(), key, nrdomain.NewPreRouteFactsPoint(), evidence, lastMileCarried())
	if err != nil {
		t.Fatalf("候选成本取数侧：err = %v，want 交回成本事实", err)
	}
	var fact nrdomain.CandidateCostFact
	found = false
	for _, candidate := range costs.Facts {
		if candidate.Candidate().String() == lastMile {
			fact, found = candidate, true
		}
	}
	if !found || fact.State() != nrdomain.CandidateCostPending {
		t.Fatalf("单节点候选成本 = %+v（在场 %v），想要待判断：交付段挂了依据，目录没有 73→73 的区", fact, found)
	}
}
