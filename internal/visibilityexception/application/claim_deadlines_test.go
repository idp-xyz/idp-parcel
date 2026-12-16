package application_test

import (
	"context"
	"strings"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/visibilityexception/application"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
)

func receivedClaim(t *testing.T, fixture *claimFixture, submittedAt time.Time) {
	t.Helper()
	command := receiveCommand(t, "item-1")
	command.SubmittedAt = submittedAt
	if _, err := fixture.handler.ReceiveClaim(context.Background(), command); err != nil {
		t.Fatalf("受理：%v", err)
	}
}

// 截止那一刻提交的仍在期限内，过一秒就是超期：最后一天整天都算数。两种结果的依据里都读得出规则版本、起算事件、日历、从哪一刻
// 起算、算到哪一刻——超期拒赔是永久的，事后要能照着记录核，而不是再算一遍。
func TestAClaimIsInTimeThroughTheEndOfTheLastDay(t *testing.T) {
	deliveredAt := time.Date(2026, 8, 1, 21, 30, 0, 0, shanghai(t))
	deadline := time.Date(2026, 8, 16, 0, 0, 0, 0, shanghai(t))
	for name, testCase := range map[string]struct {
		submittedAt time.Time
		screen      domain.EligibilityScreen
		verdict     string
	}{
		"截止那一刻": {deadline, domain.ClaimEligible, "FILING_DEADLINE_MET"},
		"过了一秒":  {deadline.Add(time.Second), domain.ClaimIneligible, "FILING_DEADLINE_EXCEEDED"},
	} {
		t.Run(name, func(t *testing.T) {
			fixture := newClaimFixture(t)
			fixture.startFacts.at = deliveredAt
			receivedClaim(t, fixture, testCase.submittedAt)
			result, err := fixture.handlerAt(testCase.submittedAt.Add(time.Hour)).ScreenClaim(context.Background(), screenCommand(t, "item-1"))
			if err != nil || result.Outcome() != application.ClaimScreened {
				t.Fatalf("审核：%v %v err=%v", result.Outcome(), result.UndecidedReason(), err)
			}
			claim, _ := result.Claim()
			if screen, _ := claim.Screen(); screen != testCase.screen {
				t.Fatalf("screen = %q，want %q", screen, testCase.screen)
			}
			want := strings.Join([]string{
				testCase.verdict, serviceRuleReference, startsWhenDelivered, shanghaiNaturalDays, "2026-08-01T13:30:00Z", "2026-08-15T16:00:00Z",
			}, "/")
			if basis := claim.Snapshot().ScreenBasis; !strings.Contains(basis, want) {
				t.Fatalf("依据 = %q，want 含 %q", basis, want)
			}
		})
	}
}

// 起算时刻按规则写的那一种事件去取：丢件按接单起算时，问的就是接单，不是签收。
func TestTheStartOfTheFilingDeadlineFollowsTheRulesEvent(t *testing.T) {
	fixture := newClaimFixture(t)
	fixture.eligibility.rules.FilingDeadline.StartEvent = "REFCFG-1:visibility-exception/first-claim-start-events/ORDER-ACCEPTED@1"
	receivedClaim(t, fixture, claimSubmittedAt)
	if result, err := fixture.handler.ScreenClaim(context.Background(), screenCommand(t, "item-1")); err != nil ||
		result.Outcome() != application.ClaimScreened {
		t.Fatalf("审核：%v %v err=%v", result.Outcome(), result.UndecidedReason(), err)
	}
	if fixture.startFacts.askedEvent != domain.ClaimStartsWhenOrderAccepted || fixture.startFacts.askedFor != "tenant-1/parcel-1/loss" {
		t.Fatalf("问的是 %s / %s", fixture.startFacts.askedEvent, fixture.startFacts.askedFor)
	}
}

