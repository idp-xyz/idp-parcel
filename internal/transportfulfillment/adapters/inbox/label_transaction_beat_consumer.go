package tfinbox

import (
	"context"
	"encoding/json"
	"fmt"

	bentoapp "go.idp.xyz/idp-bento-go/application"
	"go.idp.xyz/idp-bento-go/eventing"
	"go.idp.xyz/idp-bento-go/postgres/inbox"

	"go.idp.xyz/idp-parcel/internal/platform/inboxconsume"
)

// AdoptIssuedCredentialsConsumerName 是本消费者在 inbox 键上的稳定名。同一封信还投给 parcel-shipment 自己的面单服务终局
// 判断，inbox 键按（消费者名 + 来源 + 事件 ID）认领，共名会把对方的投递当重复跳过。
const AdoptIssuedCredentialsConsumerName = "transport-fulfillment/adopt-issued-carrier-credentials"

// LabelTransactionBeatEventType 与 parcel-shipment 在面单交易定案与后续动作两拍交出的那一串同字面。串在本包写出，不导入
// 提供方的常量；两串由 cmd/parcel-dispatch 的 TestAnAcceptedLabelResultRegistersTheChannelNumberAsACarrierCredential 钉住。
const LabelTransactionBeatEventType eventing.EventType = "parcel-shipment.label-transaction.judgment-due"

// LabelTransactionBeat 是译码后的一拍：只取租户与包裹。信封上另带交易、版本与哪一拍，本路不读——凭证按那件包裹此刻
// 的号对齐，不按这一拍说了什么。
type LabelTransactionBeat struct {
	TenantID string
	Parcel   string
}

// LabelTransactionBeatHandler 是本消费者转交的处理方。真实装配接 adapters/parcelshipment 的
// AdoptIssuedCredentialsOnLabelBeat。
type LabelTransactionBeatHandler interface {
	HandleLabelTransactionBeat(ctx context.Context, beat LabelTransactionBeat) error
}

// LabelTransactionBeatConsumer 把面单交易的一拍交给凭证对齐。
type LabelTransactionBeatConsumer struct {
	gate *inboxconsume.Gate[LabelTransactionBeat]
}

func NewLabelTransactionBeatConsumer(
	transactor bentoapp.Transactor,
	store *inbox.Store,
	handler LabelTransactionBeatHandler,
) (*LabelTransactionBeatConsumer, error) {
	if transactor == nil || store == nil || handler == nil {
		return nil, fmt.Errorf("transport fulfillment inbox: label transaction beat consumer is missing a dependency")
	}
	gate, err := inboxconsume.New(inboxconsume.Spec[LabelTransactionBeat]{
		Transactor:     transactor,
		Store:          store,
		Name:           AdoptIssuedCredentialsConsumerName,
		EventType:      LabelTransactionBeatEventType,
		Decode:         decodeLabelTransactionBeat,
		Handle:         handler.HandleLabelTransactionBeat,
		UnexpectedType: "transport fulfillment inbox",
		HandleVerb:     "adopt the carrier credentials issued for the parcel",
	})
	if err != nil {
		return nil, err
	}
	return &LabelTransactionBeatConsumer{gate: gate}, nil
}

func (consumer *LabelTransactionBeatConsumer) Consume(ctx context.Context, envelope eventing.Envelope) error {
	return consumer.gate.Consume(ctx, envelope)
}

// decodeLabelTransactionBeat 译载荷。租户或包裹缺一即毒信封：重投同样内容不会长出字段。
func decodeLabelTransactionBeat(payload []byte) (LabelTransactionBeat, error) {
	var body struct {
		TenantID string `json:"tenantId"`
		Parcel   string `json:"parcel"`
	}
	if err := json.Unmarshal(payload, &body); err != nil {
		return LabelTransactionBeat{}, fmt.Errorf("%w: %v", ErrPoisonEnvelope, err)
	}
	if body.TenantID == "" || body.Parcel == "" {
		return LabelTransactionBeat{}, fmt.Errorf("%w: missing label transaction beat fields", ErrPoisonEnvelope)
	}
	return LabelTransactionBeat{TenantID: body.TenantID, Parcel: body.Parcel}, nil
}
