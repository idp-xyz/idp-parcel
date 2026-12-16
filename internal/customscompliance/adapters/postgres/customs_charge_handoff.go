package postgres

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"go.idp.xyz/idp-bento-go/eventing"
	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/customscompliance/ports"
	"go.idp.xyz/idp-parcel/internal/platform/outboxintent"
)

// CustomsChargeFormedEventType 是「关务长出了一版报关收费发生项」那封引用式信封的类型，首版、失效版与重新成立的一版同一类。
// 消费方是结算，它按自己的惯例自写同一串；导出只为 cmd/parcel-dispatch 同时装配两边的用例对照两串相等。
const CustomsChargeFormedEventType = "customs-compliance.customs-charge.formed"

// CustomsChargeJudgedEventType 是「一个申报单元的报关费判断换了答案」那封引用式信封的类型；消费方与导出的理由同上。
const CustomsChargeJudgedEventType = "customs-compliance.customs-charge.judged"

// OutboxCustomsChargeHandoff 把发生项的引用写进 Outbox，实现 ports.CustomsChargeHandoff。
type OutboxCustomsChargeHandoff struct {
	db    *bentopg.DB
	store *outbox.Store
	clock ports.Clock
}

func NewOutboxCustomsChargeHandoff(db *bentopg.DB, store *outbox.Store, clock ports.Clock) (*OutboxCustomsChargeHandoff, error) {
	if db == nil {
		return nil, fmt.Errorf("customs compliance postgres: db is nil")
	}
	if store == nil {
		return nil, fmt.Errorf("customs compliance postgres: outbox store is nil")
	}
	if clock == nil {
		return nil, fmt.Errorf("customs compliance postgres: clock is nil")
	}
	return &OutboxCustomsChargeHandoff{db: db, store: store, clock: clock}, nil
}

var _ ports.CustomsChargeHandoff = (*OutboxCustomsChargeHandoff)(nil)

// customsChargePayload 恰是发生项的键三维，与运输收费发生项那一类信封同一个形状：结算两路共用一份译码。其余内容只有登记册
// 一处权威，消费方按键回读。
type customsChargePayload struct {
	TenantID   string `json:"tenantId"`
	Occurrence string `json:"occurrence"`
	Version    string `json:"version"`
}

// customsChargePartitionKey 取「租户/报关收费发生项」：同一条的首版、失效版与重新成立的一版排一条队。失效先于首版到达，结算就会
// 对着一份还没见过的成本去撤。
func customsChargePartitionKey(occurrence domain.CustomsChargeOccurrence) string {
	return occurrence.TenantID().String() + "/customs-charge/" + occurrence.Reference().String()
}

func (handoff *OutboxCustomsChargeHandoff) HandOffCustomsCharge(ctx context.Context, occurrence domain.CustomsChargeOccurrence) error {
	tenant, reference, version := occurrence.TenantID().String(), occurrence.Reference().String(), occurrence.Version().String()
	if tenant == "" || reference == "" || version == "" {
		return fmt.Errorf("hand off customs charge: occurrence key is required")
	}
	payload, err := json.Marshal(customsChargePayload{TenantID: tenant, Occurrence: reference, Version: version})
	if err != nil {
		return fmt.Errorf("hand off customs charge: %w", err)
	}
	now := handoff.clock.Now().UTC()
	envelope := eventing.Envelope{
		SpecVersion:  eventing.SpecVersion,
		ID:           outboxintent.FingerprintEventID("customs-charge-formed", tenant, reference, version),
		Source:       ccEventSource,
		Type:         CustomsChargeFormedEventType,
		Version:      1,
		Scope:        tenant,
		Subject:      reference,
		PartitionKey: customsChargePartitionKey(occurrence),
		OccurredAt:   now,
		RecordedAt:   now,
		ContentType:  eventing.JSONContentType,
		Payload:      payload,
	}
	if err := outboxintent.EnqueueOnce(ctx, handoff.db, handoff.store, envelope); err != nil {
		return fmt.Errorf("hand off customs charge: %w", err)
	}
	return nil
}

// customsChargeJudgedPayload 只指名哪一个申报单元：换成了什么答案由判断册答，消费方按此刻的读，晚到的信封因此不会带着旧答案。
type customsChargeJudgedPayload struct {
	TenantID string `json:"tenantId"`
	UnitID   string `json:"unitId"`
}

// customsChargeJudgedPartitionKey 取「租户/报关费判断/申报单元」，同一个单元的几次判断排一条队。
func customsChargeJudgedPartitionKey(judgement ports.CustomsChargeJudgement) string {
	return judgement.TenantID.String() + "/customs-charge-judgement/" + judgement.Unit.String()
}

func (handoff *OutboxCustomsChargeHandoff) HandOffCustomsChargeJudged(ctx context.Context, judgement ports.CustomsChargeJudgement) error {
	tenant, unit := judgement.TenantID.String(), judgement.Unit.String()
	if tenant == "" || unit == "" || judgement.JudgedAt.IsZero() {
		return fmt.Errorf("hand off customs charge judgement: the judged unit and time are required")
	}
	payload, err := json.Marshal(customsChargeJudgedPayload{TenantID: tenant, UnitID: unit})
	if err != nil {
		return fmt.Errorf("hand off customs charge judgement: %w", err)
	}
	at := judgement.JudgedAt.UTC()
	envelope := eventing.Envelope{
		SpecVersion:  eventing.SpecVersion,
		ID:           outboxintent.FingerprintEventID("customs-charge-judged", tenant, unit, at.Format(time.RFC3339Nano)),
		Source:       ccEventSource,
		Type:         CustomsChargeJudgedEventType,
		Version:      1,
		Scope:        tenant,
		Subject:      unit,
		PartitionKey: customsChargeJudgedPartitionKey(judgement),
		OccurredAt:   at,
		RecordedAt:   at,
		ContentType:  eventing.JSONContentType,
		Payload:      payload,
	}
	if err := outboxintent.EnqueueOnce(ctx, handoff.db, handoff.store, envelope); err != nil {
		return fmt.Errorf("hand off customs charge judgement: %w", err)
	}
	return nil
}
