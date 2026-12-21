package domain_test

import (
	"errors"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
)

// 本文件证公布周期的日历推算与「在用版本此刻够不够用」的判读。取值全部是合成的。

func publicationSchedule(t *testing.T, cadence domain.PublicationCadence, grace int, zone string) domain.SeriesPublicationSchedule {
	t.Helper()
	schedule, err := domain.NewSeriesPublicationSchedule(cadence, grace, zone)
	if err != nil {
		t.Fatal(err)
	}
	return schedule
}

func shanghai(t *testing.T, text string) time.Time {
	t.Helper()
	zone, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		t.Fatal(err)
	}
	moment, err := time.ParseInLocation("2006-01-02 15:04", text, zone)
	if err != nil {
		t.Fatal(err)
	}
	return moment
}

func TestThePublicationScheduleNamesTheFieldThatDoesNotStand(t *testing.T) {
	for name, attempt := range map[string]struct {
		cadence domain.PublicationCadence
		grace   int
		zone    string
		want    error
	}{
		"周期不在集内":    {"FORTNIGHTLY", 0, "Asia/Shanghai", domain.ErrInvalidPublicationCadence},
		"宽限为负":      {domain.PublicationWeekly, -1, "Asia/Shanghai", domain.ErrInvalidPublicationGrace},
		"宽限过长":      {domain.PublicationWeekly, 32, "Asia/Shanghai", domain.ErrInvalidPublicationGrace},
		"不定期带宽限":    {domain.PublicationIrregular, 1, "Asia/Shanghai", domain.ErrInvalidPublicationGrace},
		"时区缺席":      {domain.PublicationWeekly, 0, "", domain.ErrInvalidPublicationTimeZone},
		"服务器所在区不算数": {domain.PublicationWeekly, 0, "Local", domain.ErrInvalidPublicationTimeZone},
		"没有这个时区":    {domain.PublicationWeekly, 0, "Asia/Nowhere", domain.ErrInvalidPublicationTimeZone},
	} {
		if _, err := domain.NewSeriesPublicationSchedule(attempt.cadence, attempt.grace, attempt.zone); !errors.Is(err, attempt.want) {
			t.Errorf("%s：err = %v，想要 %v", name, err, attempt.want)
		}
	}
}

// Covers: 下一期按登记时区的日历推，取那天零点；起点当天的钟点不带过去；工作日跳过周末；月末夹到当月最后一天。
func TestTheNextPublicationFollowsTheCalendarOfTheRegisteredZone(t *testing.T) {
	for name, sample := range map[string]struct {
		cadence domain.PublicationCadence
		start   string
		want    string
	}{
		"每周，起点是早上八点": {domain.PublicationWeekly, "2026-11-30 08:00", "2026-12-07 00:00"},
		"每天跨月":       {domain.PublicationDaily, "2026-12-31 00:00", "2027-01-01 00:00"},
		"工作日，周五到周一":  {domain.PublicationWorkday, "2026-12-18 09:30", "2026-12-21 00:00"},
		"工作日，周二到周三":  {domain.PublicationWorkday, "2026-12-15 00:00", "2026-12-16 00:00"},
		"每月 1 日":     {domain.PublicationMonthly, "2026-12-01 00:00", "2027-01-01 00:00"},
		"每月，月末夹住":    {domain.PublicationMonthly, "2027-01-31 00:00", "2027-02-28 00:00"},
		"每季":         {domain.PublicationQuarterly, "2026-11-30 00:00", "2027-02-28 00:00"},
	} {
		due, regular := publicationSchedule(t, sample.cadence, 0, "Asia/Shanghai").NextDue(shanghai(t, sample.start))
		if !regular || !due.Equal(shanghai(t, sample.want)) {
			t.Errorf("%s：下一期 = %v（%v），想要 %s", name, due, regular, sample.want)
		}
	}
	if _, regular := publicationSchedule(t, domain.PublicationIrregular, 0, "Asia/Shanghai").NextDue(shanghai(t, "2026-12-01 00:00")); regular {
		t.Error("不定期却给了下一期")
	}
	// 同一刻在纽约还是前一天：换个时区，「一周后」就是另一天。
	due, _ := publicationSchedule(t, domain.PublicationWeekly, 0, "America/New_York").NextDue(shanghai(t, "2026-11-30 08:00"))
	if want := time.Date(2026, 12, 6, 5, 0, 0, 0, time.UTC); !due.Equal(want) {
		t.Errorf("按纽约算 = %v，想要 %v", due, want)
	}
}

type periodSample struct{ from, to, value string }

