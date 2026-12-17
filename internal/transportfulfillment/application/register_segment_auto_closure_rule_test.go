package application_test

import (
	"context"
	"errors"
	"testing"

	"go.idp.xyz/idp-parcel/internal/transportfulfillment/application"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
)

// autoClosureRulesDouble 只存最近一版。rival 在 Append 之前先落下对方那一版，造出「读到落之间另一个人先改了」。
type autoClosureRulesDouble struct {
	current domain.SegmentAutoClosureRule
	found   bool
	rival   *domain.SegmentAutoClosureRule
	readErr error
	saveErr error
}

func (double *autoClosureRulesDouble) CurrentRule(context.Context, domain.TenantID) (domain.SegmentAutoClosureRule, bool, error) {
	return double.current, double.found, double.readErr
}

func (double *autoClosureRulesDouble) Append(_ context.Context, rule domain.SegmentAutoClosureRule) (bool, error) {
	if double.saveErr != nil {
		return false, double.saveErr
	}
	if double.rival != nil {
		double.current, double.found, double.rival = *double.rival, true, nil
	}
	if double.found && rule.Version() <= double.current.Version() {
		return false, nil
	}
	double.current, double.found = rule, true
	return true, nil
}

func registerAutoClosure(t *testing.T, rules *autoClosureRulesDouble, enabled bool, hours, after int, operator string) application.RegisterSegmentAutoClosureRuleResult {
	t.Helper()
	tenant, err := domain.NewTenantID("tenant-1")
	if err != nil {
		t.Fatal(err)
	}
	result, err := application.NewRegisterSegmentAutoClosureRuleHandler(application.RegisterSegmentAutoClosureRuleDeps{
		Rules: rules, Clock: fixedClock{at: recordedAt},
	}).Register(t.Context(), application.RegisterSegmentAutoClosureRuleCommand{
		TenantID: tenant, Enabled: enabled, QuietHours: hours, AfterVersion: after, Operator: operator,
	})
	if err != nil {
		t.Fatal(err)
	}
	return result
}

const autoClosureRegistrant = "https://id.syn.example/dex#SYN-OPERATOR-01"

// Covers: dox/contexts/transport-fulfillment.md「生命周期」——自动关段规则的登记：版次由系统接着最近一版编，登记人是认证出来的人；
// 内容没变不落新版。
func TestRegisteringAnAutoClosureRuleNumbersTheVersions(t *testing.T) {
	rules := &autoClosureRulesDouble{}
	first := registerAutoClosure(t, rules, true, 24, 0, autoClosureRegistrant)
	if rule, _ := first.Rule(); first.Outcome() != application.SegmentAutoClosureRuleRegistered || rule.Version() != 1 ||
		rule.RegisteredBy().String() != autoClosureRegistrant || !rule.RecordedAt().Equal(recordedAt) {
		t.Fatalf("第一版：%s %+v", first.Outcome(), rule)
	}
	// 内容没变先于「照着哪一版改」：页面停在旧版、填的却正是在册这一版，没有什么可冲突的。
	if same := registerAutoClosure(t, rules, true, 24, 0, autoClosureRegistrant); same.Outcome() != application.SegmentAutoClosureRuleUnchanged {
		t.Fatalf("内容没变：%s", same.Outcome())
	}
	stopped := registerAutoClosure(t, rules, false, 0, 1, autoClosureRegistrant)
	if rule, _ := stopped.Rule(); stopped.Outcome() != application.SegmentAutoClosureRuleRegistered || rule.Version() != 2 || rule.Enabled() {
		t.Fatalf("停用：%s %+v", stopped.Outcome(), rule)
	}
}

// Covers: 照着别的一版改、或读到落之间被人抢先，都答已被改过并交回在册那一版，不盖掉对方的。
func TestAnAutoClosureRuleChangedMeanwhileIsHandedBack(t *testing.T) {
	rules := &autoClosureRulesDouble{}
	registerAutoClosure(t, rules, true, 24, 0, autoClosureRegistrant)
	stale := registerAutoClosure(t, rules, true, 72, 0, autoClosureRegistrant)
	if rule, present := stale.Rule(); stale.Outcome() != application.SegmentAutoClosureRuleChangedMeanwhile || !present || rule.QuietHours() != 24 {
		t.Fatalf("照着旧页面改：%s %+v", stale.Outcome(), rule)
	}
	rival, err := domain.NewSegmentAutoClosureRule(rules.current.TenantID(), 2, 48, rules.current.RegisteredBy(), recordedAt)
	if err != nil {
		t.Fatal(err)
	}
	rules.rival = &rival
	raced := registerAutoClosure(t, rules, true, 72, 1, autoClosureRegistrant)
	if rule, present := raced.Rule(); raced.Outcome() != application.SegmentAutoClosureRuleChangedMeanwhile || !present || rule.QuietHours() != 48 {
		t.Fatalf("被人抢先：%s %+v", raced.Outcome(), rule)
	}
}

// Covers: 填得不成立的逐条说出是哪一格；库读不到写不进答未决，不说成填错了。
func TestAnAutoClosureRuleThatCannotStandSaysWhichField(t *testing.T) {
	for name, testCase := range map[string]struct {
		enabled      bool
		hours, after int
		operator     string
		field        string
	}{
		"开着却没填时长": {enabled: true, operator: autoClosureRegistrant, field: "quietHours"},
		"时长超过一年":  {enabled: true, hours: domain.SegmentAutoClosureQuietHoursMax + 1, operator: autoClosureRegistrant, field: "quietHours"},
		"停用还带着时长": {hours: 24, operator: autoClosureRegistrant, field: "quietHours"},
		"从没开过就停用": {operator: autoClosureRegistrant, field: "enabled"},
		"接在负数版之后": {enabled: true, hours: 24, after: -1, operator: autoClosureRegistrant, field: "afterVersion"},
		"没有登记人":   {enabled: true, hours: 24},
	} {
		result := registerAutoClosure(t, &autoClosureRulesDouble{}, testCase.enabled, testCase.hours, testCase.after, testCase.operator)
		if result.Outcome() != application.SegmentAutoClosureRuleNotAccepted || result.NotAcceptedField() != testCase.field || result.NotAcceptedCause() == "" {
			t.Fatalf("%s：%s 格 %q 缘由 %q", name, result.Outcome(), result.NotAcceptedField(), result.NotAcceptedCause())
		}
	}
	for name, rules := range map[string]*autoClosureRulesDouble{
		"读不到": {readErr: errors.New("registry down")},
		"写不进": {saveErr: errors.New("registry down")},
	} {
		if result := registerAutoClosure(t, rules, true, 24, 0, autoClosureRegistrant); result.Outcome() != application.SegmentAutoClosureRuleUndecided {
			t.Fatalf("%s：%s", name, result.Outcome())
		}
	}
}
