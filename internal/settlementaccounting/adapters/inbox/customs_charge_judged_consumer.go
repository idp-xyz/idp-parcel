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

// customsChargeJudgedConsumerName 是本消费者在 inbox 键上的稳定名。
const customsChargeJudgedConsumerName = "settlement-accounting/rederive-direct-operating-on-customs-charge-judged"

// CustomsChargeJudgedEventType 是本消费者认的事件类型：关务判一个申报单元的报关费、答案与上次不同之后交出的信封。串由消费方自写，
// 与提供方是否相等由 cmd/parcel-dispatch 的真库装配用例钉。
const CustomsChargeJudgedEventType eventing.EventType = "customs-compliance.customs-charge.judged"

// JudgedCustomsCharge 只指名哪一个申报单元。换成了什么答案由处理方按此刻的判断册读，信封上不抄。
type JudgedCustomsCharge struct {
	TenantID string
	UnitID   string
}

// JudgedCustomsChargeHandler 是本消费者转交的处理方。真实装配接 adapters/customscompliance 的 RederiveOnCustomsChargeJudgedAdapter。
type JudgedCustomsChargeHandler interface {
	HandleJudgedCustomsCharge(ctx context.Context, judged JudgedCustomsCharge) error
}

// CustomsChargeJudgedConsumer 把「报关费判断换了答案」的信封推进消费门，交给重算直接成本毛利的那一路。
type CustomsChargeJudgedConsumer struct {
	gate *inboxconsume.Gate[JudgedCustomsCharge]
}

func NewCustomsChargeJudgedConsumer(
	transactor bentoapp.Transactor,
	store *inbox.Store,
	handler JudgedCustomsChargeHandler,
) (*CustomsChargeJudgedConsumer, error) {
	if transactor == nil || store == nil || handler == nil {
		return nil, fmt.Errorf("settlement accounting inbox: customs charge judged consumer dependency is nil")
	}
	gate, err := inboxconsume.New(inboxconsume.Spec[JudgedCustomsCharge]{
		Transactor:     transactor,
		Store:          store,
		Name:           customsChargeJudgedConsumerName,
		EventType:      CustomsChargeJudgedEventType,
		Decode:         decodeJudgedCustomsCharge,
		Handle:         handler.HandleJudgedCustomsCharge,
		UnexpectedType: "settlement accounting inbox",
		HandleVerb:     "rederive direct operating on judged customs charge",
	})
	if err != nil {
		return nil, err
	}
	return &CustomsChargeJudgedConsumer{gate: gate}, nil
}

func (consumer *CustomsChargeJudgedConsumer) Consume(ctx context.Context, envelope eventing.Envelope) error {
	return consumer.gate.Consume(ctx, envelope)
}

func decodeJudgedCustomsCharge(payload []byte) (JudgedCustomsCharge, error) {
	var body struct {
		TenantID string `json:"tenantId"`
		UnitID   string `json:"unitId"`
	}
	if err := json.Unmarshal(payload, &body); err != nil {
		return JudgedCustomsCharge{}, fmt.Errorf("%w: %v", ErrPoisonEnvelope, err)
	}
	if body.TenantID == "" || body.UnitID == "" {
		return JudgedCustomsCharge{}, fmt.Errorf("%w: missing judged customs charge key fields", ErrPoisonEnvelope)
	}
	return JudgedCustomsCharge{TenantID: body.TenantID, UnitID: body.UnitID}, nil
}
