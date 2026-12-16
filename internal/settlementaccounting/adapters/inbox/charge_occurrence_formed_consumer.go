package sainbox

import (
	"context"
	"encoding/json"
	"fmt"

	bentoapp "go.idp.xyz/idp-bento-go/application"
	"go.idp.xyz/idp-bento-go/eventing"
	"go.idp.xyz/idp-bento-go/postgres/inbox"

	"go.idp.xyz/idp-parcel/internal/platform/inboxconsume"
)

// chargeOccurrenceFormedConsumerName 是本消费者在 inbox 键上的稳定名。
const chargeOccurrenceFormedConsumerName = "settlement-accounting/request-buy-evaluation-on-occurrence-formed"

// ChargeOccurrenceFormedEventType 是本消费者认的事件类型：运输履约登记一份运输收费发生项之后交出的信封（ADR-0208）。
// 字符串由消费方自己写出，不 import 生产方（ADR-0025）；消费者可以先于生产方登路由（ADR-0049）。两串相等只能由同时装配
// 两边、用生产方真交接口入队的 cmd/parcel-dispatch 真库用例钉住——按本消费者认的载荷形状手工入队的用例钉不住它。
const ChargeOccurrenceFormedEventType eventing.EventType = "transport-fulfillment.charge-occurrence.formed"

// CustomsChargeFormedEventType 是关务长出一版报关收费发生项之后交出的信封：与运输收费发生项同一个载荷形状、同一条处理路，只是
// 发生项登在关务那一侧。两类信封各占一条消费者，账各记各的。
const CustomsChargeFormedEventType eventing.EventType = "customs-compliance.customs-charge.formed"

// customsChargeFormedConsumerName 是报关收费那一路在 inbox 键上的稳定名。
const customsChargeFormedConsumerName = "settlement-accounting/request-buy-evaluation-on-customs-charge-formed"

// FormedChargeOccurrence 是译码后的发生项引用，恰是提供方登记册的键（租户、发生项、有效性版本）。原因、业务时间、
// 协议、成员一样都不收：它们只有登记册一处权威，处理方按键回读，信封上抄一份就是第二处。
type FormedChargeOccurrence struct {
	TenantID   string
	Occurrence string
	Version    string
}

// FormedChargeOccurrenceHandler 是本消费者转交的处理方。运输收费那一路接 adapters/transportfulfillment 的
// RequestOnChargeOccurrenceFormedAdapter，报关收费那一路接 adapters/customscompliance 的 RequestOnCustomsChargeFormedAdapter。
type FormedChargeOccurrenceHandler interface {
	HandleFormedChargeOccurrence(ctx context.Context, formed FormedChargeOccurrence) error
}

// ChargeOccurrenceFormedConsumer 把发生项已形成信封推进消费门。
type ChargeOccurrenceFormedConsumer struct {
	gate *inboxconsume.Gate[FormedChargeOccurrence]
}

func NewChargeOccurrenceFormedConsumer(
	transactor bentoapp.Transactor,
	store *inbox.Store,
	handler FormedChargeOccurrenceHandler,
) (*ChargeOccurrenceFormedConsumer, error) {
	return newChargeOccurrenceFormedConsumer(transactor, store, handler, chargeOccurrenceFormedConsumerName, ChargeOccurrenceFormedEventType)
}

// NewCustomsChargeFormedConsumer 是报关收费发生项的那一条。
func NewCustomsChargeFormedConsumer(
	transactor bentoapp.Transactor,
	store *inbox.Store,
	handler FormedChargeOccurrenceHandler,
) (*ChargeOccurrenceFormedConsumer, error) {
	return newChargeOccurrenceFormedConsumer(transactor, store, handler, customsChargeFormedConsumerName, CustomsChargeFormedEventType)
}

func newChargeOccurrenceFormedConsumer(
	transactor bentoapp.Transactor,
	store *inbox.Store,
	handler FormedChargeOccurrenceHandler,
	name string,
	event eventing.EventType,
) (*ChargeOccurrenceFormedConsumer, error) {
	if transactor == nil {
		return nil, fmt.Errorf("settlement accounting inbox: transactor is nil")
	}
	if store == nil {
		return nil, fmt.Errorf("settlement accounting inbox: inbox store is nil")
	}
	if handler == nil {
		return nil, fmt.Errorf("settlement accounting inbox: handler is nil")
	}
	gate, err := inboxconsume.New(inboxconsume.Spec[FormedChargeOccurrence]{
		Transactor:     transactor,
		Store:          store,
		Name:           name,
		EventType:      event,
		Decode:         decodeFormedChargeOccurrence,
		Handle:         handler.HandleFormedChargeOccurrence,
		UnexpectedType: "settlement accounting inbox",
		HandleVerb:     "handle formed charge occurrence",
	})
	if err != nil {
		return nil, err
	}
	return &ChargeOccurrenceFormedConsumer{gate: gate}, nil
}

func (consumer *ChargeOccurrenceFormedConsumer) Consume(ctx context.Context, envelope eventing.Envelope) error {
	return consumer.gate.Consume(ctx, envelope)
}

// decodeFormedChargeOccurrence 译载荷。三维缺一即毒丸：处理方按整键回读，缺一维永远取不着那一行。版本尤其不给缺省
// ——更正换版本、两代共存，按两维读「当前版」会把更正与原发生项叠成一次查找。
func decodeFormedChargeOccurrence(payload []byte) (FormedChargeOccurrence, error) {
	var body struct {
		TenantID   string `json:"tenantId"`
		Occurrence string `json:"occurrence"`
		Version    string `json:"version"`
	}
	if err := json.Unmarshal(payload, &body); err != nil {
		return FormedChargeOccurrence{}, fmt.Errorf("%w: %v", ErrPoisonEnvelope, err)
	}
	if body.TenantID == "" || body.Occurrence == "" || body.Version == "" {
		return FormedChargeOccurrence{}, fmt.Errorf("%w: missing charge occurrence key fields", ErrPoisonEnvelope)
	}
	return FormedChargeOccurrence{
		TenantID:   body.TenantID,
		Occurrence: body.Occurrence,
		Version:    body.Version,
	}, nil
}
