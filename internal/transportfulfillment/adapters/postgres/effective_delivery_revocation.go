package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"go.idp.xyz/idp-bento-go/eventing"

	"go.idp.xyz/idp-parcel/internal/platform/outboxintent"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

var (
	_ ports.EffectiveDeliveryRevocations       = (*EffectiveDeliveries)(nil)
	_ ports.EffectiveDeliveryRevocationHandoff = (*OutboxEffectiveDeliveryHandoff)(nil)
)

// revocationColumns 是撤销五格的读出列；没撤销过一格都没有。
const revocationColumns = `revoked_at, COALESCE(revocation_reason, ''), COALESCE(revocation_original_ref, ''), COALESCE(revoked_by, ''), revocation_recorded_at`

type revocationScan struct {
	revokedAt, recordedAt       *time.Time
	reason, original, revokedBy string
}

func (scan *revocationScan) targets() []any {
	return []any{&scan.revokedAt, &scan.reason, &scan.original, &scan.revokedBy, &scan.recordedAt}
}

func (scan *revocationScan) revocation() *ports.DeliveryRevocation {
	if scan.revokedAt == nil || scan.recordedAt == nil {
		return nil
	}
	return &ports.DeliveryRevocation{
		RevokedAt: scan.revokedAt.UTC(), Reason: scan.reason, Original: scan.original, RevokedBy: scan.revokedBy, RecordedAt: scan.recordedAt.UTC(),
	}
}

// RevokeEffectiveDelivery 在当前版那一行上记撤销。条件写在同一条更新里：与更正并发时，后到的那一方等锁之后重核条件，不会撤掉一版已被
// 更正的签收，也不会更正一版已撤销的。
func (repository *EffectiveDeliveries) RevokeEffectiveDelivery(
	ctx context.Context,
	key ports.EffectiveDeliveryKey,
	version domain.DeliveryResultVersion,
	revocation ports.DeliveryRevocation,
) (bool, error) {
	executor, err := repository.db.RequireExecutor(ctx)
	if err != nil {
		return false, fmt.Errorf("revoke effective delivery: %w", err)
	}
	tag, err := executor.Exec(ctx,
		`UPDATE transport_fulfillment.effective_delivery
		    SET revoked_at = $5, revocation_reason = $6, revocation_original_ref = $7, revoked_by = $8, revocation_recorded_at = $9
		  WHERE tenant_id = $1 AND object_ref = $2 AND attempt_ref = $3 AND delivery_version = $4
		    AND is_current AND revoked_at IS NULL`,
		key.TenantID.String(), key.Object.String(), key.Attempt.String(), version.String(),
		revocation.RevokedAt.UTC(), revocation.Reason, revocation.Original, revocation.RevokedBy, revocation.RecordedAt.UTC())
	if err != nil {
		return false, fmt.Errorf("revoke effective delivery: %w", err)
	}
	return tag.RowsAffected() == 1, nil
}

const (
	effectiveDeliveryRevokedEventType = "transport-fulfillment.effective-delivery.revoked"
	effectiveDeliveryRevocationPort   = "effective-delivery-revocation"
)

// HandOffEffectiveDeliveryRevocation 把撤销入队：载荷与分区键同登记信封，同一件对象的登记、更正与撤销在一条队里按先后送达。
func (handoff *OutboxEffectiveDeliveryHandoff) HandOffEffectiveDeliveryRevocation(ctx context.Context, record ports.EffectiveDeliveryRecord) error {
	if record.Revocation == nil {
		return errors.New("hand off effective delivery revocation: the delivery is not revoked")
	}
	key, version := record.Key, record.Delivery.Version()
	payload, err := json.Marshal(effectiveDeliveryPayload{
		TenantID: key.TenantID.String(), Object: key.Object.String(), Attempt: key.Attempt.String(), Version: version.String(),
	})
	if err != nil {
		return fmt.Errorf("hand off effective delivery revocation: %w", err)
	}
	if err := outboxintent.EnqueueOnce(ctx, handoff.db, handoff.store, eventing.Envelope{
		SpecVersion: eventing.SpecVersion,
		ID: outboxintent.FingerprintEventID(effectiveDeliveryRevocationPort,
			key.TenantID.String(), key.Object.String(), key.Attempt.String(), version.String()),
		Source:       tfEventSource,
		Type:         effectiveDeliveryRevokedEventType,
		Version:      1,
		Scope:        key.TenantID.String(),
		Subject:      key.Object.String() + "/" + key.Attempt.String(),
		PartitionKey: effectiveDeliveryPartitionKey(key),
		OccurredAt:   record.Revocation.RecordedAt.UTC(),
		RecordedAt:   handoff.clock.Now().UTC(),
		ContentType:  eventing.JSONContentType,
		Payload:      payload,
	}); err != nil {
		return fmt.Errorf("hand off effective delivery revocation: %w", err)
	}
	return nil
}
