package domain_test

import (
	"errors"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
)

func autoClosureRule(t *testing.T, tenant string, version, hours int) domain.SegmentAutoClosureRule {
	t.Helper()
	rule, err := domain.NewSegmentAutoClosureRule(segmentValue(t, domain.NewTenantID, tenant), version, hours,
		segmentValue(t, domain.NewRegistrantReference, "https://id.syn.example/dex#SYN-OPERATOR-01"), segmentClosedAt)
	if err != nil {
		t.Fatalf("自动关段规则第 %d 版 %d 小时：%v", version, hours, err)
	}
	return rule
}

// Covers: dox/contexts/transport-fulfillment.md「生命周期」——自动关段规则只收一小时到一年之间的整小时，0 是停用；没有登记人、
// 没有版次的规则不成立：按它关的段要说得出是谁定的、按哪一版。
func TestAnAutoClosureRuleNeedsARegistrantAndABoundedPeriod(t *testing.T) {
	if rule := autoClosureRule(t, "SYN-TENANT-01", 1, 24); !rule.Enabled() ||
		!rule.QuietSince(segmentClosedAt).Equal(segmentClosedAt.Add(-24*time.Hour)) {
		t.Fatalf("24 小时：开着 %v，从 %s 起算安静", rule.Enabled(), rule.QuietSince(segmentClosedAt))
	}
	if autoClosureRule(t, "SYN-TENANT-01", 2, 0).Enabled() {
		t.Fatal("停用的那一版答成开着")
	}
	tenant := segmentValue(t, domain.NewTenantID, "SYN-TENANT-01")
	operator := segmentValue(t, domain.NewRegistrantReference, "https://id.syn.example/dex#SYN-OPERATOR-01")
	for name, build := range map[string]func() (domain.SegmentAutoClosureRule, error){
		"负的时长": func() (domain.SegmentAutoClosureRule, error) {
			return domain.NewSegmentAutoClosureRule(tenant, 1, -1, operator, segmentClosedAt)
		},
		"超过一年": func() (domain.SegmentAutoClosureRule, error) {
			return domain.NewSegmentAutoClosureRule(tenant, 1, domain.SegmentAutoClosureQuietHoursMax+1, operator, segmentClosedAt)
		},
		"没有版次": func() (domain.SegmentAutoClosureRule, error) {
			return domain.NewSegmentAutoClosureRule(tenant, 0, 24, operator, segmentClosedAt)
		},
		"没有登记人": func() (domain.SegmentAutoClosureRule, error) {
			return domain.NewSegmentAutoClosureRule(tenant, 1, 24, domain.RegistrantReference{}, segmentClosedAt)
		},
	} {
		if _, err := build(); !errors.Is(err, domain.ErrInvalidSegmentAutoClosureRule) {
			t.Fatalf("%s：%v", name, err)
		}
	}
}

// Covers: 按规则关段与人工关段过同一道门——段上还有货不关、已关的不再关；留痕是规则的版次、没有操作者。别的租户的规则与停用的那一版
// 都关不了段。
func TestClosingByRuleKeepsTheVersionAndTheSameDoor(t *testing.T) {
	ended, err := domain.RehydrateActualFulfillmentSegment(segmentSpec(t, endedParticipationSpec(t, "parcel-1")))
	if err != nil {
		t.Fatal(err)
	}
	tenant := ended.TenantID().String()
	closed, err := ended.CloseSegmentByRule(segmentClosedAt, autoClosureRule(t, tenant, 3, 24))
	if err != nil {
		t.Fatalf("按规则关段：%v", err)
	}
	version, byRule := closed.ClosedByRule()
	if _, byOperator := closed.ClosedBy(); !closed.Closed() || !byRule || version != 3 || byOperator {
		t.Fatalf("留痕：关了 %v 版次 %d/%v 操作者 %v", closed.Closed(), version, byRule, byOperator)
	}
	if _, err := closed.CloseSegmentByRule(segmentClosedAt, autoClosureRule(t, tenant, 3, 24)); !errors.Is(err, domain.ErrSegmentClosed) {
		t.Fatalf("已关的再关：%v", err)
	}
	for name, rule := range map[string]domain.SegmentAutoClosureRule{
		"停用的那一版": autoClosureRule(t, tenant, 4, 0),
		"别的租户的":  autoClosureRule(t, "SYN-TENANT-OTHER", 1, 24),
	} {
		if _, err := ended.CloseSegmentByRule(segmentClosedAt, rule); !errors.Is(err, domain.ErrInvalidSegmentAutoClosureRule) {
			t.Fatalf("%s：%v", name, err)
		}
	}
	active, err := domain.RehydrateActualFulfillmentSegment(segmentSpec(t, activeParticipationSpec(t, "parcel-1")))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := active.CloseSegmentByRule(segmentClosedAt, autoClosureRule(t, tenant, 3, 24)); !errors.Is(err, domain.ErrSegmentStillActive) {
		t.Fatalf("段上还有货：%v", err)
	}
}

// Covers: 库面重建——没关的段带着规则版次、规则版次与操作者同在，都是坏行，不猜哪一样作数。
func TestRehydrationRefusesARuleClosureThatDoesNotAddUp(t *testing.T) {
	spec := segmentSpec(t, endedParticipationSpec(t, "parcel-1"))
	spec.ClosedByRule = 1
	if _, err := domain.RehydrateActualFulfillmentSegment(spec); !errors.Is(err, domain.ErrInvalidFulfillmentSegment) {
		t.Fatalf("没关的段带着规则版次：%v", err)
	}
	spec.Closed, spec.ClosedAt = true, segmentClosedAt
	if _, err := domain.RehydrateActualFulfillmentSegment(spec); err != nil {
		t.Fatalf("按规则关的段重建：%v", err)
	}
	spec.ClosedBy = segmentValue(t, domain.NewRegistrantReference, "https://id.syn.example/dex#SYN-OPERATOR-01")
	if _, err := domain.RehydrateActualFulfillmentSegment(spec); !errors.Is(err, domain.ErrInvalidFulfillmentSegment) {
		t.Fatalf("规则版次与操作者同在：%v", err)
	}
}
