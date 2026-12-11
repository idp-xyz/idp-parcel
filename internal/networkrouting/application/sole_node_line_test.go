package application_test

import (
	"testing"

	"go.idp.xyz/idp-parcel/internal/networkrouting/application"
	"go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	"go.idp.xyz/idp-parcel/internal/networkrouting/ports"
)

// 本文件钉单节点线路在目录折叠上的形态：只做尾程的租户登一个派送站、一个同时承担收寄与交付角色的区域、
// 一条不带连接只指名该站的线路，候选就成立，路径只有交付段。

// soleNodeCatalog 是一张只有派送站 SYN-NODE-LM 的合成网：SG 邮编前缀 10 的区域从它收寄、也从它交付。
func soleNodeCatalog(t *testing.T, deliveryMinutes *int) *catalogReadDouble {
	t.Helper()
	processing := 45
	return &catalogReadDouble{configured: true, snapshot: ports.NetworkCatalogSnapshot{
		Nodes: []ports.NodeDefinitionVersion{
			{Code: "SYN-NODE-LM", Version: 1, BusinessTimezone: "Asia/Singapore", EffectiveFrom: catalogEffectiveFrom},
		},
		Lines: []ports.LineDefinitionVersion{
			{Code: "SYN-LINE-LM", Version: 1, SoleNode: "SYN-NODE-LM",
				BusinessTimezone: "Asia/Singapore", ApplicableScopes: []string{catalogPurpose}, EffectiveFrom: catalogEffectiveFrom},
		},
		ServiceAreas: []ports.ServiceAreaDefinitionVersion{
			{Code: "SYN-AREA-SG-10", Version: 1, EffectiveFrom: catalogEffectiveFrom,
				HasCoverage: true, CoverageCountry: "SG", PostalPrefixes: []string{"10"},
				OriginNodes: []string{"SYN-NODE-LM"}, DestinationNodes: []string{"SYN-NODE-LM"}},
		},
		Strategies: []ports.RouteStrategyDefinitionVersion{
			{Code: "SYN-STRATEGY-1", Version: 1, ApplicableScopes: []string{catalogPurpose}, EffectiveFrom: catalogEffectiveFrom},
		},
		Calendars: []ports.ServiceCalendarDefinitionVersion{
			{TargetKind: ports.TargetNode, TargetCode: "SYN-NODE-LM", Version: 1, EffectiveFrom: catalogEffectiveFrom,
				ProcessingMinutes: &processing, DeliveryMinutes: deliveryMinutes},
		},
		Revision: value(t, domain.NewNetworkViewRevision, "7"),
	}}
}

func soleNodeEvidence(t *testing.T, catalog *catalogReadDouble) ports.InitialRouteEvidence {
	t.Helper()
	view, err := application.NewCatalogInitialRouteEvidence(catalog, satisfiedCustoms(), fixedClock{at: judgedAt})
	if err != nil {
		t.Fatalf("构造目录证据视图：%v", err)
	}
	evidence, configured, err := view.LoadInitialRouteEvidence(t.Context(), catalogInitialRouteKey(t),
		carriedGeo("SG", "109876", "SG", "100200"))
	if err != nil || !configured {
		t.Fatalf("configured=%v err=%v", configured, err)
	}
	return evidence
}

