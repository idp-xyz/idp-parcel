package application_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/customscompliance/application"
	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/customscompliance/ports"
)

// coverageBook 是辖区覆盖册的内存替身：一版一格、不可覆盖，记下登记人。
type coverageBook struct {
	versions    map[string]domain.JurisdictionCoverage
	registrants map[string]string
	writeErr    error
	readErr     error
}

func newCoverageBook() *coverageBook {
	return &coverageBook{versions: map[string]domain.JurisdictionCoverage{}, registrants: map[string]string{}}
}

func coverageBookKey(tenant domain.TenantID, jurisdiction domain.RegulatoryJurisdictionReference, appliesFrom time.Time) string {
	return tenant.String() + "|" + jurisdiction.String() + "|" + appliesFrom.UTC().Format(time.RFC3339Nano)
}

func (book *coverageBook) RegisterJurisdictionCoverage(
	_ context.Context, tenant domain.TenantID, coverage domain.JurisdictionCoverage, registeredBy string,
) (ports.CaseConfigurationSaveOutcome, error) {
	if book.writeErr != nil {
		return ports.CaseConfigurationSaveOutcomeInvalid, book.writeErr
	}
	key := coverageBookKey(tenant, coverage.Jurisdiction(), coverage.AppliesFrom())
	if _, held := book.versions[key]; held {
		return ports.CaseConfigurationAlreadyRegistered, nil
	}
	book.versions[key] = coverage
	book.registrants[key] = registeredBy
	return ports.CaseConfigurationRegistered, nil
}

func (book *coverageBook) LoadJurisdictionCoverage(
	_ context.Context, tenant domain.TenantID, jurisdiction domain.RegulatoryJurisdictionReference, appliesFrom time.Time,
) (domain.JurisdictionCoverage, bool, error) {
	if book.readErr != nil {
		return domain.JurisdictionCoverage{}, false, book.readErr
	}
	coverage, found := book.versions[coverageBookKey(tenant, jurisdiction, appliesFrom)]
	return coverage, found, nil
}

var coverageAppliesFrom = time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)

func coverageCommand(t *testing.T, countries ...string) application.RegisterJurisdictionCoverageCommand {
	t.Helper()
	return application.RegisterJurisdictionCoverageCommand{
		TenantID:     mustValue(t, domain.NewTenantID, "SYN-TENANT-01"),
		Jurisdiction: mustValue(t, domain.NewRegulatoryJurisdictionReference, "SYN-JUR-UNION"),
		AppliesFrom:  coverageAppliesFrom,
		Countries:    countries,
		Basis:        "SYN-BASIS-UNION-TREATY",
		RegisteredBy: "SYN-ISSUER#SYN-OPERATOR-01",
	}
}

func coverageHandler(t *testing.T, book *coverageBook) *application.RegisterJurisdictionCoverageHandler {
	t.Helper()
	handler, err := application.NewRegisterJurisdictionCoverageHandler(application.RegisterJurisdictionCoverageDeps{Coverages: book, Versions: book})
	if err != nil {
		t.Fatalf("构造辖区覆盖登记编排：%v", err)
	}
	return handler
}

// 首登记下名单与登记人；同键同名单（换个次序也算）是重放；同键改名单是内容冲突，册上那一版不动；改名单走起点更晚的新版。
func TestJurisdictionCoverageRegistrationIsReplayedOrRefusedNeverReplaced(t *testing.T) {
	book := newCoverageBook()
	handler := coverageHandler(t, book)
	outcome := func(command application.RegisterJurisdictionCoverageCommand) application.CaseConfigurationOutcome {
		t.Helper()
		answer, err := handler.Handle(t.Context(), command)
		if err != nil {
			t.Fatalf("登记：%v", err)
		}
		return answer
	}

	first := coverageCommand(t, "FR", "DE", "AT")
	if got := outcome(first); got != application.ConfigurationRegistered {
		t.Fatalf("首登 = %v", got)
	}
	key := coverageBookKey(first.TenantID, first.Jurisdiction, first.AppliesFrom)
	if book.registrants[key] != "SYN-ISSUER#SYN-OPERATOR-01" {
		t.Fatalf("登记人 = %q", book.registrants[key])
	}
	if got := outcome(coverageCommand(t, "AT", "DE", "FR")); got != application.ConfigurationExisting {
		t.Fatalf("同名单换次序 = %v，要重放", got)
	}
	if got := outcome(coverageCommand(t, "AT", "DE")); got != application.ConfigurationContentConflict {
		t.Fatalf("同键少一国 = %v，要内容冲突", got)
	}
	if !book.versions[key].Covers("FR") {
		t.Fatal("内容冲突的那一次把册上的名单改了")
	}
	later := coverageCommand(t, "AT", "DE")
	later.AppliesFrom = coverageAppliesFrom.AddDate(1, 0, 0)
	if got := outcome(later); got != application.ConfigurationRegistered {
		t.Fatalf("起点更晚的新版 = %v", got)
	}
}

// 缺格与目录之外的码是这份登记不可受理，一笔不写；写不动、读不回是未决，不猜成登上了。
func TestJurisdictionCoverageRegistrationSeparatesNotAcceptedFromUndecided(t *testing.T) {
	book := newCoverageBook()
	handler := coverageHandler(t, book)
	for name, command := range map[string]application.RegisterJurisdictionCoverageCommand{
		"空名单":   coverageCommand(t),
		"目录外的码": coverageCommand(t, "DE", "ZZ"),
		"没有起点": func() application.RegisterJurisdictionCoverageCommand {
			command := coverageCommand(t, "DE")
			command.AppliesFrom = time.Time{}
			return command
		}(),
		"没有租户": func() application.RegisterJurisdictionCoverageCommand {
			command := coverageCommand(t, "DE")
			command.TenantID = domain.TenantID{}
			return command
		}(),
	} {
		if got, err := handler.Handle(t.Context(), command); err != nil || got != application.ConfigurationNotAccepted {
			t.Errorf("%s：outcome=%v err=%v，要不可受理", name, got, err)
		}
	}
	if len(book.versions) != 0 {
		t.Fatalf("不可受理的登记写进了册：%d 版", len(book.versions))
	}

	failure := errors.New("SYN-DEPENDENCY-DOWN")
	if got, _ := coverageHandler(t, &coverageBook{versions: map[string]domain.JurisdictionCoverage{}, registrants: map[string]string{}, writeErr: failure}).
		Handle(t.Context(), coverageCommand(t, "DE")); got != application.ConfigurationUndecided {
		t.Fatalf("写不动 = %v，要未决", got)
	}
	held := newCoverageBook()
	if _, err := coverageHandler(t, held).Handle(t.Context(), coverageCommand(t, "DE")); err != nil {
		t.Fatalf("先登一版：%v", err)
	}
	held.readErr = failure
	if got, _ := coverageHandler(t, held).Handle(t.Context(), coverageCommand(t, "DE")); got != application.ConfigurationUndecided {
		t.Fatalf("读不回 = %v，要未决", got)
	}
	if _, err := application.NewRegisterJurisdictionCoverageHandler(application.RegisterJurisdictionCoverageDeps{}); !errors.Is(err, application.ErrNilDependency) {
		t.Fatalf("缺依赖：err = %v", err)
	}
}
