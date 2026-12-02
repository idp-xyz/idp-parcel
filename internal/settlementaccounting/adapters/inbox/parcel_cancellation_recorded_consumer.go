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

// parcelCancellationRecordedConsumerName 是本消费者在 inbox 键上的稳定名。同一封取消信封在仓配开关打开时还投给仓配
// （扇出），两路各记各的 inbox 账。
const parcelCancellationRecordedConsumerName = "settlement-accounting/release-occupation-share-on-parcel-cancellation"

// ParcelCancellationRecordedEventType 是本消费者认的事件类型：parcel-shipment 落下一份取消判断（取消成立、转待处置或
// 被拒）后交出的信封。字符串由消费方自己写出，与 PS 交出的是否相等由 cmd/parcel-dispatch 的真路由表用例钉。
const ParcelCancellationRecordedEventType eventing.EventType = "parcel-shipment.parcel-cancellation.recorded"

// RecordedParcelCancellation 是译码后的取消键引用。信封只带键：这一份判断是不是成立了的取消、此刻还算不算有效，都按包裹
// 回读取消册再判，信封上没有也不该有。
type RecordedParcelCancellation struct {
	TenantID   string
	RequestKey string
	Parcel     string
}

// RecordedParcelCancellationHandler 是本消费者转交的处理方。真实装配接 adapters/parcelshipment 的
// ReleaseShareOnCancellationAdapter。
type RecordedParcelCancellationHandler interface {
	HandleRecordedParcelCancellation(ctx context.Context, recorded RecordedParcelCancellation) error
}

// ParcelCancellationRecordedConsumer 把 PS 取消信封推进消费门：已受理委托下一件包裹取消了，放掉它在接受前占用里的份额。
type ParcelCancellationRecordedConsumer struct {
	gate *inboxconsume.Gate[RecordedParcelCancellation]
}

func NewParcelCancellationRecordedConsumer(
	transactor bentoapp.Transactor,
	store *inbox.Store,
	handler RecordedParcelCancellationHandler,
) (*ParcelCancellationRecordedConsumer, error) {
	if transactor == nil {
		return nil, fmt.Errorf("settlement accounting inbox: transactor is nil")
	}
	if store == nil {
		return nil, fmt.Errorf("settlement accounting inbox: inbox store is nil")
	}
	if handler == nil {
		return nil, fmt.Errorf("settlement accounting inbox: handler is nil")
	}
	gate, err := inboxconsume.New(inboxconsume.Spec[RecordedParcelCancellation]{
		Transactor:     transactor,
		Store:          store,
		Name:           parcelCancellationRecordedConsumerName,
		EventType:      ParcelCancellationRecordedEventType,
		Decode:         decodeRecordedParcelCancellation,
		Handle:         handler.HandleRecordedParcelCancellation,
		UnexpectedType: "settlement accounting inbox",
		HandleVerb:     "release occupation share on parcel cancellation",
	})
	if err != nil {
		return nil, err
	}
	return &ParcelCancellationRecordedConsumer{gate: gate}, nil
}

func (consumer *ParcelCancellationRecordedConsumer) Consume(ctx context.Context, envelope eventing.Envelope) error {
	return consumer.gate.Consume(ctx, envelope)
}

// decodeRecordedParcelCancellation 译载荷。三维缺一即毒丸：键不全，回读不到是哪一件的哪一份判断。
func decodeRecordedParcelCancellation(payload []byte) (RecordedParcelCancellation, error) {
	var body struct {
		TenantID   string `json:"tenantId"`
		RequestKey string `json:"requestKey"`
		Parcel     string `json:"parcel"`
	}
	if err := json.Unmarshal(payload, &body); err != nil {
		return RecordedParcelCancellation{}, fmt.Errorf("%w: %v", ErrPoisonEnvelope, err)
	}
	if body.TenantID == "" || body.RequestKey == "" || body.Parcel == "" {
		return RecordedParcelCancellation{}, fmt.Errorf("%w: missing cancellation key fields", ErrPoisonEnvelope)
	}
	return RecordedParcelCancellation{TenantID: body.TenantID, RequestKey: body.RequestKey, Parcel: body.Parcel}, nil
}
