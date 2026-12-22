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
	// FinalOutcomeRevokedEventType 是本消费者认的事件类型：PS 的一版终局失效。
	FinalOutcomeRevokedEventType eventing.EventType = "parcel-shipment.final-outcome.revoked"

	finalOutcomeRevocationConsumerName = "visibility-exception/derive-projection-from-final-outcome-revocation"
)

// RevokedFinalOutcomeHandler 是本消费者转交的处理方。
type RevokedFinalOutcomeHandler interface {
	HandleRevokedFinalOutcome(ctx context.Context, revoked FormedFinalOutcome) error
}

// FinalOutcomeRevocationConsumer 把PS 的一版终局失效的信封推进消费门。载荷与形成那一封同形。
type FinalOutcomeRevocationConsumer struct {
	gate *inboxconsume.Gate[FormedFinalOutcome]
}

func NewFinalOutcomeRevocationConsumer(
	transactor bentoapp.Transactor,
	store *inbox.Store,
	handler RevokedFinalOutcomeHandler,
) (*FinalOutcomeRevocationConsumer, error) {
	if transactor == nil || store == nil || handler == nil {
		return nil, fmt.Errorf("visibility exception inbox: handle revoked final outcome: a dependency is nil")
	}
	gate, err := inboxconsume.New(inboxconsume.Spec[FormedFinalOutcome]{
		Transactor:     transactor,
		Store:          store,
		Name:           finalOutcomeRevocationConsumerName,
		EventType:      FinalOutcomeRevokedEventType,
		Decode:         decodeFormedFinalOutcome,
		Handle:         handler.HandleRevokedFinalOutcome,
		UnexpectedType: "visibility exception inbox",
		HandleVerb:     "handle revoked final outcome",
	})
	if err != nil {
		return nil, err
	}
	return &FinalOutcomeRevocationConsumer{gate: gate}, nil
}

// Consume 处理一份投递。舞步在 inboxconsume。
func (consumer *FinalOutcomeRevocationConsumer) Consume(ctx context.Context, envelope eventing.Envelope) error {
	return consumer.gate.Consume(ctx, envelope)
}
