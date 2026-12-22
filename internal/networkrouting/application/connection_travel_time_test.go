package application_test

import (
	"testing"

	"go.idp.xyz/idp-parcel/internal/networkrouting/application"
	"go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	"go.idp.xyz/idp-parcel/internal/networkrouting/ports"
)

// Covers: 连接没登运输时长（日历的衔接缓冲一格）时，经它的候选按日历未登记落成不可执行并点名那条连接，不交路径——
// 按零分钟排会让这一段出发即到达，预计承诺整段提前。只登了派送时长的连接日历（运输时长登错了格）同样算没登。
func TestACandidateOverAConnectionWithoutTravelTimeIsNotExecutable(t *testing.T) {
	for _, misfiled := range []bool{false, true} {
		connections := []ports.ConnectionDefinitionVersion{
			contractConnection("SYN-CONN-A-B", 1, "SYN-NODE-A", "SYN-NODE-B"),
			contractConnection("SYN@CONN/B-C", 1, "SYN-NODE-B", "SYN-NODE-C"),
		}
		catalog := connectionContractCatalog(t, connections...)
		calendars := catalog.snapshot.Calendars[:0:0]
		for _, calendar := range catalog.snapshot.Calendars {
			if calendar.TargetKind == ports.TargetConnection && calendar.TargetCode == "SYN-CONN-A-B" {
				if !misfiled {
					continue
				}
				delivery := 1440
				calendar.BufferMinutes, calendar.DeliveryMinutes = nil, &delivery
			}
			calendars = append(calendars, calendar)
		}
		catalog.snapshot.Calendars = calendars

		view, err := application.NewCatalogInitialRouteEvidence(catalog, satisfiedCustoms(), fixedClock{at: judgedAt})
		if err != nil {
			t.Fatalf("构造目录证据视图：%v", err)
		}
		evidence, configured, err := view.LoadInitialRouteEvidence(t.Context(), catalogInitialRouteKey(t),
			carriedGeo("CN", "", "SG", "100200"))
		if err != nil || !configured {
			t.Fatalf("misfiled=%v configured=%v err=%v", misfiled, configured, err)
		}
		if len(evidence.Paths) != 0 || len(evidence.Projections) != 0 {
			t.Fatalf("misfiled=%v：路径 %d 条、投影 %d 条，想要都没有", misfiled, len(evidence.Paths), len(evidence.Projections))
		}
		if len(evidence.PathExecutability) != 1 || evidence.PathExecutability[0].Outcome() != domain.PathNotExecutable ||
			evidence.PathExecutability[0].Schedule().String() != "CALENDAR_NOT_REGISTERED/SYN-CONN-A-B" {
			t.Fatalf("misfiled=%v：可执行性 = %+v", misfiled, evidence.PathExecutability)
		}
	}
}
