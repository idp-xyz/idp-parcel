package postgres

import (
	"context"
	"fmt"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// LabelTransactionManualEntries 是面单交易手工留痕册，实现 ports.ManualLabelEntryLedger。
type LabelTransactionManualEntries struct {
	db *bentopg.DB
}

func NewLabelTransactionManualEntries(db *bentopg.DB) (*LabelTransactionManualEntries, error) {
	if db == nil {
		return nil, fmt.Errorf("parcel shipment postgres: db is nil")
	}
	return &LabelTransactionManualEntries{db: db}, nil
}

var _ ports.ManualLabelEntryLedger = (*LabelTransactionManualEntries)(nil)

// RecordManualLabelEntry 记一笔交易的某一步是谁照着哪份原件录的。只在事务里写：与那一步同笔。撞键照错误上抛。
func (repository *LabelTransactionManualEntries) RecordManualLabelEntry(ctx context.Context, entry ports.ManualLabelEntry) error {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return fmt.Errorf("record manual label entry: %w", err)
	}
	if _, err := executor.Exec(ctx,
		`INSERT INTO parcel_shipment.label_transaction_manual_entry
		     (tenant_id, label_transaction_id, step, entered_by, original_ref, entered_at)
		 VALUES ($1, $2, $3, $4, $5, $6)`,
		entry.Tenant.String(), entry.Transaction.String(), string(entry.Step), entry.EnteredBy, entry.Original, entry.EnteredAt.UTC(),
	); err != nil {
		return fmt.Errorf("record manual label entry: %w", err)
	}
	return nil
}
