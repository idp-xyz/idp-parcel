package domain_test

import (
	"strings"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
	"go.idp.xyz/idp-parcel/referenceconfig"
)

// 已发布的每一条起算事件都要折得出来。列出来给租户选、却折不出时刻的那一条，会让随委托固定的规则永远算不出截止日。
func TestEveryReleasedStartEventIsRecognised(t *testing.T) {
	seen := map[string]int{}
	for _, reference := range referenceconfig.Released() {
		directory, _, _ := strings.Cut(strings.TrimPrefix(reference.Identifier(), "visibility-exception/"), "/")
		switch directory {
		case "first-claim-start-events":
			if event, recognised := domain.ClaimStartEventCited(reference.Citation()); !recognised || event.String() == "" {
				t.Errorf("%s 折不出起算时刻", reference.Citation())
			}
		case "material-supplement-start-events":
			if !domain.SupplementStartsWhenRequested(reference.Citation()) {
				t.Errorf("%s 折不出起算时刻", reference.Citation())
			}
		case "conclusion-review-start-events":
			if !domain.ReviewStartsWhenConcluded(reference.Citation()) {
				t.Errorf("%s 折不出起算时刻", reference.Citation())
			}
		default:
			continue
		}
		seen[directory]++
	}
	if len(seen) != 3 {
		t.Fatalf("三种期限的起算事件没有都发布：%v", seen)
	}
}

func TestAnUnknownOrUnreleasedStartEventIsNotRecognised(t *testing.T) {
	for _, reference := range []string{
		"", "SYN-EVENT-DELIVERED",
		"REFCFG-1:visibility-exception/first-claim-start-events/DELIVERED@2",
		"REFCFG-1:visibility-exception/conclusion-review-start-events/CONCLUSION-FORMED@1",
	} {
		if event, recognised := domain.ClaimStartEventCited(reference); recognised {
			t.Errorf("%q 认成了 %s", reference, event)
		}
	}
}

func TestNaturalDaysDeadlineEndsWithTheLastCountedDay(t *testing.T) {
	shanghai := mustZone(t, "Asia/Shanghai")
	newYork := mustZone(t, "America/New_York")
	for name, testCase := range map[string]struct {
		start time.Time
		days  int
		zone  *time.Location
		want  time.Time
	}{
		// 12 月 1 日签收，14 天：12 月 2 日是第 1 天，12 月 15 日是第 14 天，到 15 日 24:00 为止。
		"起算当日不算": {
			time.Date(2026, 12, 1, 10, 0, 0, 0, shanghai), 14, shanghai, time.Date(2026, 12, 16, 0, 0, 0, 0, shanghai),
		},
		// 世界时 12 月 1 日 17:00 在上海已是 12 月 2 日：一天从哪里切开由规则的时区定，不由记录事实的时区定。
		"按规则的时区切日": {
			time.Date(2026, 12, 1, 17, 0, 0, 0, time.UTC), 1, shanghai, time.Date(2026, 12, 4, 0, 0, 0, 0, shanghai),
		},
		// 2026-11-01 纽约退出夏令时，那一天有 25 小时；按小时推会在 23:00 截止。
		"跨过夏令时切换": {
			time.Date(2026, 10, 30, 12, 0, 0, 0, newYork), 3, newYork, time.Date(2026, 11, 3, 0, 0, 0, 0, newYork),
		},
		"跨月跨年": {
			time.Date(2026, 12, 25, 0, 0, 0, 0, shanghai), 10, shanghai, time.Date(2027, 1, 5, 0, 0, 0, 0, shanghai),
		},
	} {
		t.Run(name, func(t *testing.T) {
			got, derived := domain.NaturalDaysDeadline(testCase.start, testCase.days, testCase.zone)
			if !derived || !got.Equal(testCase.want) {
				t.Fatalf("截止 = %s derived=%v，want %s", got, derived, testCase.want.UTC())
			}
		})
	}
	for name, derived := range map[string]bool{
		"没有起算时刻": derivedOf(domain.NaturalDaysDeadline(time.Time{}, 14, shanghai)),
		"天数非正":   derivedOf(domain.NaturalDaysDeadline(factOccurredAt, 0, shanghai)),
		"没有时区":   derivedOf(domain.NaturalDaysDeadline(factOccurredAt, 14, nil)),
	} {
		if derived {
			t.Errorf("%s 仍算出了一个截止", name)
		}
	}
}

func derivedOf(_ time.Time, derived bool) bool { return derived }

