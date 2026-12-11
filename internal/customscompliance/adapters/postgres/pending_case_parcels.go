package postgres

import (
	"context"
	"fmt"
	"strings"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/customscompliance/ports"
)

var _ ports.RequiredCaseRuleView = (*CaseRequirementView)(nil)

// ListRequiredCaseRules 列租户答要建案的全部建案要求规则（ports.RequiredCaseRuleView），按方向、辖区、程序排定，同一组规则每次
// 列出来同一个次序。
func (view *CaseRequirementView) ListRequiredCaseRules(ctx context.Context, tenant domain.TenantID) ([]ports.CaseRequirementRuleEntry, error) {
	if strings.TrimSpace(tenant.String()) == "" {
		return nil, fmt.Errorf("list required case rules: the tenant is blank")
	}
	querier, err := view.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("list required case rules: %w", err)
	}
	rows, err := querier.Query(ctx,
		`SELECT jurisdiction_ref, direction, procedure_ref, basis
		   FROM customs_compliance.case_requirement_rule
		  WHERE tenant_id = $1 AND required
		  ORDER BY direction, jurisdiction_ref, procedure_ref`,
		tenant.String())
	if err != nil {
		return nil, fmt.Errorf("list required case rules: %w", err)
	}
	defer rows.Close()
	var entries []ports.CaseRequirementRuleEntry
	for rows.Next() {
		var jurisdictionText, directionText, procedureText, basis string
		if err := rows.Scan(&jurisdictionText, &directionText, &procedureText, &basis); err != nil {
			return nil, fmt.Errorf("list required case rules: %w", err)
		}
		jurisdiction, err := domain.NewRegulatoryJurisdictionReference(jurisdictionText)
		if err != nil {
			return nil, fmt.Errorf("list required case rules: %w", err)
		}
		direction, err := manifestDirectionFrom(directionText)
		if err != nil {
			return nil, fmt.Errorf("list required case rules: %w", err)
		}
		procedure, err := domain.NewCustomsProcedureReference(procedureText)
		if err != nil {
			return nil, fmt.Errorf("list required case rules: %w", err)
		}
		entries = append(entries, ports.CaseRequirementRuleEntry{
			Jurisdiction: jurisdiction,
			Direction:    direction,
			Procedure:    procedure,
			Judgment:     ports.CaseRequirementJudgment{Required: true, Basis: basis},
		})
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list required case rules: %w", err)
	}
	return entries, nil
}

// ParcelCaseDirections 实现 ports.ParcelCaseDirectionView：从案件册的包裹关联里读一批包裹各在哪些方向上已有案件。关了案的案件
// 照样算——那个方向的清关单已经建过，不再待建。
type ParcelCaseDirections struct {
	db *bentopg.DB
}

func NewParcelCaseDirections(db *bentopg.DB) (*ParcelCaseDirections, error) {
	if db == nil {
		return nil, fmt.Errorf("customs compliance postgres: db is nil")
	}
	return &ParcelCaseDirections{db: db}, nil
}

var _ ports.ParcelCaseDirectionView = (*ParcelCaseDirections)(nil)

func (view *ParcelCaseDirections) CaseDirectionsOfParcels(
	ctx context.Context,
	tenant domain.TenantID,
	parcels []string,
) (map[string][]domain.ManifestDirection, error) {
	if strings.TrimSpace(tenant.String()) == "" {
		return nil, fmt.Errorf("case directions of parcels: the tenant is blank")
	}
	directions := map[string][]domain.ManifestDirection{}
	if len(parcels) == 0 {
		return directions, nil
	}
	querier, err := view.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("case directions of parcels: %w", err)
	}
	rows, err := querier.Query(ctx,
		`SELECT DISTINCT member->>'parcel', c.direction
		   FROM customs_compliance.customs_case c
		  CROSS JOIN LATERAL jsonb_array_elements(c.parcels) AS member
		  WHERE c.tenant_id = $1
		    AND member->>'parcel' = ANY($2::text[])
		  ORDER BY 1, 2`,
		tenant.String(), parcels)
	if err != nil {
		return nil, fmt.Errorf("case directions of parcels: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var parcel, directionText string
		if err := rows.Scan(&parcel, &directionText); err != nil {
			return nil, fmt.Errorf("case directions of parcels: %w", err)
		}
		direction, err := manifestDirectionFrom(directionText)
		if err != nil {
			return nil, fmt.Errorf("case directions of parcels: %w", err)
		}
		directions[parcel] = append(directions[parcel], direction)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("case directions of parcels: %w", err)
	}
	return directions, nil
}
