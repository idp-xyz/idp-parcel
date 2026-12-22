package veinbox

import (
	"context"
	"fmt"

	bentoapp "go.idp.xyz/idp-bento-go/application"
	"go.idp.xyz/idp-bento-go/eventing"
	"go.idp.xyz/idp-bento-go/postgres/inbox"

	"go.idp.xyz/idp-parcel/internal/platform/inboxconsume"
)

const (
	// EffectiveDeliveryRevokedEventType 是本消费者认的事件类型：TF 撤销了一份签收。
	EffectiveDeliveryRevokedEventType eventing.EventType = "transport-fulfillment.effective-delivery.revoked"

	effectiveDeliveryRevocationConsumerName = "visibility-exception/derive-projection-from-delivery-revocation"
)

// RevokedEffectiveDeliveryHandler 是本消费者转交的处理方。
type RevokedEffectiveDeliveryHandler interface {
	HandleRevokedEffectiveDelivery(ctx context.Context, revoked RegisteredEffectiveDelivery) error
}

// EffectiveDeliveryRevocationConsumer 把TF 撤销了一份签收的信封推进消费门。载荷与形成那一封同形。
type EffectiveDeliveryRevocationConsumer struct {
	gate *inboxconsume.Gate[RegisteredEffectiveDelivery]
}

func NewEffectiveDeliveryRevocationConsumer(
	transactor bentoapp.Transactor,
	store *inbox.Store,
	handler RevokedEffectiveDeliveryHandler,
) (*EffectiveDeliveryRevocationConsumer, error) {
	if transactor == nil || store == nil || handler == nil {
		return nil, fmt.Errorf("visibility exception inbox: handle revoked effective delivery: a dependency is nil")
	}
	gate, err := inboxconsume.New(inboxconsume.Spec[RegisteredEffectiveDelivery]{
		Transactor:     transactor,
		Store:          store,
		Name:           effectiveDeliveryRevocationConsumerName,
		EventType:      EffectiveDeliveryRevokedEventType,
		Decode:         decodeRegisteredEffectiveDelivery,
		Handle:         handler.HandleRevokedEffectiveDelivery,
		UnexpectedType: "visibility exception inbox",
		HandleVerb:     "handle revoked effective delivery",
	})
	if err != nil {
		return nil, err
	}
	return &EffectiveDeliveryRevocationConsumer{gate: gate}, nil
}

// Consume 处理一份投递。舞步在 inboxconsume。
func (consumer *EffectiveDeliveryRevocationConsumer) Consume(ctx context.Context, envelope eventing.Envelope) error {
	return consumer.gate.Consume(ctx, envelope)
}