func seriesOf(t *testing.T, kind domain.ReferenceSeriesKind, samples ...periodSample) domain.ReferenceSeriesRegistration {
	t.Helper()
	tenant, err := domain.NewTenantID("SYN-TENANT-01")
	if err != nil {
		t.Fatal(err)
	}
	reference, err := domain.NewVersionReferenceIdentity(domain.ArtifactReferenceSeries, "SYN-SERIES", "v1")
	if err != nil {
		t.Fatal(err)
	}
	periods := make([]domain.SeriesPeriodValue, 0, len(samples))
	for _, sample := range samples {
		value, err := domain.ParseDecimal(sample.value)
		if err != nil {
			t.Fatal(err)
		}
		var end time.Time
		if sample.to != "" {
			end = shanghai(t, sample.to)
		}
		period, err := domain.NewSeriesPeriodValue(shanghai(t, sample.from), end, value, "SYN-EVIDENCE")
		if err != nil {
			t.Fatal(err)
		}
		periods = append(periods, period)
	}
	spec := domain.ReferenceSeriesRegistrationSpec{
		Tenant: tenant, Kind: kind, Reference: reference,
		SourceIdentifier: "SYN-SOURCE", Registrant: "SYN-REGISTRANT", Periods: periods,
	}
	if kind == domain.ReferenceSeriesPublishedAmount {
		currency, err := domain.NewCurrency("USD")
		if err != nil {
			t.Fatal(err)
		}
		spec.Currency = currency
	}
	registration, err := domain.NewReferenceSeriesRegistration(spec)
	if err != nil {
		t.Fatal(err)
	}
	return registration
}

func periodValue(period *domain.SeriesPeriodValue) string {
	if period == nil {
		return "无"
	}
	return period.Value().String()
}

// Covers: 末期没有止点的费率，没登公布周期就说看不出旧不旧；登了周期，到期当天没登新的就算漏登，宽限内还不算。
func TestAnOpenEndedRateIsOverdueOnceThePublicationDayHasPassed(t *testing.T) {
	fuel := seriesOf(t, domain.ReferenceSeriesFuelRate,
		periodSample{"2026-11-02 00:00", "2026-11-30 00:00", "20.25"}, periodSample{"2026-11-30 00:00", "", "20.5"})
	now := shanghai(t, "2026-12-08 10:00")

	unscheduled := domain.AssessSeriesValue(fuel, nil, now)
	if unscheduled.Standing != domain.SeriesValueUnscheduled || unscheduled.NextDue != nil ||
		periodValue(unscheduled.Current) != "20.5" || periodValue(unscheduled.Previous) != "20.25" || unscheduled.Upcoming != nil {
		t.Fatalf("没登周期 = %+v（%s / %s）", unscheduled, periodValue(unscheduled.Current), periodValue(unscheduled.Previous))
	}
	if unscheduled.NeedsNextPeriod(fuel.Kind()) {
		t.Fatal("没登周期就催登新一期")
	}

	weekly := publicationSchedule(t, domain.PublicationWeekly, 0, "Asia/Shanghai")
	overdue := domain.AssessSeriesValue(fuel, &weekly, now)
	if overdue.Standing != domain.SeriesValueOverdue || overdue.LapsedAt == nil || !overdue.LapsedAt.Equal(shanghai(t, "2026-12-07 00:00")) {
		t.Fatalf("过了 12 月 7 日 = %+v", overdue)
	}
	if !overdue.NeedsNextPeriod(fuel.Kind()) {
		t.Fatal("漏登却不催")
	}
	if early := domain.AssessSeriesValue(fuel, &weekly, shanghai(t, "2026-12-06 23:59")); early.Standing != domain.SeriesValueCurrent ||
		early.NextDue == nil || !early.NextDue.Equal(shanghai(t, "2026-12-07 00:00")) {
		t.Fatalf("还没到期 = %+v", early)
	}

	graced := publicationSchedule(t, domain.PublicationWeekly, 3, "Asia/Shanghai")
	if inside := domain.AssessSeriesValue(fuel, &graced, now); inside.Standing != domain.SeriesValueCurrent {
		t.Fatalf("宽限内 = %+v", inside)
	}
	if after := domain.AssessSeriesValue(fuel, &graced, shanghai(t, "2026-12-10 00:00")); after.Standing != domain.SeriesValueOverdue {
		t.Fatalf("宽限过了 = %+v", after)
	}

	irregular := publicationSchedule(t, domain.PublicationIrregular, 0, "Asia/Shanghai")
	if quiet := domain.AssessSeriesValue(fuel, &irregular, now); quiet.Standing != domain.SeriesValueCurrent || quiet.NextDue != nil {
		t.Fatalf("不定期 = %+v", quiet)
	}
}

