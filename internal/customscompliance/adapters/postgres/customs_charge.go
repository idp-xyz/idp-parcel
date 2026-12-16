package postgres

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/customscompliance/ports"
)

// CustomsCharges 存取报关收费发生项的各版，实现 ports.CustomsChargeRegister 与只读的 ports.CustomsChargeView。发生项只追加；
// 最近一次判断是答复，一个单元一行、重判即改写。
type CustomsCharges struct {
	db *bentopg.DB
}

func NewCustomsCharges(db *bentopg.DB) (*CustomsCharges, error) {
	if db == nil {
		return nil, fmt.Errorf("customs compliance postgres: db is nil")
	}
	return &CustomsCharges{db: db}, nil
}

var (
	_ ports.CustomsChargeRegister = (*CustomsCharges)(nil)
	_ ports.CustomsChargeView     = (*CustomsCharges)(nil)

	_ ports.CustomsChargesCarryingParcel = (*CustomsCharges)(nil)
)

const customsChargeSelect = `
SELECT occurrence.occurrence_ref, occurrence.validity_version, occurrence.scope_ref, occurrence.fact_basis, occurrence.occurred_at,
       occurrence.quantity_form, occurrence.legal_entity_ref, occurrence.provider_ref, occurrence.agreement_ref,
       occurrence.corrects_version, occurrence.revision_kind, occurrence.revision_basis, occurrence.revised_at,
       ARRAY(SELECT member.object_ref
               FROM customs_compliance.customs_charge_occurrence_member AS member
              WHERE member.tenant_id = occurrence.tenant_id
                AND member.occurrence_ref = occurrence.occurrence_ref
                AND member.validity_version = occurrence.validity_version
              ORDER BY member.object_ref)
  FROM customs_compliance.customs_charge_occurrence AS occurrence
 WHERE occurrence.tenant_id = $1`

// customsChargeIsHead 拼进以 occurrence 为别名的查询：没有后继回指的那一版是链头。
const customsChargeIsHead = `
   AND NOT EXISTS (SELECT 1 FROM customs_compliance.customs_charge_occurrence AS later
                    WHERE later.tenant_id = occurrence.tenant_id
                      AND later.occurrence_ref = occurrence.occurrence_ref
                      AND later.corrects_version = occurrence.validity_version)`

func (register *CustomsCharges) ListCustomsChargeHeads(
	ctx context.Context, tenant domain.TenantID, unit domain.DeclarationUnitID,
) ([]domain.CustomsChargeOccurrence, error) {
	return register.list(ctx, "list customs charge heads", tenant, customsChargeSelect+`
   AND occurrence.scope_ref = $2`+customsChargeIsHead+`
 ORDER BY occurrence.occurrence_ref`, tenant.String(), unit.String())
}

func (register *CustomsCharges) FindCustomsCharge(
	ctx context.Context, key ports.CustomsChargeKey,
) (domain.CustomsChargeOccurrence, bool, error) {
	found, err := register.list(ctx, "find customs charge", key.TenantID,
		customsChargeSelect+` AND occurrence.occurrence_ref = $2 AND occurrence.validity_version = $3`,
		key.TenantID.String(), key.Reference.String(), key.Version.String())
	if err != nil || len(found) == 0 {
		return domain.CustomsChargeOccurrence{}, false, err
	}
	return found[0], true, nil
}

func (register *CustomsCharges) ListCustomsChargesCarrying(
	ctx context.Context, tenant domain.TenantID, parcel domain.DeclaredParcelReference,
) ([]ports.CustomsChargeKey, error) {
	occurrences, err := register.list(ctx, "list customs charges carrying a parcel", tenant, customsChargeSelect+`
   AND occurrence.revision_kind IS DISTINCT FROM $3
   AND EXISTS (SELECT 1 FROM customs_compliance.customs_charge_occurrence_member AS carried
                WHERE carried.tenant_id = occurrence.tenant_id
                  AND carried.occurrence_ref = occurrence.occurrence_ref
                  AND carried.validity_version = occurrence.validity_version
                  AND carried.object_ref = $2)`+customsChargeIsHead+`
 ORDER BY occurrence.occurrence_ref`, tenant.String(), parcel.String(), domain.CustomsChargeInvalidated.String())
	if err != nil {
		return nil, err
	}
	keys := make([]ports.CustomsChargeKey, 0, len(occurrences))
	for _, occurrence := range occurrences {
		keys = append(keys, ports.CustomsChargeKey{TenantID: tenant, Reference: occurrence.Reference(), Version: occurrence.Version()})
	}
	return keys, nil
}

