package postgres_test

import (
	"context"
	"errors"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	adapter "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
	"go.idp.xyz/idp-parcel/internal/platform/migrate"
	"go.idp.xyz/idp-parcel/internal/platform/pgtest"
)

// 本文件对真实 PostgreSQL 证公布周期册（按序列排版次、同一份是重放、没登过的序列不收），以及覆盖读口把在用数值与该登没登
// 说出来、目录说出之后登过哪一版。夹具全部为 SYN 合成序列。

func TestPublicationScheduleAppendsARevisionAndTheCoverageReadsTheLatest(t *testing.T) {
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatal(err)
	}
	construct := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	versions, err := adapter.NewReferenceSeriesVersions(db)
	construct(err)
	reviews, err := adapter.NewReferenceSeriesReviews(db)
	construct(err)
	coverage, err := adapter.NewReferenceSeriesCoverage(db)
	construct(err)
	catalogue, err := adapter.NewOperationsCatalogue(db)
	construct(err)
	schedules, err := adapter.NewSeriesPublicationSchedules(db)
	construct(err)
	transactor, ctx := db.Transactor(), t.Context()
	tenant := evaluationValue(t, domain.NewTenantID, "tenant-a")
	const seriesID = "SYN-PRC-FUEL-SCHEDULED"

	save := func(seriesID string, cadence domain.PublicationCadence, grace int) ports.SeriesPublicationScheduleSaveOutcome {
		t.Helper()
		schedule, err := domain.NewSeriesPublicationSchedule(cadence, grace, "Asia/Shanghai")
		construct(err)
		var outcome ports.SeriesPublicationScheduleSaveOutcome
		construct(transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
			outcome, err = schedules.SaveSeriesPublicationSchedule(txCtx, ports.SeriesPublicationScheduleRegistration{
				Tenant: tenant, SeriesID: seriesID, Kind: domain.ReferenceSeriesFuelRate,
				Schedule: schedule, RegisteredBy: "SYN-PRC-SERIES-REGISTRAR", RegisteredAt: reviewAtOne,
			})
			return err
		}))
		return outcome
	}
	if outcome := save(seriesID, domain.PublicationWeekly, 0); outcome != ports.SeriesPublicationScheduleSeriesUnknown {
		t.Fatalf("没登过的序列 = %s", outcome)
	}

	first := fuelRegistration(t, "tenant-a", seriesID, "v1",
		registerPeriod(t, registerWeekOne, registerWeekTwo, "22", "SYN-EVIDENCE/1"),
		registerPeriod(t, registerWeekTwo, time.Time{}, "24", "SYN-EVIDENCE/2"))
	registerSeries(t, versions, transactor, ctx, first)
	recordReview(t, reviews, transactor, ctx,
		seriesReview(t, first, "SYN-PRC-SERIES-REVIEWER", reviewAtOne, domain.SeriesReviewApproved))

	for step, want := range []struct {
		cadence domain.PublicationCadence
		grace   int
		outcome ports.SeriesPublicationScheduleSaveOutcome
	}{
		{domain.PublicationMonthly, 0, ports.SeriesPublicationScheduleRegistered},
		{domain.PublicationMonthly, 0, ports.SeriesPublicationScheduleReplayed},
		{domain.PublicationWeekly, 1, ports.SeriesPublicationScheduleRegistered},
	} {
		if outcome := save(seriesID, want.cadence, want.grace); outcome != want.outcome {
			t.Fatalf("第 %d 次登 = %s，想要 %s", step, outcome, want.outcome)
		}
	}

	read := func(at time.Time) ports.ReferenceSeriesCoverageRow {
		t.Helper()
		rows, err := rowsOf(coverage.ListReferenceSeriesCoverage(ctx, tenant, at, 10, firstPage(t, ports.ReferenceSeriesCoveragePages)))
		construct(err)
		return coverageOf(t, rows, seriesID)
	}
	// 末期从 8 月 10 日起、每周一期、宽限一天：8 月 17 日该登，18 日零点（上海）起算漏登。
	overdue := read(reviewAtTwo)
	if overdue.Schedule == nil || overdue.Schedule.Cadence != "WEEKLY" || overdue.Schedule.GraceDays != 1 || overdue.Schedule.TimeZone != "Asia/Shanghai" {
		t.Fatalf("公布周期 = %+v，想要最新一版", overdue.Schedule)
	}
	if overdue.Standing != domain.SeriesValueOverdue.String() || !overdue.NeedsRegistration ||
		overdue.NeedsRegistrationSince == nil || !overdue.NeedsRegistrationSince.Equal(time.Date(2026, 8, 17, 16, 0, 0, 0, time.UTC)) {
		t.Fatalf("漏登 = %s %v 自 %v", overdue.Standing, overdue.NeedsRegistration, overdue.NeedsRegistrationSince)
	}
	if overdue.CurrentPeriod == nil || overdue.CurrentPeriod.Value != "24" || overdue.PreviousPeriod == nil || overdue.PreviousPeriod.Value != "22" {
		t.Fatalf("在用的那一期 = %+v，前一期 = %+v", overdue.CurrentPeriod, overdue.PreviousPeriod)
	}

	// 新一期登了、还没复核：欠的是复核，不再催登。
	registerSeries(t, versions, transactor, ctx, fuelRegistration(t, "tenant-a", seriesID, "v2",
		registerPeriod(t, registerWeekOne, registerWeekTwo, "22", "SYN-EVIDENCE/1"),
		registerPeriod(t, registerWeekTwo, registerWeekThree, "24", "SYN-EVIDENCE/2"),
		registerPeriod(t, registerWeekThree, time.Time{}, "25", "SYN-EVIDENCE/3")))
	if waiting := read(reviewAtTwo); waiting.NeedsRegistration || waiting.UnreviewedVersionCount != 1 || waiting.Standing != domain.SeriesValueOverdue.String() {
		t.Fatalf("登了等复核 = 该登 %v、待复核 %d、%s", waiting.NeedsRegistration, waiting.UnreviewedVersionCount, waiting.Standing)
	}

	listed, err := rowsOf(catalogue.ListReferenceSeries(ctx, tenant, 10, firstPage(t, ports.ReferenceSeriesPages)))
	construct(err)
	later := map[string][2]string{}
	for _, row := range listed {
		later[row.SeriesVersion] = [2]string{row.LaterVersion, row.LaterApprovedVersion}
	}
	if later["v1"] != [2]string{"v2", ""} || later["v2"] != [2]string{"", ""} {
		t.Fatalf("之后登过的版本 = %v", later)
	}
}

// 周期册追加版次要先读后写，不在事务里就锁不住那一次比对，所以没有事务直接拒。
func TestPublicationScheduleSaveRequiresATransaction(t *testing.T) {
	db, err := bentopg.NewDB(pgtest.Pool(t), bentopg.WithSchema(migrate.SchemaBento))
	if err != nil {
		t.Fatal(err)
	}
	schedules, err := adapter.NewSeriesPublicationSchedules(db)
	if err != nil {
		t.Fatal(err)
	}
	schedule, err := domain.NewSeriesPublicationSchedule(domain.PublicationWeekly, 0, "Asia/Shanghai")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := schedules.SaveSeriesPublicationSchedule(t.Context(), ports.SeriesPublicationScheduleRegistration{
		Tenant: evaluationValue(t, domain.NewTenantID, "tenant-a"), SeriesID: "SYN-PRC-FUEL-NOTX", Kind: domain.ReferenceSeriesFuelRate,
		Schedule: schedule, RegisteredBy: "SYN-PRC-SERIES-REGISTRAR", RegisteredAt: reviewAtOne,
	}); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Fatalf("没有事务也收了：%v", err)
	}
}
