package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"
	"time"

	"go.idp.xyz/idp-bento-go/eventing"
	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	"go.idp.xyz/idp-parcel/internal/platform/outboxintent"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
)

// recoveryResponseEventType 是对方对一项追偿下了定论的事件类型。
const recoveryResponseEventType = "visibility-exception.recovery-response.recorded"

// OutboxRecoveryResponseHandoff 实现 ports.RecoveryResponseHandoff：把对方最近一次定论写进 Outbox，与答复同一笔事务。
type OutboxRecoveryResponseHandoff struct {
	db    *bentopg.DB
	store *outbox.Store
}

func NewOutboxRecoveryResponseHandoff(db *bentopg.DB, store *outbox.Store) (*OutboxRecoveryResponseHandoff, error) {
	if db == nil || store == nil {
		return nil, fmt.Errorf("visibility exception postgres: recovery response handoff dependency is nil")
	}
	return &OutboxRecoveryResponseHandoff{db: db, store: store}, nil
}

var _ ports.RecoveryResponseHandoff = (*OutboxRecoveryResponseHandoff)(nil)

// recoveryResponsePayload 带齐结算要记的格，它不回头来读追偿的库。response 是这一项里的第几次答复：分区保序，重投时结算凭它认得出
// 哪一次更新。拒赔时没有金额三格。
type recoveryResponsePayload struct {
	TenantID       string `json:"tenantId"`
	Matter         string `json:"matter"`
	Parcel         string `json:"parcel"`
	Counterparty   string `json:"counterparty"`
	LegalEntity    string `json:"legalEntity"`
	Response       int    `json:"response"`
	Answer         string `json:"answer"`
	Reference      string `json:"reference"`
	Currency       string `json:"currency,omitempty"`
	AcceptedMinor  int64  `json:"acceptedMinor,omitempty"`
	AmountSequence int    `json:"amountSequence,omitempty"`
	RespondedAt    string `json:"respondedAt"`
}

// HandOffRecoveryResponse 入队。信封 ID 由（租户，事项，第几次答复）认领：同一次答复重放是同一封。还没有定论就叫它是装配缺陷。
func (handoff *OutboxRecoveryResponseHandoff) HandOffRecoveryResponse(
	ctx context.Context,
	tenant domain.TenantID,
	matter *domain.RecoveryMatter,
) error {
	if matter == nil || tenant.String() == "" {
		return fmt.Errorf("hand off recovery response: tenant and matter are required")
	}
	responses := matter.Responses()
	number := len(responses)
	for number > 0 && !responses[number-1].Answer.Decides() {
		number--
	}
	if number == 0 {
		return fmt.Errorf("hand off recovery response: matter %s has no verdict", matter.ID())
	}
	verdict := responses[number-1]
	payload, err := json.Marshal(recoveryResponsePayload{
		TenantID: tenant.String(), Matter: matter.ID().String(), Parcel: matter.Parcel().String(),
		Counterparty: matter.Counterparty().String(), LegalEntity: matter.LegalEntity().String(),
		Response: number, Answer: verdict.Answer.String(), Reference: verdict.Reference,
		Currency: verdict.Currency, AcceptedMinor: verdict.AcceptedMinor, AmountSequence: verdict.AmountSequence,
		RespondedAt: verdict.RespondedAt.Format(time.RFC3339Nano),
	})
	if err != nil {
		return fmt.Errorf("hand off recovery response: %w", err)
	}
	envelope := eventing.Envelope{
		SpecVersion:  eventing.SpecVersion,
		ID:           outboxintent.FingerprintEventID("recovery-response", tenant.String(), matter.ID().String(), strconv.Itoa(number)),
		Source:       veEventSource,
		Type:         recoveryResponseEventType,
		Version:      1,
		Scope:        tenant.String(),
		Subject:      matter.ID().String(),
		PartitionKey: tenant.String() + "/" + matter.ID().String(),
		OccurredAt:   verdict.RespondedAt,
		RecordedAt:   verdict.RecordedAt,
		ContentType:  eventing.JSONContentType,
		Payload:      payload,
	}
	if err := outboxintent.EnqueueOnce(ctx, handoff.db, handoff.store, envelope); err != nil {
		return fmt.Errorf("hand off recovery response: %w", err)
	}
	return nil
}