// 补充期限从第一次要求补充起算。再审一次不重算：重算就成了审一次往后推一次，延期本该另有人批。
func TestReScreeningKeepsTheSupplementDeadlineFirstSet(t *testing.T) {
	fixture := newClaimFixture(t)
	ctx := context.Background()
	receivedClaim(t, fixture, claimSubmittedAt)
	fixture.eligibility.rules.Materials.Required = []domain.MaterialRequirementReference{
		mustValue(t, domain.NewMaterialRequirementReference, "photos/damage"),
		mustValue(t, domain.NewMaterialRequirementReference, "invoice/purchase"),
	}
	first, err := fixture.handler.ScreenClaim(ctx, screenCommand(t, "item-1"))
	if err != nil || first.Outcome() != application.ClaimAwaitingSupplement {
		t.Fatalf("第一次审核：%v %v err=%v", first.Outcome(), first.UndecidedReason(), err)
	}
	claim, _ := first.Claim()
	original, _ := claim.Supplement()

	// 四天后补来一件，还差一件。
	fixture.evidence.received = []domain.MaterialRequirementReference{mustValue(t, domain.NewMaterialRequirementReference, "invoice/purchase")}
	again, err := fixture.handlerAt(claimSubmittedAt.Add(4*24*time.Hour)).ScreenClaim(ctx, screenCommand(t, "item-1"))
	if err != nil || again.Outcome() != application.ClaimAwaitingSupplement {
		t.Fatalf("再次审核：%v %v err=%v", again.Outcome(), again.UndecidedReason(), err)
	}
	claim, _ = again.Claim()
	current, _ := claim.Supplement()
	if !current.Deadline.Equal(original.Deadline) || current.Notice != original.Notice {
		t.Fatalf("再审一次，截止从 %s 变成 %s", original.Deadline, current.Deadline)
	}
	if current.MissingMaterials.String() != "photos/damage" {
		t.Fatalf("缺少材料 = %q，want 只剩还没到的那一件", current.MissingMaterials)
	}

	// 期限过了仍差材料：等人来看，不默认拒赔。
	late, err := fixture.handlerAt(original.Deadline.Add(time.Hour)).ScreenClaim(ctx, screenCommand(t, "item-1"))
	if err != nil || late.Outcome() != application.HandleClaimUndecided ||
		late.UndecidedReason() != application.EligibilitySupplementWindowClosed {
		t.Fatalf("期限过后的审核：%v %v err=%v", late.Outcome(), late.UndecidedReason(), err)
	}
}

// 复核期限由规则算，审核方给的那一个不盖过它；规则没登或算不出时才用审核方给的；两样都没有就停在未决，不替人编一个截止。
func TestTheReviewDeadlineComesFromTheRuleFirst(t *testing.T) {
	// 时钟在上海时间 8 月 13 日 15:00，30 天数到 9 月 12 日结束。
	byRule := time.Date(2026, 9, 13, 0, 0, 0, 0, shanghai(t))
	given := claimSubmittedAt.Add(5 * 24 * time.Hour)
	unrecognised := func(rules *ports.EligibilityRules) { rules.Review.StartEvent = "SYN-EVENT-CONCLUDED" }
	unregistered := func(rules *ports.EligibilityRules) { rules.Review = ports.ClaimDeadlineRule{} }
	for name, testCase := range map[string]struct {
		arrange  func(*ports.EligibilityRules)
		reviewBy time.Time
		want     time.Time
		reason   application.HandleClaimUndecidedReason
	}{
		"规则登了，审核方没给":   {nil, time.Time{}, byRule, application.HandleClaimUndecidedReasonNone},
		"规则登了，审核方也给了":  {nil, given, byRule, application.HandleClaimUndecidedReasonNone},
		"规则没登，审核方给了":   {unregistered, given, given, application.HandleClaimUndecidedReasonNone},
		"规则算不出，审核方给了":  {unrecognised, given, given, application.HandleClaimUndecidedReasonNone},
		"规则没登，审核方也没给":  {unregistered, time.Time{}, time.Time{}, application.ConclusionReviewDeadlineNotRegistered},
		"规则算不出，审核方也没给": {unrecognised, time.Time{}, time.Time{}, application.ConclusionReviewDeadlineUnderivable},
	} {
		t.Run(name, func(t *testing.T) {
			fixture := newClaimFixture(t)
			seedEligibleClaim(t, fixture, "item-1")
			if testCase.arrange != nil {
				testCase.arrange(&fixture.eligibility.rules)
			}
			command := concludeCommand(t, "item-1")
			command.ReviewBy = testCase.reviewBy
			result, err := fixture.handler.ConcludeClaim(context.Background(), command)
			if err != nil {
				t.Fatalf("结论：%v", err)
			}
			if testCase.reason != application.HandleClaimUndecidedReasonNone {
				if result.Outcome() != application.HandleClaimUndecided || result.UndecidedReason() != testCase.reason {
					t.Fatalf("结论 = %v/%v，want 未决/%v", result.Outcome(), result.UndecidedReason(), testCase.reason)
				}
				return
			}
			claim, concluded := result.Claim()
			if !concluded || result.Outcome() != application.ClaimConcluded {
				t.Fatalf("结论 = %v/%v", result.Outcome(), result.UndecidedReason())
			}
			if got := claim.Snapshot().ReviewBy; !got.Equal(testCase.want) {
				t.Fatalf("复核截止 = %s，want %s", got, testCase.want.UTC())
			}
		})
	}
}
