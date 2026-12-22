package postgres

import (
	"context"
	"fmt"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

var _ ports.CrossBorderAcceptedParcelListing = (*ShipmentRequests)(nil)

// ListCrossBorderAcceptedParcelsNewestFirst 实现 ports.CrossBorderAcceptedParcelListing。成员取 declared_parcel_ids 投影列（与按包裹反查同一列），
// 国家取快照里当前提交版本的地址要素——要素值原样落库，比较前去空白、转大写，免得「cn」与「CN」被当成两国。
// 承运商首次有效收寄形成的面单服务终局不当作走完：面单服务到此为止，货才刚交出去。
func (repository *ShipmentRequests) ListCrossBorderAcceptedParcelsNewestFirst(
	ctx context.Context,
	tenant domain.TenantID,
	olderThan *ports.CrossBorderAcceptedParcelCursor,
	limit int,
) ([]ports.CrossBorderAcceptedParcel, error) {
	if tenant.String() == "" {
		return nil, fmt.Errorf("list cross-border accepted parcels: the tenant is blank")
	}
	if limit <= 0 {
		return nil, fmt.Errorf("list cross-border accepted parcels: limit must be positive, got %d", limit)
	}
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("list cross-border accepted parcels: %w", err)
	}
	var beforeAt *time.Time
	beforeRequest, beforeParcel := "", ""
	if olderThan != nil {
		at := olderThan.SubmittedAt.UTC()
		beforeAt, beforeRequest, beforeParcel = &at, olderThan.ShipmentRequestID, olderThan.Parcel
	}
	rows, err := querier.Query(ctx,
		`WITH accepted AS (
		     SELECT r.shipment_request_id,
		            COALESCE(r.document_number, '') AS document_number,
		            r.customer_account_id,
		            r.submitted_at,
		            r.declared_parcel_ids,
		            upper(btrim(r.snapshot #>> '{currentVersion,elements,sender,countryCode}')) AS sender_country,
		            upper(btrim(r.snapshot #>> '{currentVersion,elements,delivery,countryCode}')) AS delivery_country
		       FROM parcel_shipment.shipment_request r
		      WHERE r.tenant_id = $1
		        AND r.state = $2)
		 SELECT a.shipment_request_id, a.document_number, a.customer_account_id, p.parcel,
		        a.sender_country, a.delivery_country, a.submitted_at,
		        f.outcome_kind, f.occurred_at,
		        f.parcel_id IS NULL AND EXISTS (
		            SELECT 1
		              FROM parcel_shipment.parcel_cancellation c
		             WHERE c.tenant_id = $1
		               AND c.parcel_id = p.parcel
		               AND `+effectiveCancellation+`)
		   FROM accepted a
		  CROSS JOIN LATERAL unnest(a.declared_parcel_ids) AS p(parcel)
		   LEFT JOIN parcel_shipment.final_outcome f
		          ON f.tenant_id = $1
		         AND f.parcel_id = p.parcel
		         AND f.is_current
		         AND NOT (f.outcome_kind = $7 AND NOT starts_with(f.execution_ref, $8))
		  WHERE a.sender_country <> ''
		    AND a.delivery_country <> ''
		    AND a.sender_country <> a.delivery_country
		    AND ($3::timestamptz IS NULL
		         OR (a.submitted_at, a.shipment_request_id, p.parcel) < ($3::timestamptz, $4::text, $5::text))
		  ORDER BY a.submitted_at DESC, a.shipment_request_id DESC, p.parcel DESC
		  LIMIT $6`,
		tenant.String(), uint8(domain.ShipmentRequestAccepted), beforeAt, beforeRequest, beforeParcel, limit,
		domain.LabelServiceOutcome.String(), domain.LabelClosureEvidenceScheme,
	)
	if err != nil {
		return nil, fmt.Errorf("list cross-border accepted parcels: %w", err)
	}
	defer rows.Close()
	listed := make([]ports.CrossBorderAcceptedParcel, 0, limit)
	for rows.Next() {
		var (
			row     ports.CrossBorderAcceptedParcel
			outcome *string
			finalAt *time.Time
		)
		if err := rows.Scan(
			&row.ShipmentRequestID, &row.DocumentNumber, &row.CustomerAccount, &row.Parcel,
			&row.SenderCountry, &row.DeliveryCountry, &row.SubmittedAt,
			&outcome, &finalAt, &row.Cancelled,
		); err != nil {
			return nil, fmt.Errorf("list cross-border accepted parcels: %w", err)
		}
		row.SubmittedAt = row.SubmittedAt.UTC()
		if outcome != nil {
			row.FinalOutcome = *outcome
		}
		if finalAt != nil {
			row.FinalAt = finalAt.UTC()
		}
		listed = append(listed, row)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("list cross-border accepted parcels: %w", err)
	}
	return listed, nil
}

var _ ports.AcceptedParcelCountryView = (*ShipmentRequests)(nil)

// FindAcceptedParcelCountries 实现 ports.AcceptedParcelCountryView：与按包裹反查同一投影列，国家取法同上。取两行看唯一性——
// 两份已接受委托都声明了这件包裹时答不出。
func (repository *ShipmentRequests) FindAcceptedParcelCountries(
	ctx context.Context,
	tenant domain.TenantID,
	parcel string,
) (ports.AcceptedParcelCountries, bool, error) {
	none := ports.AcceptedParcelCountries{}
	if tenant.String() == "" {
		return none, false, fmt.Errorf("find accepted parcel countries: the tenant is blank")
	}
	querier, err := repository.db.ReadExecutor(ctx)
	if err != nil {
		return none, false, fmt.Errorf("find accepted parcel countries: %w", err)
	}
	rows, err := querier.Query(ctx,
		`SELECT upper(btrim(COALESCE(r.snapshot #>> '{currentVersion,elements,sender,countryCode}', ''))),
		        upper(btrim(COALESCE(r.snapshot #>> '{currentVersion,elements,delivery,countryCode}', '')))
		   FROM parcel_shipment.shipment_request r
		  WHERE r.tenant_id = $1
		    AND r.state = $2
		    AND r.declared_parcel_ids @> ARRAY[$3::text]
		  LIMIT 2`,
		tenant.String(), uint8(domain.ShipmentRequestAccepted), parcel,
	)
	if err != nil {
		return none, false, fmt.Errorf("find accepted parcel countries: %w", err)
	}
	defer rows.Close()
	var found []ports.AcceptedParcelCountries
	for rows.Next() {
		var row ports.AcceptedParcelCountries
		if err := rows.Scan(&row.SenderCountry, &row.DeliveryCountry); err != nil {
			return none, false, fmt.Errorf("find accepted parcel countries: %w", err)
		}
		found = append(found, row)
	}
	if err := rows.Err(); err != nil {
		return none, false, fmt.Errorf("find accepted parcel countries: %w", err)
	}
	if len(found) != 1 {
		return none, false, nil
	}
	return found[0], true, nil
}
