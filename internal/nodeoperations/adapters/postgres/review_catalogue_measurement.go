package postgres

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/jackc/pgx/v5"

	"go.idp.xyz/idp-parcel/internal/nodeoperations/domain"
	"go.idp.xyz/idp-parcel/internal/nodeoperations/ports"
	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
)

const actualMeasurementRegister = "node_operations.actual_measurement"

// measurementVoidedText 与筛选词 true/false 同形。外层列按表名限定的缘由写在 measurementInvalidatedPredicate 上。
const measurementVoidedText = `(` + measurementInvalidatedPredicate + `)::text`

var actualMeasurementPages = ports.ActualMeasurementPages.MustBind(cataloguepage.Columns{
	Sorts:    map[string]string{"recordedAt": "recorded_at"},
	Identity: []string{"source_id"},
	Filters:  map[string]string{"voided": measurementVoidedText},
	Keyword:  []string{"source_id", "object_id", "location_ref", "performed_by"},
})

// measurementVoidingText 是指过来的那一次作废，认法同 measurementInvalidatedPredicate；同时到的两次作废取先记下的那一次。
const measurementVoidingText = `(SELECT jsonb_build_object('reason', invalidation.reason, 'performedBy', invalidation.performed_by,
		        'enteredBy', COALESCE(invalidation.entered_by, ''), 'recordedAt', invalidation.recorded_at)
		   FROM node_operations.measurement_invalidation AS invalidation
		  WHERE invalidation.tenant_id = actual_measurement.tenant_id
		    AND invalidation.target_source_id = actual_measurement.source_id
		  ORDER BY invalidation.recorded_at, invalidation.source_id
		  LIMIT 1)`

// ListActualMeasurements 上列实际测量册的一页。作废不改测量行，voided 另看有没有作废指过来。
func (catalogue *ReviewCatalogue) ListActualMeasurements(
	ctx context.Context,
	tenant domain.TenantID, customers customerscope.Visibility,
	limit int,
	query cataloguepage.Query,
) (cataloguepage.Result[ports.ActualMeasurementCatalogueRow], error) {
	fail := func(err error) (cataloguepage.Result[ports.ActualMeasurementCatalogueRow], error) {
		return cataloguepage.Result[ports.ActualMeasurementCatalogueRow]{}, fmt.Errorf("list actual measurements: %w", err)
	}
	if limit <= 0 {
		return fail(fmt.Errorf("limit must be positive, got %d", limit))
	}
	base, args := customers.Cut("tenant_id = $1", []any{tenant.String()},
		customerscope.Object("object_id"))
	plan, err := actualMeasurementPages.Plan(query, base, args, limit)
	if err != nil {
		return fail(err)
	}
	querier, err := catalogue.db.ReadExecutor(ctx)
	if err != nil {
		return fail(err)
	}
	var total int64
	if err := querier.QueryRow(ctx, plan.CountSQL(actualMeasurementRegister), plan.Args...).Scan(&total); err != nil {
		return fail(fmt.Errorf("count: %w", err))
	}
	rows, err := querier.Query(ctx, plan.PageSQL(measurementCatalogueColumns, actualMeasurementRegister), plan.PageArgs...)
	if err != nil {
		return fail(err)
	}
	defer rows.Close()

	fetched := make([]ports.ActualMeasurementCatalogueRow, 0, limit+1)
	for rows.Next() {
		row, err := scanMeasurementCatalogueRow(rows)
		if err != nil {
			return fail(err)
		}
		fetched = append(fetched, row)
	}
	if err := rows.Err(); err != nil {
		return fail(err)
	}
	page, err := cataloguepage.Finish(query, fetched, limit, total,
		func(row ports.ActualMeasurementCatalogueRow, _ string) cataloguepage.Position {
			return cataloguepage.Position{
				Value:    cataloguepage.FormatInstant(row.RecordedAt),
				Identity: []string{row.SourceID},
			}
		})
	if err != nil {
		return fail(err)
	}
	return page, nil
}

// measurementCatalogueColumns 与 scanMeasurementCatalogueRow 的扫描顺序是同一份约定，两处一起改。
const measurementCatalogueColumns = `source_id, object_kind, object_id, weight_value, weight_unit,
		 length_value, width_value, height_value, dimension_unit,
		 occurred_at, recorded_at, location_ref, basis_ref, performed_by,
		 COALESCE(entered_by, ''), COALESCE(original_document, ''), ` + measurementVoidingText

// scanMeasurementCatalogueRow 读回一行实际测量。行是经构造器写下的，读回也走构造器：绕开应用写进来的坏行整页报错，与按来源身份读、
// 仍有效清单是同一条规矩，不照抄给查阅人。
func scanMeasurementCatalogueRow(rows pgx.Row) (ports.ActualMeasurementCatalogueRow, error) {
	var (
		row                                                           ports.ActualMeasurementCatalogueRow
		weightValue, weightUnit, length, width, height, dimensionUnit string
		voiding                                                       []byte
	)
	if err := rows.Scan(
		&row.SourceID, &row.ObjectKind, &row.ObjectID,
		&weightValue, &weightUnit, &length, &width, &height, &dimensionUnit,
		&row.OccurredAt, &row.RecordedAt, &row.Location, &row.Basis, &row.PerformedBy,
		&row.EnteredBy, &row.OriginalDocument, &voiding,
	); err != nil {
		return row, err
	}
	if voiding != nil {
		row.Voiding = &ports.MeasurementVoiding{}
		if err := json.Unmarshal(voiding, row.Voiding); err != nil {
			return row, fmt.Errorf("measurement %s: voiding: %w", row.SourceID, err)
		}
		row.Voiding.RecordedAt = row.Voiding.RecordedAt.UTC()
	}
	var err error
	if row.Weight, err = domain.NewGrossWeight(weightValue, weightUnit); err != nil {
		return row, fmt.Errorf("measurement %s: %w", row.SourceID, err)
	}
	if row.Dimensions, err = domain.NewOuterDimensions(length, width, height, dimensionUnit); err != nil {
		return row, fmt.Errorf("measurement %s: %w", row.SourceID, err)
	}
	row.OccurredAt = row.OccurredAt.UTC()
	row.RecordedAt = row.RecordedAt.UTC()
	return row, nil
}
