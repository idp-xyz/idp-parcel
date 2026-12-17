package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"go.idp.xyz/idp-bento-go/eventing"
	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	"go.idp.xyz/idp-parcel/internal/platform/outboxintent"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// 交给追偿那一侧的两种事件。两种同一个分区键（租户与那一项追偿）：先核定、后收款的次序到那边不倒过来。
const (
	recoveryAmountDecidedEventType eventing.EventType = "settlement-accounting.recovery-amount.decided"
	recoveryCollectedEventType     eventing.EventType = "settlement-accounting.recovery-acknowledgement.collected"
)

func recoveryPartition(tenant domain.TenantID, matter string) string {
	return string(outboxintent.FingerprintEventID("recovery-matter", tenant.String(), matter))
}

// OutboxRecoveryHandoff 把「应追偿金额已核定」与「已收到多少」写入 Outbox，与各自的核定、核销同一事务。
type OutboxRecoveryHandoff struct {
	db    *bentopg.DB
	store *outbox.Store
}

func NewOutboxRecoveryHandoff(db *bentopg.DB, store *outbox.Store) (*OutboxRecoveryHandoff, error) {
	if db == nil || store == nil {
		return nil, fmt.Errorf("settlement accounting postgres: recovery handoff dependency is nil")
	}
	return &OutboxRecoveryHandoff{db: db, store: store}, nil
}

var (
	_ ports.RecoveryAmountHandoff = (*OutboxRecoveryHandoff)(nil)
	_ ports.RecoveryCollections   = (*OutboxRecoveryHandoff)(nil)
)

// recoveryAmountPayload 带齐追偿那一侧要记的：第几次、主张多少。收件方不回头读结算的库。
type recoveryAmountPayload struct {
	TenantID   string    `json:"tenantId"`
	Matter     string    `json:"matter"`
	Sequence   int       `json:"sequence"`
	Currency   string    `json:"currency"`
	TotalMinor int64     `json:"totalMinor"`
	DecidedAt  time.Time `json:"decidedAt"`
}

// HandOffRecoveryAmount 以「那一项追偿 + 第几次核定」认一封信。
func (handoff *OutboxRecoveryHandoff) HandOffRecoveryAmount(
	ctx context.Context,
	tenant domain.TenantID,
	amount domain.RecoveryAmount,
	recordedAt time.Time,
) error {
	matter := amount.Matter().String()
	payload, err := json.Marshal(recoveryAmountPayload{
		TenantID: tenant.String(), Matter: matter, Sequence: amount.Sequence(), Currency: amount.Currency().String(),
		TotalMinor: amount.TotalMinor(), DecidedAt: amount.DecidedAt(),
	})
	if err != nil {
		return fmt.Errorf("hand off recovery amount: %w", err)
	}
	return handoff.enqueue(ctx, eventing.Envelope{
		ID:           outboxintent.FingerprintEventID("recovery-amount", tenant.String(), matter, fmt.Sprint(amount.Sequence())),
		Type:         recoveryAmountDecidedEventType,
		Scope:        tenant.String(),
		Subject:      matter,
		OccurredAt:   amount.DecidedAt(),
		RecordedAt:   recordedAt.UTC(),
		PartitionKey: recoveryPartition(tenant, matter),
		Payload:      payload,
	})
}

// LockRecoveryAcknowledgement 不看认可还剩多少：收回了认可的那一条，撤它先前的核销照样要排队。
func (handoff *OutboxRecoveryHandoff) LockRecoveryAcknowledgement(
	ctx context.Context,
	tenant domain.TenantID,
	target domain.SettlementTargetReference,
) error {
	executor, err := handoff.db.RequireExecutor(ctx)
	if err != nil {
		return fmt.Errorf("lock recovery acknowledgement: %w", err)
	}
	if _, err := executor.Exec(ctx,
		`SELECT 1
		   FROM settlement_accounting.recovery_acknowledgement
		  WHERE tenant_id = $1 AND acknowledgement_id = $2
		    FOR UPDATE`, tenant.String(), target.String()); err != nil {
		return fmt.Errorf("lock recovery acknowledgement: %w", err)
	}
	return nil
}

