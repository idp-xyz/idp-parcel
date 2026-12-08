package postgres

import (
	"context"
	"fmt"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// ManualControlFactEntries 是人工登记的交接、派送尝试与有效交付三本留痕册，实现 ports.ManualControlFactLedger。三本都只在
// 事务里写：与那一条事实同笔。
type ManualControlFactEntries struct {
	db *bentopg.DB
}

func NewManualControlFactEntries(db *bentopg.DB) (*ManualControlFactEntries, error) {
	if db == nil {
		return nil, fmt.Errorf("transport fulfillment postgres: db is nil")
	}
	return &ManualControlFactEntries{db: db}, nil
}

var _ ports.ManualControlFactLedger = (*ManualControlFactEntries)(nil)

func (repository *ManualControlFactEntries) RecordManualHandover(ctx context.Context, key ports.TransportHandoverKey, entry ports.ManualControlFactEntry) error {
	return repository.insert(ctx, "record manual handover",
		`INSERT INTO transport_fulfillment.transport_handover_manual_entry
		     (tenant_id, object_ref, scope_ref, handover_version, entered_by, original_ref, entered_at)
		 VALUES ($1, $2, $3, $4, $5, $6, $7)`,
		key.TenantID.String(), key.Object.String(), key.Scope.String(), key.Version.String(), entry.EnteredBy, entry.Original, entry.EnteredAt.UTC())
}

func (repository *ManualControlFactEntries) RecordManualDeliveryAttempt(ctx context.Context, key ports.DeliveryAttemptKey, entry ports.ManualControlFactEntry) error {
	return repository.insert(ctx, "record manual delivery attempt",
		`INSERT INTO transport_fulfillment.delivery_attempt_manual_entry
		     (tenant_id, attempt_ref, entered_by, original_ref, entered_at)
		 VALUES ($1, $2, $3, $4, $5)`,
		key.TenantID.String(), key.Attempt.String(), entry.EnteredBy, entry.Original, entry.EnteredAt.UTC())
}

func (repository *ManualControlFactEntries) RecordManualEffectiveDelivery(
	ctx context.Context,
	key ports.EffectiveDeliveryKey,
	version domain.DeliveryResultVersion,
	entry ports.ManualControlFactEntry,
) error {
	return repository.insert(ctx, "record manual effective delivery",
		`INSERT INTO transport_fulfillment.effective_delivery_manual_entry
		     (tenant_id, object_ref, attempt_ref, delivery_version, entered_by, original_ref, entered_at)
		 VALUES ($1, $2, $3, $4, $5, $6, $7)`,
		key.TenantID.String(), key.Object.String(), key.Attempt.String(), version.String(), entry.EnteredBy, entry.Original, entry.EnteredAt.UTC())
}

func (repository *ManualControlFactEntries) insert(ctx context.Context, what, statement string, args ...any) error {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return fmt.Errorf("%s: %w", what, err)
	}
	if _, err := executor.Exec(ctx, statement, args...); err != nil {
		return fmt.Errorf("%s: %w", what, err)
	}
	return nil
}
