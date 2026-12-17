package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"time"

	"go.idp.xyz/idp-bento-go/eventing"
	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	"go.idp.xyz/idp-parcel/internal/platform/outboxintent"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

const (
	claimCompensationDecidedEventType eventing.EventType = "settlement-accounting.claim-compensation.decided"
	claimCompensationEventIDPort                         = "claim-compensation"
)

// OutboxClaimCompensationHandoff 把「这一项索赔的赔付已核定」写入 Outbox，与核定同一事务。
type OutboxClaimCompensationHandoff struct {
	db    *bentopg.DB
	store *outbox.Store
}

func NewOutboxClaimCompensationHandoff(db *bentopg.DB, store *outbox.Store) (*OutboxClaimCompensationHandoff, error) {
	if db == nil || store == nil {
		return nil, fmt.Errorf("settlement accounting postgres: claim compensation handoff dependency is nil")
	}
	return &OutboxClaimCompensationHandoff{db: db, store: store}, nil
}

var _ ports.ClaimCompensationHandoff = (*OutboxClaimCompensationHandoff)(nil)

// claimCompensationPayload 带齐索赔那一侧要记的：按哪一版结论核定的、第几次、这一项一共定给客户多少。收件方不回头读结算的库。
type claimCompensationPayload struct {
	TenantID          string    `json:"tenantId"`
	ClaimBatch        string    `json:"claimBatch"`
	ClaimItem         string    `json:"claimItem"`
	ConclusionVersion int       `json:"conclusionVersion"`
	Sequence          int       `json:"sequence"`
	Currency          string    `json:"currency"`
	TotalMinor        int64     `json:"totalMinor"`
	DecidedAt         time.Time `json:"decidedAt"`
}

// HandOffClaimCompensation 以「索赔项 + 第几次核定」认一封信，以索赔项分区：同一项的几次核定按先后到。
func (handoff *OutboxClaimCompensationHandoff) HandOffClaimCompensation(
	ctx context.Context,
	tenant domain.TenantID,
	compensation domain.ClaimCompensation,
	recordedAt time.Time,
) error {
	claim := compensation.Claim()
	payload, err := json.Marshal(claimCompensationPayload{
		TenantID:          tenant.String(),
		ClaimBatch:        claim.Batch(),
		ClaimItem:         claim.Item(),
		ConclusionVersion: compensation.ConclusionVersion(),
		Sequence:          compensation.Sequence(),
		Currency:          compensation.Scope().Currency().String(),
		TotalMinor:        compensation.TotalMinor(),
		DecidedAt:         compensation.DecidedAt(),
	})
	if err != nil {
		return fmt.Errorf("hand off claim compensation: %w", err)
	}
	subject := strings.Join([]string{tenant.String(), claim.Batch(), claim.Item()}, "/")
	decision := subject + "/" + strconv.Itoa(compensation.Sequence())
	envelope := eventing.Envelope{
		SpecVersion:  eventing.SpecVersion,
		ID:           outboxintent.FingerprintEventID(claimCompensationEventIDPort, decision),
		Source:       saEventSource,
		Type:         claimCompensationDecidedEventType,
		Version:      1,
		Scope:        tenant.String(),
		Subject:      compensation.ID().String(),
		PartitionKey: string(outboxintent.FingerprintEventID(claimCompensationEventIDPort, subject)),
		OccurredAt:   compensation.DecidedAt(),
		RecordedAt:   recordedAt.UTC(),
		ContentType:  eventing.JSONContentType,
		Payload:      payload,
	}
	if err := outboxintent.EnqueueOnce(ctx, handoff.db, handoff.store, envelope); err != nil {
		return fmt.Errorf("hand off claim compensation: %w", err)
	}
	return nil
}
