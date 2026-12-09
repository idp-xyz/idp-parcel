package application_test

import (
	"testing"
	"time"
)

// 本文件钉派送出车时刻：交付节点日历登了出车时刻，交付段从离开交付节点之后最近的一次出车起算——离开不晚于当天
// 出车就当天，晚了排次日；没登照旧从离开那一刻起算。按派送站业务时区（新加坡）的当日分钟比。

// Covers: 判断时点 17:30（新加坡）加处理 45 分钟，18:15 离开派送站。出车 09:00 已过，排次日 09:00；出车 19:00 还没到，
// 当天 19:00；出车正好 18:15，当天出；三种窗口都是出车起、加派送时长止，投影延到交付段终点。
func TestTheDeliveryLegStartsAtTheNextRegisteredDeparture(t *testing.T) {
	singapore := time.FixedZone("SGT", 8*60*60)
	cases := []struct {
		name      string
		departure int
		want      time.Time
	}{
		{"出车已过排次日", 9 * 60, time.Date(2026, 6, 2, 9, 0, 0, 0, singapore)},
		{"出车还没到当天出", 19 * 60, time.Date(2026, 6, 1, 19, 0, 0, 0, singapore)},
		{"正好赶上当天出", 18*60 + 15, time.Date(2026, 6, 1, 18, 15, 0, 0, singapore)},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			delivery, departure := 540, c.departure
			catalog := soleNodeCatalog(t, &delivery)
			catalog.snapshot.Calendars[0].DeliveryDepartureLocalMinute = &departure
			evidence := soleNodeEvidence(t, catalog)
			if len(evidence.Paths) != 1 || !evidence.Paths[0].HasDelivery {
				t.Fatalf("路径 = %+v，想要一段交付段", evidence.Paths)
			}
			window := evidence.Paths[0].Delivery.Window()
			if !window.Earliest().Equal(c.want) || !window.Latest().Equal(c.want.Add(540*time.Minute)) {
				t.Fatalf("交付段窗口 = [%v, %v]，想要自 %v 起 540 分钟", window.Earliest(), window.Latest(), c.want)
			}
			if !evidence.Projections[0].Window().Latest().Equal(window.Latest()) {
				t.Fatalf("投影终点 = %v，想要延到交付段终点 %v", evidence.Projections[0].Window().Latest(), window.Latest())
			}
		})
	}
}

// Covers: 没登出车时刻，交付段照旧自离开派送站（18:15 新加坡）起算。
func TestWithoutADepartureTheDeliveryLegStartsWhenTheParcelLeavesTheNode(t *testing.T) {
	delivery := 540
	evidence := soleNodeEvidence(t, soleNodeCatalog(t, &delivery))
	left := time.Date(2026, 6, 1, 10, 15, 0, 0, time.UTC)
	if window := evidence.Paths[0].Delivery.Window(); !window.Earliest().Equal(left) {
		t.Fatalf("交付段起点 = %v，想要离开派送站的 %v", window.Earliest(), left)
	}
}