func mustZone(t *testing.T, name string) *time.Location {
	t.Helper()
	zone, err := time.LoadLocation(name)
	if err != nil {
		t.Fatalf("时区 %s：%v", name, err)
	}
	return zone
}

type claimFact struct {
	source     domain.SourceContext
	kind       string
	reference  string
	version    string
	supersedes string
	occurredAt time.Time
}

func claimFacts(t *testing.T, facts ...claimFact) []domain.AcceptedSourceFact {
	t.Helper()
	accepted := make([]domain.AcceptedSourceFact, 0, len(facts))
	for _, given := range facts {
		spec := factSpec(t)
		spec.Source = given.source
		spec.Kind = mustValue(t, domain.NewSourceFactKind, given.kind)
		spec.Fact = mustValue(t, domain.NewSourceFactReference, given.reference)
		spec.Version = mustValue(t, domain.NewSourceFactVersion, given.version)
		if given.supersedes != "" {
			spec.Supersedes = mustValue(t, domain.NewSourceFactVersion, given.supersedes)
		}
		spec.OccurredAt, spec.EffectiveAt, spec.ReceivedAt = given.occurredAt, given.occurredAt, given.occurredAt
		fact, err := domain.NewAcceptedSourceFact(spec)
		if err != nil {
			t.Fatalf("已接受事实 %s：%v", given.reference, err)
		}
		accepted = append(accepted, fact)
	}
	return accepted
}

func TestClaimStartFromFactsTakesTheMomentEachEventMeans(t *testing.T) {
	day := func(d int) time.Time { return time.Date(2026, 12, d, 9, 0, 0, 0, time.UTC) }
	intake := claimFact{domain.SourceNodeOperations, domain.NodeIntakeFactKind, "intake/1", "v1", "", day(3)}
	pickup := claimFact{domain.SourceTransportFulfillment, domain.OffsitePickupFactKind, "pickup/1", "v1", "", day(2)}
	relay := claimFact{domain.SourceNodeOperations, domain.NodeIntakeFactKind, "intake/2", "v1", "", day(5)}
	delivered := claimFact{domain.SourceTransportFulfillment, domain.EffectiveDeliveryFactKind, "delivery/1", "v1", "", day(8)}
	corrected := claimFact{domain.SourceTransportFulfillment, domain.EffectiveDeliveryFactKind, "delivery/1", "v2", "v1", day(7)}
	redelivered := claimFact{domain.SourceTransportFulfillment, domain.EffectiveDeliveryFactKind, "delivery/2", "v1", "", day(10)}
	foreign := claimFact{domain.SourceParcelShipment, domain.EffectiveDeliveryFactKind, "delivery/3", "v1", "", day(20)}

	for name, testCase := range map[string]struct {
		event domain.ClaimStartEvent
		facts []claimFact
		want  time.Time
		found bool
	}{
		"签收": {domain.ClaimStartsWhenDelivered, []claimFact{pickup, delivered}, day(8), true},
		"签收更正过，取更正后那一份": {domain.ClaimStartsWhenDelivered, []claimFact{corrected, delivered}, day(7), true},
		"几份都有效的签收，取最晚":  {domain.ClaimStartsWhenDelivered, []claimFact{redelivered, delivered}, day(10), true},
		"别的上下文报的同名事实不算": {domain.ClaimStartsWhenDelivered, []claimFact{foreign, delivered}, day(8), true},
		"还没签收":         {domain.ClaimStartsWhenDelivered, []claimFact{pickup, intake}, time.Time{}, false},
		"上门揽收早于网点收寄":   {domain.ClaimStartsWhenReceived, []claimFact{intake, pickup, relay, delivered}, day(2), true},
		"只有网点收寄，取最早一次": {domain.ClaimStartsWhenReceived, []claimFact{relay, intake}, day(3), true},
		"没经我方收下":       {domain.ClaimStartsWhenReceived, []claimFact{delivered}, time.Time{}, false},
		"接单不从事实取":      {domain.ClaimStartsWhenOrderAccepted, []claimFact{intake, delivered}, time.Time{}, false},
		"一条事实都没有":      {domain.ClaimStartsWhenDelivered, nil, time.Time{}, false},
	} {
		t.Run(name, func(t *testing.T) {
			got, found := domain.ClaimStartFromFacts(testCase.event, claimFacts(t, testCase.facts...))
			if found != testCase.found || !got.Equal(testCase.want) {
				t.Fatalf("起算 = %s found=%v，want %s %v", got, found, testCase.want, testCase.found)
			}
		})
	}
}
