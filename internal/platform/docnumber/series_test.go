package docnumber

import (
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"go.idp.xyz/idp-platform-go/numbering"
)

func (fixture *assignerFixture) registerRule(version RuleVersion) {
	version.Tenant, version.RegisteredBy, version.RegisteredAt = testTenant, "SYN", utcEvening
	if version.EffectiveFrom.IsZero() {
		version.EffectiveFrom = time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	}
	fixture.book.rules = append(fixture.book.rules, version)
}

func (fixture *assignerFixture) issue(t *testing.T, request IssueRequest) string {
	t.Helper()
	request.Tenant, request.IsUsed = testTenant, neverUsed
	assignment, err := fixture.assigner(t).Assign(t.Context(), request)
	if err != nil || assignment.Outcome != NumberAssigned {
		t.Fatalf("assign %s: %+v %v", request.Type, assignment, err)
	}
	return assignment.Number
}

// Covers: 起始流水——每个周期的流水从它数起；周期中途换上更高的起始流水就跳到它，换回更低的不回头，接着数；
// 下一个周期又从此刻生效的那一版的起始流水数起。
func TestAssignCountsFromTheStartSequence(t *testing.T) {
	fixture := newAssignerFixture()
	fixture.registerZone("Asia/Shanghai")
	fixture.registerRule(RuleVersion{Type: "SHIPMENT", Template: "P{yyyy}{mm}{dd}{seq:6}", StartSequence: 5000})

	for _, want := range []string{"P20261102005000", "P20261102005001"} {
		if got := fixture.issue(t, IssueRequest{Type: "SHIPMENT"}); got != want {
			t.Fatalf("got %s, want %s", got, want)
		}
	}

	fixture.registerRule(RuleVersion{Type: "SHIPMENT", Template: "P{yyyy}{mm}{dd}{seq:6}", StartSequence: 8000, EffectiveFrom: time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC)})
	if got := fixture.issue(t, IssueRequest{Type: "SHIPMENT"}); got != "P20261102008000" {
		t.Fatalf("a higher start should lift the running sequence, got %s", got)
	}
	fixture.registerRule(RuleVersion{Type: "SHIPMENT", Template: "P{yyyy}{mm}{dd}{seq:6}", StartSequence: 1, EffectiveFrom: time.Date(2026, 7, 1, 0, 0, 0, 0, time.UTC)})
	if got := fixture.issue(t, IssueRequest{Type: "SHIPMENT"}); got != "P20261102008001" {
		t.Fatalf("a lower start must not send the sequence backwards, got %s", got)
	}

	fixture.clock.at = utcEvening.AddDate(0, 0, 1)
	if got := fixture.issue(t, IssueRequest{Type: "SHIPMENT"}); got != "P20261103000001" {
		t.Fatalf("the next period counts from the start in force, got %s", got)
	}
}

// Covers: 校验位——模板里的 `{check}` 按这一版的算法对号里的数字算出；占位与算法成对才收，算法只收认得的那几种。
func TestCheckDigitFollowsTheAlgorithmOfTheRuleVersion(t *testing.T) {
	fixture := newAssignerFixture()
	fixture.registerZone("Asia/Shanghai")
	fixture.registerRule(RuleVersion{Type: "SHIPMENT", Template: "P{yyyy}{mm}{dd}{seq:6}{check}", CheckAlgorithm: CheckMod10})

	got := fixture.issue(t, IssueRequest{Type: "SHIPMENT"})
	payload := "P20261102000001"
	if want := payload + string(rune('0'+numbering.Mod10(payload))); got != want {
		t.Fatalf("got %s, want %s", got, want)
	}

	shipment := testDeclarations[0]
	for name, testCase := range map[string]struct {
		template string
		check    CheckAlgorithm
		want     error
	}{
		"token without an algorithm": {"P{yyyy}{mm}{dd}{seq:6}{check}", CheckNone, ErrCheckDigitIncomplete},
		"algorithm without a token":  {"P{yyyy}{mm}{dd}{seq:6}", CheckLuhn, ErrCheckDigitIncomplete},
		"unknown algorithm":          {"P{yyyy}{mm}{dd}{seq:6}{check}", "CRC32", ErrCheckAlgorithmNotRecognized},
		"luhn":                       {"P{yyyy}{mm}{dd}{seq:6}{check}", CheckLuhn, nil},
		"mod 11":                     {"P{yyyy}{mm}{dd}{seq:6}{check}", CheckMod11, nil},
	} {
		if _, err := checkTemplate(shipment, testCase.template, testCase.check); !errors.Is(err, testCase.want) {
			t.Fatalf("%s: got %v, want %v", name, err, testCase.want)
		}
	}
}

