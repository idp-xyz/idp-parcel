package veinbox

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	bentoapp "go.idp.xyz/idp-bento-go/application"
	"go.idp.xyz/idp-bento-go/eventing"
	"go.idp.xyz/idp-bento-go/postgres/inbox"

	"go.idp.xyz/idp-parcel/internal/platform/inboxconsume"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
)

// claimCompensationConsumerName 是本消费者在 inbox 键上的稳定名；改名等于换消费者。
const claimCompensationConsumerName = "visibility-exception/record-claim-compensation"

// ClaimCompensationDecidedEventType 是本消费者认的事件类型：结算核定了一项索赔的赔付。消费方自己写出这个字符串，不导入
// 提供方 outbox 适配器的未导出常量。
const ClaimCompensationDecidedEventType eventing.EventType = "settlement-accounting.claim-compensation.decided"

// decidedClaimCompensation 是译码后的一次核定。信里带齐了要记的格，不回头去读结算的库。
type decidedClaimCompensation struct {
	tenant       domain.TenantID
	batch        domain.ClaimBatchReference
	item         domain.ClaimItemID
	compensation domain.ClaimCompensation
}

// ClaimCompensationConsumer 把结算核定的赔付记到索赔项名下，这一项就不再等核定。
type ClaimCompensationConsumer struct {
	gate *inboxconsume.Gate[decidedClaimCompensation]
}

func NewClaimCompensationConsumer(
	transactor bentoapp.Transactor,
	store *inbox.Store,
	register ports.ClaimCompensationRegister,
) (*ClaimCompensationConsumer, error) {
	if transactor == nil || store == nil || register == nil {
		return nil, fmt.Errorf("visibility exception inbox: claim compensation consumer dependency is nil")
	}
	gate, err := inboxconsume.New(inboxconsume.Spec[decidedClaimCompensation]{
		Transactor: transactor,
		Store:      store,
		Name:       claimCompensationConsumerName,
		EventType:  ClaimCompensationDecidedEventType,
		Decode:     decodeDecidedClaimCompensation,
		Handle: func(ctx context.Context, decided decidedClaimCompensation) error {
			return register.RecordClaimCompensation(ctx, decided.tenant, decided.batch, decided.item, decided.compensation)
		},
		UnexpectedType: "visibility exception inbox",
		HandleVerb:     "record claim compensation",
	})
	if err != nil {
		return nil, err
	}
	return &ClaimCompensationConsumer{gate: gate}, nil
}

// Consume 处理一份投递。舞步在 inboxconsume。
func (consumer *ClaimCompensationConsumer) Consume(ctx context.Context, envelope eventing.Envelope) error {
	return consumer.gate.Consume(ctx, envelope)
}

// decodeDecidedClaimCompensation 译载荷。缺一格或数不成立即毒丸：重投同样内容不会长出字段来。
func decodeDecidedClaimCompensation(payload []byte) (decidedClaimCompensation, error) {
	var body struct {
		TenantID          string    `json:"tenantId"`
		ClaimBatch        string    `json:"claimBatch"`
		ClaimItem         string    `json:"claimItem"`
		ConclusionVersion int       `json:"conclusionVersion"`
		Sequence          int       `json:"sequence"`
		Currency          string    `json:"currency"`
		TotalMinor        int64     `json:"totalMinor"`
		DecidedAt         time.Time `json:"decidedAt"`
	}
	if err := json.Unmarshal(payload, &body); err != nil {
		return decidedClaimCompensation{}, fmt.Errorf("%w: %v", ErrPoisonEnvelope, err)
	}
	var (
		decided decidedClaimCompensation
		err     error
	)
	if decided.tenant, err = domain.NewTenantID(body.TenantID); err != nil {
		return decidedClaimCompensation{}, fmt.Errorf("%w: %v", ErrPoisonEnvelope, err)
	}
	if decided.batch, err = domain.NewClaimBatchReference(body.ClaimBatch); err != nil {
		return decidedClaimCompensation{}, fmt.Errorf("%w: %v", ErrPoisonEnvelope, err)
	}
	if decided.item, err = domain.NewClaimItemID(body.ClaimItem); err != nil {
		return decidedClaimCompensation{}, fmt.Errorf("%w: %v", ErrPoisonEnvelope, err)
	}
	decided.compensation, err = domain.NewClaimCompensation(
		body.Sequence, body.ConclusionVersion, body.Currency, body.TotalMinor, body.DecidedAt)
	if err != nil {
		return decidedClaimCompensation{}, fmt.Errorf("%w: %v", ErrPoisonEnvelope, err)
	}
	return decided, nil
}