// PayablesOwedToRecoveryCounterparty 的供应商从应付回指的那张账单上取：应付那一行自己只记了付到哪个账户。
func (handoff *OutboxRecoveryHandoff) PayablesOwedToRecoveryCounterparty(
	ctx context.Context,
	tenant domain.TenantID,
	target domain.SettlementTargetReference,
	payables []domain.SettlementTargetReference,
) (bool, error) {
	querier, err := handoff.db.ReadExecutor(ctx)
	if err != nil {
		return false, fmt.Errorf("recovery offset counterparty: %w", err)
	}
	ids := make([]string, 0, len(payables))
	for _, payable := range payables {
		ids = append(ids, payable.String())
	}
	var same bool
	if err := querier.QueryRow(ctx,
		`SELECT count(DISTINCT payable.payable_id) = cardinality($3::text[])
		   FROM settlement_accounting.recovery_acknowledgement AS acknowledged
		   JOIN settlement_accounting.audited_payable AS payable
		     ON payable.tenant_id = acknowledged.tenant_id
		    AND payable.payable_id = ANY($3::text[])
		    AND payable.legal_entity = acknowledged.legal_entity_id
		   JOIN settlement_accounting.supplier_bill_reception AS bill
		     ON bill.tenant_id = payable.tenant_id
		    AND bill.claim_id = payable.claim_id
		    AND bill.supplier_ref = acknowledged.counterparty_ref
		  WHERE acknowledged.tenant_id = $1 AND acknowledged.acknowledgement_id = $2`,
		tenant.String(), target.String(), ids).Scan(&same); err != nil {
		return false, fmt.Errorf("recovery offset counterparty: %w", err)
	}
	return same && len(ids) > 0, nil
}

// recoveryCollectedPayload 带的是此刻一共收到多少，不是这一笔收了多少：收件方漏了一封、晚了一封，下一封照样把数对齐。
type recoveryCollectedPayload struct {
	TenantID       string    `json:"tenantId"`
	Matter         string    `json:"matter"`
	Currency       string    `json:"currency"`
	CollectedMinor int64     `json:"collectedMinor"`
	AsOf           time.Time `json:"asOf"`
}

// HandOffRecoveryCollected 另起一句求合计，读得到本笔刚落下的核销或撤销。
func (handoff *OutboxRecoveryHandoff) HandOffRecoveryCollected(
	ctx context.Context,
	tenant domain.TenantID,
	target domain.SettlementTargetReference,
	cause string,
	at time.Time,
) error {
	if strings.TrimSpace(cause) == "" {
		return fmt.Errorf("hand off recovery collected: cause is blank")
	}
	executor, err := handoff.db.RequireExecutor(ctx)
	if err != nil {
		return fmt.Errorf("hand off recovery collected: %w", err)
	}
	// 截到微秒：库里的时刻只到微秒，追偿那一侧拿它比先后。
	at = at.UTC().Truncate(time.Microsecond)
	body := recoveryCollectedPayload{TenantID: tenant.String(), Matter: target.String(), AsOf: at}
	if err := executor.QueryRow(ctx,
		`SELECT acknowledged.currency, `+appliedToClaimTargetSQL("acknowledged.tenant_id", "'RECOVERY_ACKNOWLEDGEMENT'", "acknowledged.acknowledgement_id")+`
		   FROM settlement_accounting.recovery_acknowledgement AS acknowledged
		  WHERE acknowledged.tenant_id = $1 AND acknowledged.acknowledgement_id = $2`,
		tenant.String(), target.String()).Scan(&body.Currency, &body.CollectedMinor); err != nil {
		return fmt.Errorf("hand off recovery collected: %w", err)
	}
	payload, err := json.Marshal(body)
	if err != nil {
		return fmt.Errorf("hand off recovery collected: %w", err)
	}
	return handoff.enqueue(ctx, eventing.Envelope{
		ID:           outboxintent.FingerprintEventID("recovery-collected", tenant.String(), target.String(), cause),
		Type:         recoveryCollectedEventType,
		Scope:        tenant.String(),
		Subject:      target.String(),
		OccurredAt:   at,
		RecordedAt:   at,
		PartitionKey: recoveryPartition(tenant, target.String()),
		Payload:      payload,
	})
}

func (handoff *OutboxRecoveryHandoff) enqueue(ctx context.Context, envelope eventing.Envelope) error {
	envelope.SpecVersion, envelope.Source, envelope.Version = eventing.SpecVersion, saEventSource, 1
	envelope.ContentType = eventing.JSONContentType
	if err := outboxintent.EnqueueOnce(ctx, handoff.db, handoff.store, envelope); err != nil {
		return fmt.Errorf("hand off %s: %w", envelope.Type, err)
	}
	return nil
}
