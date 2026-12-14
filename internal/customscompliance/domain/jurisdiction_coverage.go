package domain

import (
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/platform/refdata"
)

var (
	// ErrJurisdictionCoverageIncomplete 表示一版辖区覆盖缺了必给的一格：辖区、生效起点、国家名单或依据。
	ErrJurisdictionCoverageIncomplete = errors.New("customs compliance: jurisdiction coverage is incomplete")
	// ErrJurisdictionCoverageCountryUnknown 表示名单里有一个码不在产品的国家 / 地区目录里，或写法不是两位大写字母。
	ErrJurisdictionCoverageCountryUnknown = errors.New("customs compliance: jurisdiction coverage names a country outside the catalogue")
)

// JurisdictionCoverage 是辖区覆盖的一版：一个监管辖区自某个法定起点起覆盖哪些国家 / 地区。
//
// 建案要求规则按辖区立键，包裹只带寄收两国；这一版把两者对上——登了覆盖的辖区，它的规则只对覆盖到的国家作待建清关单的
// 候选。它只收窄候选：建案仍由人定，可以对着覆盖之外的国家建（海外属地、过渡期安排这类名单说不全的情形）。
//
// 名单只要求在产品的国家 / 地区目录里，不要求租户启用着：覆盖是这个辖区的事实，不是租户做哪国生意。
type JurisdictionCoverage struct {
	jurisdiction RegulatoryJurisdictionReference
	appliesFrom  time.Time
	countries    []string
	basis        string
}

// NewJurisdictionCoverage 收下一版覆盖。名单去重并按码升序排好，同一份名单只有一种写法；码不转大写、不去空白——静默改写会让
// 登进去的与登记方写的不是同一串字。
func NewJurisdictionCoverage(
	jurisdiction RegulatoryJurisdictionReference,
	appliesFrom time.Time,
	countries []string,
	basis string,
) (JurisdictionCoverage, error) {
	if jurisdiction.String() == "" || appliesFrom.IsZero() || len(countries) == 0 || strings.TrimSpace(basis) == "" {
		return JurisdictionCoverage{}, ErrJurisdictionCoverageIncomplete
	}
	listed := slices.Clone(countries)
	slices.Sort(listed)
	listed = slices.Compact(listed)
	for _, code := range listed {
		if _, found := refdata.Country(code); !found {
			return JurisdictionCoverage{}, fmt.Errorf("%w: %q", ErrJurisdictionCoverageCountryUnknown, code)
		}
	}
	return JurisdictionCoverage{jurisdiction: jurisdiction, appliesFrom: appliesFrom.UTC(), countries: listed, basis: basis}, nil
}

func (coverage JurisdictionCoverage) Jurisdiction() RegulatoryJurisdictionReference {
	return coverage.jurisdiction
}

func (coverage JurisdictionCoverage) AppliesFrom() time.Time { return coverage.appliesFrom }

// Countries 交回名单的一份副本，按码升序。
func (coverage JurisdictionCoverage) Countries() []string { return slices.Clone(coverage.countries) }

func (coverage JurisdictionCoverage) Basis() string { return coverage.basis }

// Covers 说这一版覆盖不覆盖某个国家 / 地区。
func (coverage JurisdictionCoverage) Covers(country string) bool {
	_, found := slices.BinarySearch(coverage.countries, country)
	return found
}

// SameContentAs 说两版的名单与依据是否逐字相同。同键重登时据此分重放与内容冲突。
func (coverage JurisdictionCoverage) SameContentAs(other JurisdictionCoverage) bool {
	return coverage.basis == other.basis && slices.Equal(coverage.countries, other.countries)
}