// Covers: 分号段——规则用到随开立方取值的部件时，号里带上它的取值、每个取值各数各的流水；没用到的部件不分号段；
// 取值里的空白去掉后进号；规则用到而交不出取值，或交了声明之外的部件，取号失败。
func TestAssignSplitsTheSeriesByTheContextTokensInTheRule(t *testing.T) {
	fixture := newAssignerFixture()
	fixture.registerZone("Asia/Shanghai")
	site := func(value string) map[ContextToken]string { return map[ContextToken]string{ContextSite: value} }

	// 产品默认不带网点：两个网点共用一条流水。
	for _, want := range []struct{ node, number string }{{"SYN-NODE-A", "PA-20261102-00001"}, {"SYN-NODE-B", "PA-20261102-00002"}} {
		if got := fixture.issue(t, IssueRequest{Type: "DELIVERY_PRE_ADVICE", Context: site(want.node)}); got != want.number {
			t.Fatalf("got %s, want %s", got, want.number)
		}
	}

	fixture.registerRule(RuleVersion{Type: "DELIVERY_PRE_ADVICE", Template: "PA-{site}-{yyyy}{mm}{dd}-{seq:3}"})
	for _, want := range []struct{ node, number string }{
		{"SYN-NODE-A", "PA-SYN-NODE-A-20261102-001"},
		{"SYN-NODE-B", "PA-SYN-NODE-B-20261102-001"},
		{"SYN-NODE-A", "PA-SYN-NODE-A-20261102-002"},
		{"SYN NODE\tA", "PA-SYNNODEA-20261102-001"},
	} {
		if got := fixture.issue(t, IssueRequest{Type: "DELIVERY_PRE_ADVICE", Context: site(want.node)}); got != want.number {
			t.Fatalf("node %q: got %s, want %s", want.node, got, want.number)
		}
	}
	last := fixture.sequences.keys[len(fixture.sequences.keys)-1]
	if !strings.HasPrefix(last.Scope, testTenant+seriesSeparator) || last.Period != "20261102" {
		t.Fatalf("a split series should count under the tenant and its series, got %+v", last)
	}

	assigner := fixture.assigner(t)
	for name, context := range map[string]map[ContextToken]string{
		"no value for a token the rule uses": nil,
		"blank value":                        site("  "),
		"a token the type does not declare":  {ContextSite: "SYN-NODE-A", ContextOwner: "SYN-OWNER"},
	} {
		if _, err := assigner.Assign(t.Context(), IssueRequest{Tenant: testTenant, Type: "DELIVERY_PRE_ADVICE", Context: context, IsUsed: neverUsed}); !errors.Is(err, ErrInvalidIssueRequest) {
			t.Fatalf("%s: %v", name, err)
		}
	}
	if _, err := checkTemplate(testDeclarations[0], "P{site}{yyyy}{mm}{dd}{seq:6}", CheckNone); !errors.Is(err, ErrTemplateNeedsUnsuppliedValue) {
		t.Fatalf("a type that declares no site accepted {site}: %v", err)
	}

	// 代码太长、号超出上限的那个网点取不到号，答的是业务答案而不是错误；别的网点照常。预览把余量说在前头：
	// 号里其余部分占 16 个字符。
	long := "SYN-NODE-" + strings.Repeat("X", 16)
	tooLong, err := assigner.Assign(t.Context(), IssueRequest{Tenant: testTenant, Type: "DELIVERY_PRE_ADVICE", Context: site(long), IsUsed: neverUsed})
	if err != nil || tooLong.Outcome != NumberTooLong || tooLong.Number != "" || tooLong.Skipped != 1 {
		t.Fatalf("a number longer than the limit should be refused as a business answer: %+v %v", tooLong, err)
	}
	if got := fixture.issue(t, IssueRequest{Type: "DELIVERY_PRE_ADVICE", Context: site("SYN-NODE-B")}); got != "PA-SYN-NODE-B-20261102-002" {
		t.Fatalf("got %s", got)
	}
	// 没带开立方代码的规则不查这一格：流水数满进位、号比上限长一位，照常出号。
	fixture.registerRule(RuleVersion{Type: "SHIPMENT", Template: "SYN-SHIPMENT-NUMBER-WITH-A-LONG-PREFIX-{seq:1}", StartSequence: 10})
	if got := fixture.issue(t, IssueRequest{Type: "SHIPMENT"}); got != "SYN-SHIPMENT-NUMBER-WITH-A-LONG-PREFIX-10" {
		t.Fatalf("a sequence that outgrew its width should still carry: got %s", got)
	}
	preview, err := newReaderOver(t, fixture.book, fixture.ledger, SecretTable{}).Preview(t.Context(), PreviewRequest{
		Tenant: testTenant, Type: "DELIVERY_PRE_ADVICE", Template: "PA-{site}-{yyyy}{mm}{dd}-{seq:3}",
	})
	if err != nil {
		t.Fatal(err)
	}
	if preview.Outcome != PreviewRendered || !slices.Equal(preview.Context, []ContextToken{ContextSite}) || preview.ContextRoom != 24 {
		t.Fatalf("preview should say how long the site code may be: %+v", preview)
	}
	plain, err := newReaderOver(t, fixture.book, fixture.ledger, SecretTable{}).Preview(t.Context(), PreviewRequest{
		Tenant: testTenant, Type: "DELIVERY_PRE_ADVICE", Template: "PA-{yyyy}{mm}{dd}-{seq:3}",
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(plain.Context) != 0 || plain.ContextRoom != 0 {
		t.Fatalf("a template without issuer codes has no room to report: %+v", plain)
	}
}

// Covers: 用量——读口交回每条号段每个周期用到的流水与上一个号，样例号是按起始流水出的那个周期的第一个号，
// 随开立方取值的部件用占位。
func TestReadShowsWhereEachSeriesHasGotTo(t *testing.T) {
	fixture := newAssignerFixture()
	fixture.registerZone("Asia/Shanghai")
	fixture.registerRule(RuleVersion{Type: "SHIPMENT", Template: "P{yyyy}{mm}{dd}{seq:6}", StartSequence: 300})
	fixture.registerRule(RuleVersion{Type: "DELIVERY_PRE_ADVICE", Template: "PA-{site}-{yyyy}{mm}{dd}-{seq:3}"})
	fixture.issue(t, IssueRequest{Type: "SHIPMENT"})
	fixture.issue(t, IssueRequest{Type: "SHIPMENT"})
	fixture.issue(t, IssueRequest{Type: "DELIVERY_PRE_ADVICE", Context: map[ContextToken]string{ContextSite: "SYN-NODE-A"}})

	view, err := newReaderOver(t, fixture.book, fixture.ledger, SecretTable{}).Read(t.Context(), testTenant)
	if err != nil {
		t.Fatal(err)
	}
	byCode := map[TypeCode]TypeView{}
	for _, typeView := range view.Types {
		byCode[typeView.Declaration.Code] = typeView
	}

	shipment := byCode["SHIPMENT"]
	if shipment.StartSequence != 300 || shipment.Sample != "P20261102000300" || !shipment.PeriodKnown || shipment.CurrentPeriod != "20261102" {
		t.Fatalf("shipment view: %+v", shipment)
	}
	if len(shipment.Usage) != 1 || shipment.Usage[0].LastSequence != 301 || shipment.Usage[0].LastNumber != "P20261102000301" || shipment.Usage[0].Series != "" {
		t.Fatalf("shipment usage: %+v", shipment.Usage)
	}

	advice := byCode["DELIVERY_PRE_ADVICE"]
	if advice.Sample != "PA-SITE01-20261102-001" {
		t.Fatalf("the sample should stand a placeholder in for the site, got %s", advice.Sample)
	}
	if len(advice.Usage) != 1 || advice.Usage[0].LastNumber != "PA-SYN-NODE-A-20261102-001" {
		t.Fatalf("pre-advice usage: %+v", advice.Usage)
	}
	if values := SeriesValues(advice.Usage[0].Series); len(values) != 1 || values[0] != (SeriesValue{Token: ContextSite, Value: "SYN-NODE-A"}) {
		t.Fatalf("series values: %+v", values)
	}
	if len(byCode["CUSTOMER_STATEMENT"].Usage) != 0 {
		t.Fatalf("a type that issued nothing shows usage: %+v", byCode["CUSTOMER_STATEMENT"].Usage)
	}
}

// Covers: 登记与预览带起始流水和校验位——起始流水越界即拒；同一生效时刻三格都相同才是重放，差一格就是抢占；
// 预览的样例是按起始流水出的号。
func TestRegistrationAndPreviewCarryTheStartSequenceAndCheckDigit(t *testing.T) {
	book := &memoryBook{}
	book.zones = append(book.zones, TimeZoneVersion{Tenant: testTenant, TimeZone: "Asia/Shanghai", EffectiveFrom: time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC), RegisteredBy: "SYN", RegisteredAt: utcEvening})
	registrar := newRegistrar(t, book, SecretTable{})
	command := RegisterRuleCommand{
		Tenant: testTenant, Type: "SHIPMENT", Template: "P{yyyy}{mm}{dd}{seq:6}{check}", StartSequence: 1200, CheckAlgorithm: CheckLuhn,
		EffectiveFrom: time.Date(2026, 10, 1, 0, 0, 0, 0, time.UTC), RegisteredBy: "SYN",
	}
	first, err := registrar.RegisterRule(t.Context(), command)
	if err != nil || first.Outcome != VersionRegistered || first.Version.StartSequence != 1200 || first.Version.CheckAlgorithm != CheckLuhn {
		t.Fatalf("register: %+v %v", first, err)
	}
	if replay, err := registrar.RegisterRule(t.Context(), command); err != nil || replay.Outcome != VersionExisting {
		t.Fatalf("replay: %+v %v", replay, err)
	}
	changed := command
	changed.StartSequence = 1201
	if taken, err := registrar.RegisterRule(t.Context(), changed); err != nil || taken.Outcome != EffectiveFromTaken {
		t.Fatalf("a different start at the same moment: %+v %v", taken, err)
	}
	for _, start := range []int64{-1, MaxStartSequence + 1} {
		outOfRange := command
		outOfRange.StartSequence, outOfRange.EffectiveFrom = start, command.EffectiveFrom.AddDate(0, 0, 1)
		if _, err := registrar.RegisterRule(t.Context(), outOfRange); !errors.Is(err, ErrStartSequenceOutOfRange) {
			t.Fatalf("start %d accepted: %v", start, err)
		}
	}

	reader := newReader(t, book, SecretTable{})
	preview, err := reader.Preview(t.Context(), PreviewRequest{Tenant: testTenant, Type: "SHIPMENT", Template: "W{yyyy}{mm}{dd}{seq:6}{check}", StartSequence: 4321, CheckAlgorithm: CheckMod10})
	payload := "W20261102004321"
	if err != nil || preview.Outcome != PreviewRendered || preview.Sample != payload+string(rune('0'+numbering.Mod10(payload))) {
		t.Fatalf("preview: %+v %v", preview, err)
	}
	rejected, err := reader.Preview(t.Context(), PreviewRequest{Tenant: testTenant, Type: "SHIPMENT", Template: "W{yyyy}{mm}{dd}{seq:6}", StartSequence: MaxStartSequence + 1})
	if err != nil || rejected.Outcome != PreviewRejected || !errors.Is(rejected.Rejection, ErrStartSequenceOutOfRange) {
		t.Fatalf("out-of-range preview: %+v %v", rejected, err)
	}
}
