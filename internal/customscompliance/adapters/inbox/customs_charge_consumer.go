package ccinbox

import (
	"context"
	"encoding/json"
	"fmt"

	bentoapp "go.idp.xyz/idp-bento-go/application"
	"go.idp.xyz/idp-bento-go/eventing"
	"go.idp.xyz/idp-bento-go/postgres/inbox"

	"go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	"go.idp.xyz/idp-parcel/internal/platform/inboxconsume"
)

// customsChargeConsumerName 是本消费者在 inbox 键上的稳定名。它与 VE 投影消费同一类信封，各记各的账。
const customsChargeConsumerName = "customs-compliance/judge-customs-charge-on-result"

// ExternalResultReceivedEventType 是本消费者认的事件类型：本上下文收下一份外部结果之后交出的信封。字符串由消费方自己写出，与
// 提供方是否相等由 cmd/parcel-dispatch 的真库装配用例钉。
const ExternalResultReceivedEventType eventing.EventType = "customs-compliance.external-result.received"

type receivedResult struct {
	TenantID string
	SourceID string
}

// CustomsChargeOnResult 是本消费者转交的那一口（application.JudgeCustomsChargeOnResultHandler）。
type CustomsChargeOnResult interface {
	Handle(ctx context.Context, tenant domain.TenantID, source string) error
}

// CustomsChargeConsumer 把外部结果已收信封推进消费门，交给报关费重判。
type CustomsChargeConsumer struct {
	gate *inboxconsume.Gate[receivedResult]
}

func NewCustomsChargeConsumer(
	transactor bentoapp.Transactor,
	store *inbox.Store,
	judge CustomsChargeOnResult,
) (*CustomsChargeConsumer, error) {
	if transactor == nil || store == nil || judge == nil {
		return nil, fmt.Errorf("customs compliance inbox: customs charge consumer dependency is nil")
	}
	gate, err := inboxconsume.New(inboxconsume.Spec[receivedResult]{
		Transactor: transactor,
		Store:      store,
		Name:       customsChargeConsumerName,
		EventType:  ExternalResultReceivedEventType,
		Decode:     decodeReceivedResult,
		Handle: func(ctx context.Context, received receivedResult) error {
			tenant, err := domain.NewTenantID(received.TenantID)
			if err != nil {
				return fmt.Errorf("%w: tenant: %v", ErrPoisonEnvelope, err)
			}
			return judge.Handle(ctx, tenant, received.SourceID)
		},
		UnexpectedType: "customs compliance inbox",
		HandleVerb:     "judge the customs charge",
	})
	if err != nil {
		return nil, err
	}
	return &CustomsChargeConsumer{gate: gate}, nil
}

func (consumer *CustomsChargeConsumer) Consume(ctx context.Context, envelope eventing.Envelope) error {
	return consumer.gate.Consume(ctx, envelope)
}

func decodeReceivedResult(payload []byte) (receivedResult, error) {
	var body struct {
		TenantID string `json:"tenantId"`
		SourceID string `json:"sourceId"`
	}
	if err := json.Unmarshal(payload, &body); err != nil {
		return receivedResult{}, fmt.Errorf("%w: %v", ErrPoisonEnvelope, err)
	}
	if body.TenantID == "" || body.SourceID == "" {
		return receivedResult{}, fmt.Errorf("%w: missing external result reference fields", ErrPoisonEnvelope)
	}
	return receivedResult{TenantID: body.TenantID, SourceID: body.SourceID}, nil
}