func (register *CustomsCharges) list(
	ctx context.Context, verb string, tenant domain.TenantID, sql string, args ...any,
) ([]domain.CustomsChargeOccurrence, error) {
	querier, err := register.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", verb, err)
	}
	rows, err := querier.Query(ctx, sql, args...)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", verb, err)
	}
	defer rows.Close()
	var occurrences []domain.CustomsChargeOccurrence
	for rows.Next() {
		occurrence, err := scanCustomsCharge(rows, tenant)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", verb, err)
		}
		occurrences = append(occurrences, occurrence)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("%s: %w", verb, err)
	}
	return occurrences, nil
}

// scanCustomsCharge 读回一行，经 domain.RebuildCustomsCharge 整门重验。
func scanCustomsCharge(rows pgx.Rows, tenant domain.TenantID) (domain.CustomsChargeOccurrence, error) {
	none := domain.CustomsChargeOccurrence{}
	var (
		referenceText, versionText, unitText, formWord string
		corrects, revisionKind, revisionBasis          *string
		revisedAt                                      *time.Time
		members                                        []string
		spec                                           = domain.CustomsChargeSpec{TenantID: tenant}
	)
	if err := rows.Scan(&referenceText, &versionText, &unitText, &spec.Release, &spec.OccurredAt, &formWord, &spec.LegalEntity,
		&spec.Supplier, &spec.Agreement, &corrects, &revisionKind, &revisionBasis, &revisedAt, &members); err != nil {
		return none, err
	}
	reference, err := domain.NewCustomsChargeReference(referenceText)
	if err != nil {
		return none, err
	}
	version, err := domain.NewCustomsChargeVersion(versionText)
	if err != nil {
		return none, err
	}
	if spec.Unit, err = domain.NewDeclarationUnitID(unitText); err != nil {
		return none, err
	}
	spec.Form, _ = domain.CustomsChargeFormNamed(formWord)
	for _, member := range members {
		parcel, err := domain.NewDeclaredParcelReference(member)
		if err != nil {
			return none, err
		}
		spec.Members = append(spec.Members, parcel)
	}
	var revision domain.CustomsChargeRevision
	if corrects != nil && revisionKind != nil && revisionBasis != nil && revisedAt != nil {
		if revision.Corrects, err = domain.NewCustomsChargeVersion(*corrects); err != nil {
			return none, err
		}
		for _, kind := range []domain.CustomsChargeRevisionKind{domain.CustomsChargeInvalidated, domain.CustomsChargeSuperseded} {
			if kind.String() == *revisionKind {
				revision.Kind = kind
			}
		}
		revision.Basis, revision.RevisedAt = *revisionBasis, revisedAt.UTC()
	}
	return domain.RebuildCustomsCharge(reference, version, spec, revision)
}

