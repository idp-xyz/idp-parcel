package postgres_test

import (
	"context"
	"errors"
	"slices"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	adapter "go.idp.xyz/idp-parcel/internal/customscompliance/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/customscompliance/ports"
)

// 辖区覆盖册的真库用例：一版一行不可覆盖、按键读回、某一刻生效的是起点不晚于那一刻的最新一版、上列时标出生效的那一版、
// 租户之间互不可见、写口无环境事务即拒。

var coverageEpoch = time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)

func coverageVersion(t *testing.T, jurisdiction string, from time.Time, countries ...string) domain.JurisdictionCoverage {
	t.Helper()
	coverage, err := domain.NewJurisdictionCoverage(
		viewValue(t, domain.NewRegulatoryJurisdictionReference, jurisdiction), from, countries, "SYN-BASIS-COVERAGE")
	if err != nil {
		t.Fatalf("构造覆盖：%v", err)
	}
	return coverage
}

func TestJurisdictionCoverageVersionsAreKeptAndTheLatestStartedOneIsInForce(t *testing.T) {
	fixture := newViewFixture(t)
	coverages, err := adapter.NewJurisdictionCoverages(fixture.db)
	if err != nil {
		t.Fatalf("构造辖区覆盖册：%v", err)
	}
	tenant := viewValue(t, domain.NewTenantID, "tenant-a")
	other := viewValue(t, domain.NewTenantID, "tenant-b")
	save := func(owner domain.TenantID, coverage domain.JurisdictionCoverage, registeredBy string) ports.CaseConfigurationSaveOutcome {
		t.Helper()
		outcome, err := register(t, fixture, func(ctx context.Context) (ports.CaseConfigurationSaveOutcome, error) {
			return coverages.RegisterJurisdictionCoverage(ctx, owner, coverage, registeredBy)
		})
		if err != nil {
			t.Fatalf("登记覆盖：%v", err)
		}
		return outcome
	}

	first := coverageVersion(t, "JURIS/UNION", coverageEpoch, "DE", "FR", "GB")
	second := coverageVersion(t, "JURIS/UNION", coverageEpoch.AddDate(0, 6, 0), "DE", "FR")
	future := coverageVersion(t, "JURIS/UNION", coverageEpoch.AddDate(5, 0, 0), "DE")
	if save(tenant, first, "SYN-ISSUER#SYN-OPERATOR-01") != ports.CaseConfigurationRegistered ||
		save(tenant, second, "") != ports.CaseConfigurationRegistered ||
		save(tenant, future, "") != ports.CaseConfigurationRegistered ||
		save(tenant, coverageVersion(t, "JURIS/SG", coverageEpoch, "SG"), "") != ports.CaseConfigurationRegistered ||
		save(other, coverageVersion(t, "JURIS/UNION", coverageEpoch, "IT"), "") != ports.CaseConfigurationRegistered {
		t.Fatal("首登各版应都是已登记")
	}
	// 同键再登不同名单改不动在册那一版。
	if got := save(tenant, coverageVersion(t, "JURIS/UNION", coverageEpoch, "DE"), ""); got != ports.CaseConfigurationAlreadyRegistered {
		t.Fatalf("同键再登 = %v，要已在册", got)
	}
	loaded, found, err := coverages.LoadJurisdictionCoverage(t.Context(), tenant, first.Jurisdiction(), coverageEpoch)
	if err != nil || !found || !loaded.SameContentAs(first) {
		t.Fatalf("按键读回：found=%v err=%v countries=%v", found, err, loaded.Countries())
	}
	if _, found, err := coverages.LoadJurisdictionCoverage(t.Context(), tenant, first.Jurisdiction(), coverageEpoch.Add(time.Hour)); err != nil || found {
		t.Fatalf("没登过的起点：found=%v err=%v", found, err)
	}

	at := coverageEpoch.AddDate(1, 0, 0)
	inForce, err := coverages.JurisdictionCoveragesInForce(t.Context(), tenant, at)
	if err != nil {
		t.Fatalf("问生效的覆盖：%v", err)
	}
	if len(inForce) != 2 || !slices.Equal(inForce["JURIS/UNION"].Countries(), []string{"DE", "FR"}) || !inForce["JURIS/SG"].Covers("SG") {
		t.Fatalf("此刻生效 = %v", inForce)
	}
	early, err := coverages.JurisdictionCoveragesInForce(t.Context(), tenant, coverageEpoch.AddDate(0, 1, 0))
	if err != nil || !early["JURIS/UNION"].Covers("GB") {
		t.Fatalf("第二版起点之前生效的是第一版：err=%v %v", err, early)
	}
	before, err := coverages.JurisdictionCoveragesInForce(t.Context(), tenant, coverageEpoch.AddDate(-1, 0, 0))
	if err != nil || len(before) != 0 {
		t.Fatalf("第一版起点之前没有生效的覆盖：err=%v %v", err, before)
	}

	listed, err := coverages.ListJurisdictionCoverages(t.Context(), tenant, at, 50)
	if err != nil {
		t.Fatalf("上列：%v", err)
	}
	var got []string
	for _, entry := range listed {
		line := entry.Coverage.Jurisdiction().String() + "@" + entry.Coverage.AppliesFrom().Format("2006-01") + "/" + entry.RegisteredBy
		if entry.InForce {
			line += "*"
		}
		got = append(got, line)
		if entry.RegisteredAt.IsZero() {
			t.Errorf("%s 没有登记时刻", line)
		}
	}
	want := []string{"JURIS/SG@2026-01/*", "JURIS/UNION@2031-01/", "JURIS/UNION@2026-07/*", "JURIS/UNION@2026-01/SYN-ISSUER#SYN-OPERATOR-01"}
	if !slices.Equal(got, want) {
		t.Fatalf("上列 = %v\n要 %v", got, want)
	}
	if limited, err := coverages.ListJurisdictionCoverages(t.Context(), tenant, at, 2); err != nil || len(limited) != 2 {
		t.Fatalf("限两行：len=%d err=%v", len(limited), err)
	}

	// 写口无环境事务即拒。
	if _, err := coverages.RegisterJurisdictionCoverage(t.Context(), tenant, coverageVersion(t, "JURIS/MY", coverageEpoch, "MY"), ""); err == nil {
		t.Fatal("没有环境事务的登记没有被拒")
	}
}

// PBC-08 行为面负向证据：辖区覆盖的写口在无事务上下文必须被 RequireExecutor 拒绝。
func TestJurisdictionCoverageWritesRefuseToRunOutsideATransaction(t *testing.T) {
	fixture := newViewFixture(t)
	coverages, err := adapter.NewJurisdictionCoverages(fixture.db)
	if err != nil {
		t.Fatalf("构造辖区覆盖册：%v", err)
	}
	tenant := viewValue(t, domain.NewTenantID, "tenant-a")
	coverage := coverageVersion(t, "JURIS/UNION", coverageEpoch, "DE")
	if _, err := coverages.RegisterJurisdictionCoverage(t.Context(), tenant, coverage, ""); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务登辖区覆盖应返回 ErrTransactionRequired，实得：%v", err)
	}
}