// Covers: 提前登好的下一期摆在后一期那格，到期日从它往后推。
func TestARegisteredFuturePeriodMovesTheDueDay(t *testing.T) {
	fuel := seriesOf(t, domain.ReferenceSeriesFuelRate,
		periodSample{"2026-11-30 00:00", "2026-12-07 00:00", "20.5"}, periodSample{"2026-12-07 00:00", "", "21"})
	weekly := publicationSchedule(t, domain.PublicationWeekly, 0, "Asia/Shanghai")
	ahead := domain.AssessSeriesValue(fuel, &weekly, shanghai(t, "2026-12-04 10:00"))
	if ahead.Standing != domain.SeriesValueCurrent || periodValue(ahead.Current) != "20.5" || periodValue(ahead.Upcoming) != "21" ||
		!ahead.NextDue.Equal(shanghai(t, "2026-12-14 00:00")) {
		t.Fatalf("提前登好 = %+v", ahead)
	}
}

// Covers: 末期有止点的费率到点就没数可用，哪怕没登周期也说得出下一期最晚从哪接；过了止点是「没有一期管着现在」。
func TestABoundedRateRunsOutAtItsEnd(t *testing.T) {
	rate := seriesOf(t, domain.ReferenceSeriesFuelRate, periodSample{"2026-11-01 00:00", "2026-12-01 00:00", "12"})
	if before := domain.AssessSeriesValue(rate, nil, shanghai(t, "2026-11-20 00:00")); before.Standing != domain.SeriesValueUnscheduled ||
		before.NextDue == nil || !before.NextDue.Equal(shanghai(t, "2026-12-01 00:00")) {
		t.Fatalf("止点之前 = %+v", before)
	}
	after := domain.AssessSeriesValue(rate, nil, shanghai(t, "2026-12-01 00:00"))
	if after.Standing != domain.SeriesValueOutOfPeriod || after.Current != nil || periodValue(after.Previous) != "12" ||
		after.LapsedAt == nil || !after.LapsedAt.Equal(shanghai(t, "2026-12-01 00:00")) || !after.NeedsNextPeriod(rate.Kind()) {
		t.Fatalf("止点之后 = %+v", after)
	}
}

// Covers: 提前登好、第一期还没开始的费率不催登；两期中间断档的照催。
func TestASeriesRegisteredAheadOfItsFirstPeriodAsksForNothing(t *testing.T) {
	ahead := seriesOf(t, domain.ReferenceSeriesFuelRate, periodSample{"2027-01-01 00:00", "", "12"})
	early := domain.AssessSeriesValue(ahead, nil, shanghai(t, "2026-12-21 00:00"))
	if early.Standing != domain.SeriesValueOutOfPeriod || early.Upcoming == nil || early.LapsedAt != nil || early.NeedsNextPeriod(ahead.Kind()) {
		t.Fatalf("第一期之前 = %+v", early)
	}
	broken := seriesOf(t, domain.ReferenceSeriesFuelRate,
		periodSample{"2026-11-01 00:00", "2026-12-01 00:00", "12"}, periodSample{"2027-01-01 00:00", "", "13"})
	if gap := domain.AssessSeriesValue(broken, nil, shanghai(t, "2026-12-21 00:00")); !gap.NeedsNextPeriod(broken.Kind()) {
		t.Fatalf("断档 = %+v", gap)
	}
}

// Covers: 按期公布的金额只在旺季有期次，窗外没有期次是正常的，不催登；登了周期才催。
func TestAPublishedAmountOutsideItsSeasonAsksForNothing(t *testing.T) {
	peak := seriesOf(t, domain.ReferenceSeriesPublishedAmount, periodSample{"2026-10-01 00:00", "2027-01-15 00:00", "1.5"})
	now := shanghai(t, "2027-02-01 00:00")
	quiet := domain.AssessSeriesValue(peak, nil, now)
	if quiet.Standing != domain.SeriesValueOutOfPeriod || quiet.NextDue != nil || quiet.NeedsNextPeriod(peak.Kind()) {
		t.Fatalf("旺季之后 = %+v", quiet)
	}
	quarterly := publicationSchedule(t, domain.PublicationQuarterly, 0, "Asia/Shanghai")
	if due := domain.AssessSeriesValue(peak, &quarterly, now); due.Standing != domain.SeriesValueOverdue || !due.NeedsNextPeriod(peak.Kind()) {
		t.Fatalf("登了每季 = %+v", due)
	}
}
