package domain

import (
	"errors"
	"fmt"
	"time"
)

// 公布周期立不住的三种情形各自可辨：登记口要点名是哪一格。
var (
	ErrInvalidPublicationCadence  = errors.New("parcel pricing: invalid series publication cadence")
	ErrInvalidPublicationGrace    = errors.New("parcel pricing: invalid series publication grace days")
	ErrInvalidPublicationTimeZone = errors.New("parcel pricing: invalid series publication time zone")
)

// maxPublicationGraceDays 是宽限天数的上限：再长就等于不提醒，那应当登成不定期。
const maxPublicationGraceDays = 31

// PublicationCadence 是来源多久公布一次（封闭集）。
type PublicationCadence string

const (
	// PublicationWorkday：周一至周五每天一期。法定节假日不在这里判——各国各年不同，用宽限天数兜住。
	PublicationWorkday   PublicationCadence = "WORKDAY"
	PublicationDaily     PublicationCadence = "DAILY"
	PublicationWeekly    PublicationCadence = "WEEKLY"
	PublicationMonthly   PublicationCadence = "MONTHLY"
	PublicationQuarterly PublicationCadence = "QUARTERLY"
	// PublicationIrregular：来源想起来才公布，没有「该登下一期」的那一天。登它是说过这句话，与没登不是一回事。
	PublicationIrregular PublicationCadence = "IRREGULAR"
)

func (cadence PublicationCadence) valid() bool {
	switch cadence {
	case PublicationWorkday, PublicationDaily, PublicationWeekly, PublicationMonthly, PublicationQuarterly, PublicationIrregular:
		return true
	default:
		return false
	}
}

func (cadence PublicationCadence) String() string { return string(cadence) }

// SeriesPublicationSchedule 是一条参考序列的公布周期。它只供提醒：评价取数不看它，过期没登的序列照旧按最后一期取值。
type SeriesPublicationSchedule struct {
	cadence   PublicationCadence
	graceDays int
	zone      *time.Location
}

func NewSeriesPublicationSchedule(cadence PublicationCadence, graceDays int, timeZone string) (SeriesPublicationSchedule, error) {
	if !cadence.valid() {
		return SeriesPublicationSchedule{}, fmt.Errorf("%w: %q", ErrInvalidPublicationCadence, cadence)
	}
	if graceDays < 0 || graceDays > maxPublicationGraceDays || (cadence == PublicationIrregular && graceDays != 0) {
		return SeriesPublicationSchedule{}, fmt.Errorf("%w: %d", ErrInvalidPublicationGrace, graceDays)
	}
	// LoadLocation 把空串认成 UTC、把 Local 认成服务器所在区，两者都不是人登记的那个时区。
	if !trimmed(timeZone) || timeZone == "Local" {
		return SeriesPublicationSchedule{}, fmt.Errorf("%w: %q", ErrInvalidPublicationTimeZone, timeZone)
	}
	zone, err := time.LoadLocation(timeZone)
	if err != nil {
		return SeriesPublicationSchedule{}, fmt.Errorf("%w: %q", ErrInvalidPublicationTimeZone, timeZone)
	}
	return SeriesPublicationSchedule{cadence: cadence, graceDays: graceDays, zone: zone}, nil
}

func (schedule SeriesPublicationSchedule) Cadence() PublicationCadence { return schedule.cadence }
func (schedule SeriesPublicationSchedule) GraceDays() int              { return schedule.graceDays }
func (schedule SeriesPublicationSchedule) TimeZone() string            { return schedule.zone.String() }

// NextDue 是起于 start 的那一期之后，下一期该从哪一刻起：按登记时区的日历往后推一个周期，取那天零点。按日历日而不是按时长推，
// 夏令时切换与大小月才不会把「每月 1 日」推歪；起点当天的钟点也不带过去——来源说的是哪天起，不是几点起。不定期没有答案。
func (schedule SeriesPublicationSchedule) NextDue(start time.Time) (time.Time, bool) {
	year, month, day := start.In(schedule.zone).Date()
	switch schedule.cadence {
	case PublicationDaily:
		day++
	case PublicationWorkday:
		for day++; isWeekend(time.Date(year, month, day, 0, 0, 0, 0, time.UTC)); {
			day++
		}
	case PublicationWeekly:
		day += 7
	case PublicationMonthly:
		year, month, day = monthsLater(year, month, day, 1)
	case PublicationQuarterly:
		year, month, day = monthsLater(year, month, day, 3)
	default:
		return time.Time{}, false
	}
	return time.Date(year, month, day, 0, 0, 0, 0, schedule.zone).UTC(), true
}

// overdueAt 是下一期该在 due 却一直没登时，从哪一刻起算漏登：过了宽限天数那天的零点。
func (schedule SeriesPublicationSchedule) overdueAt(due time.Time) time.Time {
	year, month, day := due.In(schedule.zone).Date()
	return time.Date(year, month, day+schedule.graceDays, 0, 0, 0, 0, schedule.zone).UTC()
}

func isWeekend(date time.Time) bool {
	return date.Weekday() == time.Saturday || date.Weekday() == time.Sunday
}

