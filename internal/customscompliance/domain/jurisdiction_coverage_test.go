package domain_test

import (
	"errors"
	"slices"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
)

var coverageFrom = time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)

func coverageJurisdiction(t *testing.T) domain.RegulatoryJurisdictionReference {
	t.Helper()
	jurisdiction, err := domain.NewRegulatoryJurisdictionReference("SYN-JUR-UNION")
	if err != nil {
		t.Fatalf("构造辖区：%v", err)
	}
	return jurisdiction
}

// 名单去重并按码升序落定，同一份名单只有一种写法；覆盖与否按码逐字比。
func TestJurisdictionCoverageKeepsOneSpellingOfItsCountryList(t *testing.T) {
	coverage, err := domain.NewJurisdictionCoverage(coverageJurisdiction(t), coverageFrom, []string{"FR", "DE", "FR", "AT"}, "SYN-BASIS-UNION")
	if err != nil {
		t.Fatalf("构造覆盖：%v", err)
	}
	if got := coverage.Countries(); !slices.Equal(got, []string{"AT", "DE", "FR"}) {
		t.Fatalf("名单 = %v，要去重升序", got)
	}
	if !coverage.Covers("DE") || coverage.Covers("GB") || coverage.Covers("de") {
		t.Fatalf("覆盖判错：DE=%v GB=%v de=%v", coverage.Covers("DE"), coverage.Covers("GB"), coverage.Covers("de"))
	}
	reordered, err := domain.NewJurisdictionCoverage(coverageJurisdiction(t), coverageFrom, []string{"AT", "DE", "FR"}, "SYN-BASIS-UNION")
	if err != nil || !coverage.SameContentAs(reordered) {
		t.Fatalf("同一份名单换个次序应是同内容：err=%v", err)
	}
	shrunk, err := domain.NewJurisdictionCoverage(coverageJurisdiction(t), coverageFrom, []string{"AT", "DE"}, "SYN-BASIS-UNION")
	if err != nil || coverage.SameContentAs(shrunk) {
		t.Fatalf("少一国不是同内容：err=%v", err)
	}
	// 交出去的名单是副本，改它动不了这一版。
	coverage.Countries()[0] = "ZZ"
	if !coverage.Covers("AT") {
		t.Fatal("改交出去的名单动到了这一版")
	}
}

// 缺格与目录之外的码各拒各的：前者是没说全，后者是写错了码；码不替登记方转大写。
func TestJurisdictionCoverageRefusesMissingPartsAndUnknownCountries(t *testing.T) {
	jurisdiction := coverageJurisdiction(t)
	for name, build := range map[string]func() (domain.JurisdictionCoverage, error){
		"没有辖区": func() (domain.JurisdictionCoverage, error) {
			return domain.NewJurisdictionCoverage(domain.RegulatoryJurisdictionReference{}, coverageFrom, []string{"DE"}, "SYN-BASIS")
		},
		"没有起点": func() (domain.JurisdictionCoverage, error) {
			return domain.NewJurisdictionCoverage(jurisdiction, time.Time{}, []string{"DE"}, "SYN-BASIS")
		},
		"空名单": func() (domain.JurisdictionCoverage, error) {
			return domain.NewJurisdictionCoverage(jurisdiction, coverageFrom, nil, "SYN-BASIS")
		},
		"空依据": func() (domain.JurisdictionCoverage, error) {
			return domain.NewJurisdictionCoverage(jurisdiction, coverageFrom, []string{"DE"}, "  ")
		},
	} {
		if _, err := build(); !errors.Is(err, domain.ErrJurisdictionCoverageIncomplete) {
			t.Errorf("%s：err = %v，要缺格", name, err)
		}
	}
	for _, code := range []string{"ZZ", "de", "DEU", ""} {
		if _, err := domain.NewJurisdictionCoverage(jurisdiction, coverageFrom, []string{"DE", code}, "SYN-BASIS"); !errors.Is(err, domain.ErrJurisdictionCoverageCountryUnknown) {
			t.Errorf("码 %q：err = %v，要目录之外", code, err)
		}
	}
}