func (register *CustomsCharges) AppendCustomsCharge(
	ctx context.Context, occurrence domain.CustomsChargeOccurrence, recordedAt time.Time,
) error {
	executor, err := register.db.RequireExecutor(ctx)
	if err != nil {
		return fmt.Errorf("append customs charge: %w", err)
	}
	var (
		corrects, revisionKind, revisionBasis *string
		revisedAt                             *time.Time
	)
	if revision, revised := occurrence.Revision(); revised {
		correctsText, kindText := revision.Corrects.String(), revision.Kind.String()
		corrects, revisionKind, revisionBasis, revisedAt = &correctsText, &kindText, &revision.Basis, &revision.RevisedAt
	}
	if _, err := executor.Exec(ctx,
		`INSERT INTO customs_compliance.customs_charge_occurrence
			(tenant_id, occurrence_ref, validity_version, scope_ref, fact_basis, occurred_at, reason, quantity_form,
			 legal_entity_ref, provider_ref, agreement_ref, corrects_version, revision_kind, revision_basis, revised_at, recorded_at)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
		occurrence.TenantID().String(), occurrence.Reference().String(), occurrence.Version().String(), occurrence.Unit().String(),
		occurrence.Release(), occurrence.OccurredAt(), domain.CustomsClearanceChargeReason, occurrence.Form().String(),
		occurrence.LegalEntity(), occurrence.Supplier(), occurrence.Agreement(), corrects, revisionKind, revisionBasis, revisedAt,
		recordedAt.UTC(),
	); err != nil {
		return fmt.Errorf("append customs charge: %w", err)
	}
	members := make([]string, 0, len(occurrence.Members()))
	for _, member := range occurrence.Members() {
		members = append(members, member.String())
	}
	if _, err := executor.Exec(ctx,
		`INSERT INTO customs_compliance.customs_charge_occurrence_member (tenant_id, occurrence_ref, validity_version, object_ref)
		 SELECT $1, $2, $3, member FROM unnest($4::text[]) AS member`,
		occurrence.TenantID().String(), occurrence.Reference().String(), occurrence.Version().String(), members,
	); err != nil {
		return fmt.Errorf("append customs charge: members: %w", err)
	}
	return nil
}

func (register *CustomsCharges) LastCustomsChargeJudgement(
	ctx context.Context, tenant domain.TenantID, unit domain.DeclarationUnitID,
) (ports.CustomsChargeJudgement, bool, error) {
	none := ports.CustomsChargeJudgement{}
	querier, err := register.db.ReadExecutor(ctx)
	if err != nil {
		return none, false, fmt.Errorf("last customs charge judgement: %w", err)
	}
	judgement := ports.CustomsChargeJudgement{TenantID: tenant, Unit: unit}
	var standing string
	err = querier.QueryRow(ctx,
		`SELECT standing, COALESCE(agreement_ref, ''), COALESCE(release_ref, ''), judged_at
		   FROM customs_compliance.customs_charge_judgement
		  WHERE tenant_id = $1 AND unit_id = $2`,
		tenant.String(), unit.String(),
	).Scan(&standing, &judgement.Agreement, &judgement.Release, &judgement.JudgedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return none, false, nil
	}
	if err != nil {
		return none, false, fmt.Errorf("last customs charge judgement: %w", err)
	}
	named, known := domain.CustomsChargeStandingNamed(standing)
	if !known {
		return none, false, fmt.Errorf("last customs charge judgement: standing %q is not in the closed set", standing)
	}
	judgement.Standing, judgement.JudgedAt = named, judgement.JudgedAt.UTC()
	return judgement, true, nil
}

func (register *CustomsCharges) RecordCustomsChargeJudgement(ctx context.Context, judgement ports.CustomsChargeJudgement) error {
	executor, err := register.db.RequireExecutor(ctx)
	if err != nil {
		return fmt.Errorf("record customs charge judgement: %w", err)
	}
	if _, err := executor.Exec(ctx,
		`INSERT INTO customs_compliance.customs_charge_judgement
			(tenant_id, unit_id, standing, agreement_ref, release_ref, judged_at)
		 VALUES ($1, $2, $3, NULLIF($4, ''), NULLIF($5, ''), $6)
		 ON CONFLICT (tenant_id, unit_id) DO UPDATE
		    SET standing = EXCLUDED.standing, agreement_ref = EXCLUDED.agreement_ref,
		        release_ref = EXCLUDED.release_ref, judged_at = EXCLUDED.judged_at`,
		judgement.TenantID.String(), judgement.Unit.String(), judgement.Standing.String(), judgement.Agreement, judgement.Release,
		judgement.JudgedAt.UTC(),
	); err != nil {
		return fmt.Errorf("record customs charge judgement: %w", err)
	}
	return nil
}
