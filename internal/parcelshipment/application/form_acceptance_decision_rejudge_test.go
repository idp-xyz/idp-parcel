package application_test

import (
	"context"
	"errors"
	"testing"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// 本文件证形成决定那一步的就地重判：重校答`已换代`或`判断未找回`时，按原判的版本、成员、时点与解析重新请求判断，
// 带上被顶替的标识；新判断顶替原判记到任务上，本轮用它往下走。两格停下交回原因的老路只剩没接重判那一口的装配。

// rejudgeDouble 是重判那一口的替身：缺省答`已判断`，判断标识按成员派生成 NRJ-RE-<成员>，取值由 value 定。
type rejudgeDouble struct {
	t       *testing.T
	value   domain.ReachabilityValue
	outcome ports.ReachabilityOutcome
	err     error
	asked   []ports.ReachabilityRequest
}

func (double *rejudgeDouble) AssessParcelReachability(
	_ context.Context,
	request ports.ReachabilityRequest,
) (ports.ReachabilityAssessment, error) {
	double.t.Helper()
	double.asked = append(double.asked, request)
	if double.err != nil {
		return ports.ReachabilityAssessment{}, double.err
	}
	if double.outcome != ports.ReachabilityOutcomeInvalid && double.outcome != ports.ReachabilityAssessed {
		return ports.ReachabilityAssessment{
			Outcome: double.outcome,
			Reason:  mustValue(double.t, domain.NewCheckReason, "NR-"+double.outcome.String()),
		}, nil
	}
	judgment, err := domain.NewReachabilityJudgment(domain.ReachabilityJudgmentSpec{
		JudgmentID: mustValue(double.t, domain.NewReachabilityJudgmentID, "NRJ-RE-"+request.DeclaredParcelID.String()),
		ParcelID:   request.DeclaredParcelID,
		Value:      double.value,
		AsOf:       request.AsOf,
	})
	if err != nil {
		double.t.Fatalf("重判判断：%v", err)
	}
	return ports.ReachabilityAssessment{Outcome: ports.ReachabilityAssessed, Judgment: judgment}, nil
}

var _ ports.ReachabilityAssessor = (*rejudgeDouble)(nil)

// withRejudge 用同一组替身重装处理器，只多接重判那一口。
func (value *decisionFixture) withRejudge(t *testing.T, outcome ports.ReachabilityRevalidationOutcome) *rejudgeDouble {
	t.Helper()
	value.reachability.outcome = outcome
	rejudge := &rejudgeDouble{t: t, value: domain.ReachabilityReachable}
	value.handler = application.NewFormAcceptanceDecisionHandler(application.FormAcceptanceDecisionDeps{
		Requests:     value.requests,
		Commercial:   value.commercial,
		Reachability: value.reachability,
		Rejudge:      rejudge,
		Judgments:    value.judgments,
		Recorder:     value.recorder,
		Release:      value.release,
		Refusals:     value.refusals,
		ScopeLock:    value.scopeLocks,
		Downstream:   value.downstream,
		Identities:   value.identities,
		Clock:        fixedClock{at: handlerClockAt},
	})
	return rejudge
}

// Covers: `AT-PS-037`「原结果不再用于接受并重新判断」——已换代的两份判断各重判一次，请求带原判的成员、时点与被顶替的
// 标识；新判断顶替原判记到任务上，决定照常形成、交出一份接受。
func TestASupersededReachabilityJudgmentIsRejudgedAndTheDecisionGoesOn(t *testing.T) {
	fixture := newDecisionFixture(t)
	rejudge := fixture.withRejudge(t, ports.ReachabilityJudgmentSuperseded)

	result, err := fixture.handler.Handle(context.Background(), fixture.command(t))
	if err != nil {
		t.Fatalf("handle: %v", err)
	}
	if result.Outcome() != application.AcceptanceDecided || result.State() != domain.ShipmentRequestAccepted {
		t.Fatalf("outcome = %q state = %q reason = %q, want 重判后接受", result.Outcome(), result.State(), result.PendingReason())
	}
	if len(rejudge.asked) != 2 {
		t.Fatalf("重判被问 %d 次, want 每个成员各一次", len(rejudge.asked))
	}
	for index, asked := range rejudge.asked {
		superseded := fixture.reachability.asked[index]
		if asked.Supersedes != superseded.JudgmentID || asked.Supersedes.String() == "" {
			t.Fatalf("第 %s 份重判 Supersedes = %q, want 被顶替的 %q", asked.DeclaredParcelID, asked.Supersedes, superseded.JudgmentID)
		}
		if asked.DeclaredParcelID != superseded.DeclaredParcelID || !asked.AsOf.At().Equal(superseded.AsOf.At()) {
			t.Fatalf("重判 = %#v; 必须问原判的成员与时点", asked)
		}
	}
	if len(fixture.recorder.replaced) != 2 {
		t.Fatalf("顶替 %d 次, want 2", len(fixture.recorder.replaced))
	}
	for _, replaced := range fixture.recorder.replaced {
		want := "NRJ-RE-" + replaced.judgment.DeclaredParcelID().String()
		if replaced.judgment.JudgmentID().String() != want || replaced.superseded.String() != "NRJ-"+replaced.judgment.DeclaredParcelID().String() {
			t.Fatalf("顶替 %q → %q, want NRJ-<成员> → %s", replaced.superseded, replaced.judgment.JudgmentID(), want)
		}
	}
	if len(fixture.downstream.intents) != 1 {
		t.Fatalf("交出 %d 份决定, want 1", len(fixture.downstream.intents))
	}
}

// 重判答的是新视图下的结论，决定用的是它而不是被推翻的那一份：重判答不可达，委托被拒。
func TestTheRejudgedValueIsWhatTheDecisionUses(t *testing.T) {
	fixture := newDecisionFixture(t)
	rejudge := fixture.withRejudge(t, ports.ReachabilityJudgmentSuperseded)
	rejudge.value = domain.ReachabilityUnreachable

	result, err := fixture.handler.Handle(context.Background(), fixture.command(t))
	if err != nil {
		t.Fatalf("handle: %v", err)
	}
	if result.State() != domain.ShipmentRequestRejected {
		t.Fatalf("state = %q, want REJECTED——决定仍拿被推翻的`可达`配依据", result.State())
	}
}

// `判断未找回`的恢复动作同为重新请求判断：停下交回原因会落进内部重试，而重试同一次重校答的还是未找回。
func TestAReachabilityJudgmentTheProviderCannotFindIsRejudged(t *testing.T) {
	fixture := newDecisionFixture(t)
	rejudge := fixture.withRejudge(t, ports.ReachabilityRevalidationJudgmentNotFound)

	result, err := fixture.handler.Handle(context.Background(), fixture.command(t))
	if err != nil {
		t.Fatalf("handle: %v", err)
	}
	if result.State() != domain.ShipmentRequestAccepted {
		t.Fatalf("state = %q reason = %q, want 重判后接受", result.State(), result.PendingReason())
	}
	if len(rejudge.asked) != 2 || len(fixture.recorder.replaced) != 2 {
		t.Fatalf("重判 %d 次、顶替 %d 次, want 各 2", len(rejudge.asked), len(fixture.recorder.replaced))
	}
}

// 重判本身停下的各格：答不出、形不成、网络定义未配置、顶替没记下，各交回自己的原因，不形成决定也不交出意图。
func TestARejudgeThatDoesNotFormStopsOnItsOwnReason(t *testing.T) {
	cases := map[string]struct {
		arrange func(*decisionFixture, *rejudgeDouble)
		want    application.JudgmentPendingReason
	}{
		"authority unavailable": {
			arrange: func(_ *decisionFixture, rejudge *rejudgeDouble) { rejudge.err = errors.New("network routing down") },
			want:    application.ReachabilityAuthorityUnavailable,
		},
		"not formed": {
			arrange: func(_ *decisionFixture, rejudge *rejudgeDouble) { rejudge.outcome = ports.ReachabilityNotFormed },
			want:    application.ReachabilityJudgmentNotFormed,
		},
		// 重判时网络定义答未配置的，与可达性那一步同一处置：等待态先落库，再交回等运营登记那一格。
		"network not configured": {
			arrange: func(_ *decisionFixture, rejudge *rejudgeDouble) { rejudge.outcome = ports.ReachabilityNotConfigured },
			want:    application.ReachabilityNetworkNotConfigured,
		},
		"replacement not recorded": {
			arrange: func(fixture *decisionFixture, _ *rejudgeDouble) {
				fixture.recorder.replaceErr = errors.New("write failed")
			},
			want: application.JudgmentNotRecorded,
		},
	}
	for name, testCase := range cases {
		t.Run(name, func(t *testing.T) {
			fixture := newDecisionFixture(t)
			rejudge := fixture.withRejudge(t, ports.ReachabilityJudgmentSuperseded)
			testCase.arrange(fixture, rejudge)

			result, err := fixture.handler.Handle(context.Background(), fixture.command(t))
			if err != nil {
				t.Fatalf("handle: %v", err)
			}
			if result.Outcome() != application.AcceptanceUndecided || result.PendingReason() != testCase.want {
				t.Fatalf("outcome = %q reason = %q, want UNDECIDED %q", result.Outcome(), result.PendingReason(), testCase.want)
			}
			if len(fixture.downstream.intents) != 0 {
				t.Fatalf("没形成决定却交出了 %d 份意图", len(fixture.downstream.intents))
			}
		})
	}
}
