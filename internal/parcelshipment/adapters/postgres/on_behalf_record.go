package postgres

import (
	"context"
	"fmt"
	"strings"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// OnBehalfRecords 实现 ports.OnBehalfRecordStore（迁移 0040）。
type OnBehalfRecords struct {
	db *bentopg.DB
}

func NewOnBehalfRecords(db *bentopg.DB) (*OnBehalfRecords, error) {
	if db == nil {
		return nil, fmt.Errorf("parcel shipment postgres: db is nil")
	}
	return &OnBehalfRecords{db: db}, nil
}

var _ ports.OnBehalfRecordStore = (*OnBehalfRecords)(nil)

// RecordOnBehalf 落一行代录留痕。重放撞主键不写第二行，也不算错：先落的那一行留着。形状不对的记录在这里就拒，不交给库面
// 的 CHECK 去报一条没法看的错。
func (repository *OnBehalfRecords) RecordOnBehalf(ctx context.Context, record ports.OnBehalfRecord) error {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return fmt.Errorf("record on behalf: %w", err)
	}
	kind := record.Kind.String()
	if kind == "" || strings.TrimSpace(record.RequestKey) == "" || strings.TrimSpace(record.RecordedBy) == "" ||
		strings.TrimSpace(record.Original) == "" || record.RecordedAt.IsZero() {
		return fmt.Errorf("record on behalf: the record is incomplete")
	}
	if (record.Kind == domain.OnBehalfParcelCancellation) != (strings.TrimSpace(record.Parcel) != "") {
		return fmt.Errorf("record on behalf: only a parcel cancellation names a parcel")
	}
	if _, err := executor.Exec(ctx,
		`INSERT INTO parcel_shipment.on_behalf_record
			(tenant_id, command_kind, request_key, parcel_id, shipment_request_id, customer_account_id,
			 recorded_by, original, recorded_at)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
		 ON CONFLICT (tenant_id, command_kind, request_key, parcel_id) DO NOTHING`,
		record.TenantID.String(), kind, record.RequestKey, record.Parcel,
		record.ShipmentRequestID.String(), record.CustomerAccount.String(),
		record.RecordedBy, record.Original, record.RecordedAt.UTC(),
	); err != nil {
		return fmt.Errorf("record on behalf: %w", err)
	}
	return nil
}