// monthsLater 往后推整月，目标月没有这一天时落在月末：1 月 31 日的下一个月是 2 月 28 日，不是 3 月 3 日。
func monthsLater(year int, month time.Month, day, months int) (int, time.Month, int) {
	first := time.Date(year, month+time.Month(months), 1, 0, 0, 0, 0, time.UTC)
	last := time.Date(first.Year(), first.Month()+1, 0, 0, 0, 0, 0, time.UTC).Day()
	return first.Year(), first.Month(), min(day, last)
}

// SeriesValueStanding 是一条序列的在用版本对某一刻够不够用（封闭集）。
type SeriesValueStanding string

const (
	// SeriesValueNotInForce：没有在用版本，没登过或还没复核通过。
	SeriesValueNotInForce SeriesValueStanding = "NOT_IN_FORCE"
	// SeriesValueOutOfPeriod：有在用版本，但它没有一期管着这一刻。费率序列到这里就算不出钱；按期公布的金额只在旺季里有期次，
	// 窗外没有期次是正常的，由价卡说窗外怎么办。
	SeriesValueOutOfPeriod SeriesValueStanding = "OUT_OF_PERIOD"
	// SeriesValueOverdue：这一刻有数值可用，但按公布周期新一期早该登了，用的是旧数值。
	SeriesValueOverdue SeriesValueStanding = "OVERDUE"
	// SeriesValueCurrent：这一刻有数值可用，按公布周期也还没到登下一期的时候。
	SeriesValueCurrent SeriesValueStanding = "CURRENT"
	// SeriesValueUnscheduled：这一刻有数值可用，但没登公布周期，看不出是不是旧的。
	SeriesValueUnscheduled SeriesValueStanding = "UNSCHEDULED"
)

func (standing SeriesValueStanding) String() string { return string(standing) }

// SeriesValueAssessment 是在用版本对某一刻的判读：管着这一刻的那一期、它的前一期与后一期、下一期该在哪天、够不够用。
// 三期与两个时刻都可能没有，nil 即没有。
type SeriesValueAssessment struct {
	Standing SeriesValueStanding
	Current  *SeriesPeriodValue
	Previous *SeriesPeriodValue
	Upcoming *SeriesPeriodValue
	// NextDue 是下一期该从哪一刻起。
	NextDue *time.Time
	// LapsedAt 是从哪一刻起不够用：OVERDUE 是过了宽限的那一刻，OUT_OF_PERIOD 是上一期结束的那一刻。
	LapsedAt *time.Time
}

// AssessSeriesValue 判一条序列的在用版本对 at 这一刻够不够用。schedule 为 nil 即没登公布周期。
func AssessSeriesValue(inForce ReferenceSeriesRegistration, schedule *SeriesPublicationSchedule, at time.Time) SeriesValueAssessment {
	var assessment SeriesValueAssessment
	moment := at.UTC()
	for index := range inForce.periods {
		period := inForce.periods[index]
		switch {
		case period.covers(moment):
			assessment.Current = &period
		case moment.Before(period.startsAt):
			if assessment.Upcoming == nil {
				assessment.Upcoming = &period
			}
		default:
			assessment.Previous = &period
		}
	}
	last := inForce.periods[len(inForce.periods)-1]
	if schedule != nil {
		if due, regular := schedule.NextDue(last.startsAt); regular {
			assessment.NextDue = &due
		}
	}
	// 末期自己有止点时，数值到那一刻就断了，下一期最晚从那里接上。按期公布的金额例外：旺季结束就是结束，没有下一期要接。
	if end, bounded := last.EndsAt(); bounded && !inForce.kind.carriesAmount() &&
		(assessment.NextDue == nil || end.Before(*assessment.NextDue)) {
		assessment.NextDue = &end
	}

	var overdueAt *time.Time
	if schedule != nil && assessment.NextDue != nil && schedule.cadence != PublicationIrregular {
		if lapsed := schedule.overdueAt(*assessment.NextDue); !moment.Before(lapsed) {
			overdueAt = &lapsed
		}
	}
	switch {
	case assessment.Current == nil && (overdueAt == nil || !inForce.kind.carriesAmount()):
		assessment.Standing = SeriesValueOutOfPeriod
		if assessment.Previous != nil {
			end := assessment.Previous.endsAt
			assessment.LapsedAt = &end
		}
	case overdueAt != nil:
		assessment.Standing = SeriesValueOverdue
		assessment.LapsedAt = overdueAt
	case schedule == nil:
		assessment.Standing = SeriesValueUnscheduled
	default:
		assessment.Standing = SeriesValueCurrent
	}
	return assessment
}

// NeedsNextPeriod 说这份判读是不是要人去登新一期：漏登了，或费率序列的数值已经断了。提前登好、第一期还没开始的不算：该登的已经登了。
func (assessment SeriesValueAssessment) NeedsNextPeriod(kind ReferenceSeriesKind) bool {
	switch assessment.Standing {
	case SeriesValueOverdue:
		return true
	case SeriesValueOutOfPeriod:
		return !kind.carriesAmount() && assessment.Previous != nil
	default:
		return false
	}
}