// Covers: 单节点线路成候选——两端都是它指名的派送站，区域解析答覆盖收件地，路径没有节点间段、只有一段起于派送站的
// 交付段，投影窗口从判断时点延到派送完成；可达性视图同一候选空间。
func TestASoleNodeLineYieldsADeliveryOnlyCandidatePath(t *testing.T) {
	delivery := 120
	evidence := soleNodeEvidence(t, soleNodeCatalog(t, &delivery))

	if len(evidence.Paths) != 1 || len(evidence.Projections) != 1 {
		t.Fatalf("路径 %d 条、投影 %d 条，想要各一条", len(evidence.Paths), len(evidence.Projections))
	}
	path := evidence.Paths[0]
	if len(path.Legs) != 0 || !path.HasDelivery {
		t.Fatalf("路径 = %+v，想要零节点间段加一段交付段", path)
	}
	if path.Delivery.From().String() != "SYN-NODE-LM" {
		t.Fatalf("交付段起点 = %s，想要派送站", path.Delivery.From())
	}
	if scope, ok := path.Delivery.DeliveryScope(); !ok || scope.String() != "SYN-AREA-SG-10@1" {
		t.Fatalf("交付范围 = %s（%v）", scope, ok)
	}
	legs := path.PlanLegs()
	if len(legs) != 1 || legs[0].Kind() != domain.DeliveryLeg {
		t.Fatalf("计划段链 = %+v，想要只有交付段", legs)
	}
	if len(evidence.PathExecutability) != 1 || evidence.PathExecutability[0].Outcome() != domain.PathExecutable {
		t.Fatalf("可执行性 = %+v", evidence.PathExecutability)
	}
	if len(evidence.ServiceAreas) != 1 || evidence.ServiceAreas[0].Outcome() != domain.AreaCoversDestination {
		t.Fatalf("区域解析 = %+v", evidence.ServiceAreas)
	}
	window := evidence.Projections[0].Window()
	if !window.Latest().After(window.Earliest()) || !window.Latest().Equal(path.Delivery.Window().Latest()) {
		t.Fatalf("投影窗口 [%v, %v] 没延到交付段终点 %v", window.Earliest(), window.Latest(), path.Delivery.Window().Latest())
	}

	// 可达性视图走同一候选生成。
	reach := newCatalogEvidence(t, soleNodeCatalog(t, &delivery), satisfiedCustoms())
	networkEvidence, configured, err := reach.LoadNetworkEvidence(t.Context(), catalogJudgmentKey(t), carriedGeo("SG", "109876", "SG", "100200"))
	if err != nil || !configured || len(networkEvidence.PathExecutability) != 1 {
		t.Fatalf("可达性证据 configured=%v err=%v paths=%d", configured, err, len(networkEvidence.PathExecutability))
	}
}

// Covers: 单节点线路的候选只有交付段可成：派送站日历没登派送时长，候选一段都没有，按日历未登记落成不可执行并点名
// 该站，不交一条零段的路径。
func TestASoleNodeLineWithoutDeliveryMinutesHasNoPath(t *testing.T) {
	evidence := soleNodeEvidence(t, soleNodeCatalog(t, nil))
	if len(evidence.Paths) != 0 || len(evidence.Projections) != 0 {
		t.Fatalf("路径 %d 条、投影 %d 条，想要都没有", len(evidence.Paths), len(evidence.Projections))
	}
	if len(evidence.PathExecutability) != 1 || evidence.PathExecutability[0].Outcome() != domain.PathNotExecutable ||
		evidence.PathExecutability[0].Schedule().String() != "CALENDAR_NOT_REGISTERED/SYN-NODE-LM" {
		t.Fatalf("可执行性 = %+v", evidence.PathExecutability)
	}
}

// Covers: 作用在派送站上的关闭挡住单节点候选——调整的适用对象按候选途经节点相认，单节点线路途经的就是它指名的那一个。
func TestAClosureOnTheSoleNodeBlocksTheCandidate(t *testing.T) {
	delivery := 120
	catalog := soleNodeCatalog(t, &delivery)
	catalog.snapshot.Adjustments = []ports.AvailabilityAdjustmentStatement{{
		Code: "SYN-ADJ-LM-CLOSED", Version: 1, TargetKind: ports.TargetNode, TargetCode: "SYN-NODE-LM",
		Kind: ports.AdjustmentClosure, Source: "SYN-NOTICE-1", EffectiveAt: catalogEffectiveFrom,
	}}
	evidence := soleNodeEvidence(t, catalog)
	if len(evidence.PathExecutability) != 1 || evidence.PathExecutability[0].Outcome() != domain.PathNotExecutable ||
		evidence.PathExecutability[0].Schedule().String() != "ADJUSTMENT/SYN-ADJ-LM-CLOSED@1" {
		t.Fatalf("可执行性 = %+v", evidence.PathExecutability)
	}
}
