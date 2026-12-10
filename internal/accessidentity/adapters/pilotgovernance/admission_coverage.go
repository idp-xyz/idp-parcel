package pilotgovernance

import (
	"context"
	"errors"
	"fmt"
	"time"

	"go.idp.xyz/idp-parcel/internal/accessidentity"
	pgapplication "go.idp.xyz/idp-parcel/internal/pilotgovernance/application"
)

// BatchCoverage 是准入现状对治理区间只读口的最小依赖：一组坐标一次问完。pgapplication.AuthorityCoverage 满足它，判据与
// Coverage.Covers 同一份。
type BatchCoverage interface {
	CoversEach(ctx context.Context, coordinates []pgapplication.AuthorityCoordinates, at time.Time) ([]bool, error)
}

var _ BatchCoverage = (*pgapplication.AuthorityCoverage)(nil)

// AdmissionCoverageReport 实现 accessidentity.AdmissionCoverage：对 AdmissionRequirementCatalogue 上有写口问的每一对，按 AdmissionScope.Admits
// 的两步作答——先取本租户此刻生效的对照换出对象范围，再问治理登记册的生产权威区间——并把卡在哪一步分格交回。它与准入范围桥
// 读同一本对照、同一本区间，判据一致：现状说放行的，问这一对的写口就放行。
type AdmissionCoverageReport struct {
	ledger   accessidentity.AdmissionScopeMappingLedger
	coverage BatchCoverage
}

var _ accessidentity.AdmissionCoverage = (*AdmissionCoverageReport)(nil)

func NewAdmissionCoverageReport(ledger accessidentity.AdmissionScopeMappingLedger, coverage BatchCoverage) (*AdmissionCoverageReport, error) {
	if ledger == nil || coverage == nil {
		return nil, errors.New("access identity pilot governance: admission coverage needs a mapping ledger and an authority coverage")
	}
	return &AdmissionCoverageReport{ledger: ledger, coverage: coverage}, nil
}

// AdmissionCoverage 读一次对照册、一次区间册。同键两行同时生效记成对照冲突，不让整页答不出：准入判据对那一对答读不动，
// 其余各对照常作答。对照或区间读不动交回错误。
func (report *AdmissionCoverageReport) AdmissionCoverage(
	ctx context.Context,
	tenantID string,
	at time.Time,
) (accessidentity.AdmissionCoverageAnswer, error) {
	recorded, err := report.ledger.ListAdmissionScopeMappings(ctx, tenantID)
	if err != nil {
		return accessidentity.AdmissionCoverageAnswer{}, fmt.Errorf("access identity pilot governance: list admission scope mappings: %w", err)
	}
	byRequirement := make(map[accessidentity.AdmissionRequirement][]accessidentity.RecordedAdmissionScopeMapping)
	for _, row := range recorded {
		requirement := row.Mapping().Requirement()
		byRequirement[requirement] = append(byRequirement[requirement], row)
	}

	var standings []accessidentity.AdmissionStanding
	var asked []pgapplication.AuthorityCoordinates
	var askedAt []int
	for _, entry := range accessidentity.AdmissionRequirementCatalogue() {
		if !entry.Asked {
			continue
		}
		index := len(standings)
		standings = append(standings, accessidentity.AdmissionStanding{Family: entry.Family, Requirement: entry.Requirement})
		scope, found, err := accessidentity.ResolveAdmissionObjectScope(byRequirement[entry.Requirement], at)
		switch {
		case errors.Is(err, accessidentity.ErrConflictingAdmissionScopeMappings):
			standings[index].Kind = accessidentity.AdmissionMappingConflict
		case err != nil:
			return accessidentity.AdmissionCoverageAnswer{}, fmt.Errorf("access identity pilot governance: %w", err)
		case !found:
			standings[index].Kind = accessidentity.AdmissionNotMapped
		default:
			standings[index].ObjectScope = scope
			asked = append(asked, pgapplication.AuthorityCoordinates{
				ObjectScope: scope,
				Capability:  entry.Requirement.Capability,
				FactKind:    entry.Requirement.FactKind,
			})
			askedAt = append(askedAt, index)
		}
	}
	covered, err := report.coverage.CoversEach(ctx, asked, at)
	if err != nil {
		return accessidentity.AdmissionCoverageAnswer{}, fmt.Errorf("access identity pilot governance: %w", err)
	}
	for position, index := range askedAt {
		if covered[position] {
			standings[index].Kind = accessidentity.AdmissionAdmitted
		} else {
			standings[index].Kind = accessidentity.AdmissionNotCovered
		}
	}
	return accessidentity.AdmissionCoverageAnswer{Configured: true, Standings: standings}, nil
}
