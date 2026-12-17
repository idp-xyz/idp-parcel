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
)

// 两个消费者名是 inbox 键上的稳定名；改名等于换消费者。
const (
	recoveryAmountConsumerName     = "visibility-exception/record-recovery-amount"
	recoveryCollectionConsumerName = "visibility-exception/record-recovery-collection"
)

// 结算交出的两种事件。消费方自己写出这两个字符串，不导入提供方 outbox 适配器的未导出常量。
const (
	RecoveryAmountDecidedEventType eventing.EventType = "settlement-accounting.recovery-amount.decided"
	RecoveryCollectedEventType     eventing.EventType = "settlement-accounting.recovery-acknowledgement.collected"
)

// RecoveryLedger 把结算告诉的两个数记到追偿事项上；实现是 application.RecoveryLedger。
type RecoveryLedger interface {
	LearnAmount(ctx context.Context, tenant domain.TenantID, id domain.RecoveryMatterID, amount domain.RecoveryAmount) error
	LearnCollection(ctx context.Context, tenant domain.TenantID, id domain.RecoveryMatterID, collection domain.RecoveryCollection) error
}

type decidedRecoveryAmount struct {
	tenant domain.TenantID
	matter domain.RecoveryMatterID
	amount domain.RecoveryAmount
}

// RecoveryAmountConsumer 把结算核定的应追偿金额记到事项上，它就不再等核定。
type RecoveryAmountConsumer struct {
	gate *inboxconsume.Gate[decidedRecoveryAmount]
}

func NewRecoveryAmountConsumer(transactor bentoapp.Transactor, store *inbox.Store, ledger RecoveryLedger) (*RecoveryAmountConsumer, error) {
	if transactor == nil || store == nil || ledger == nil {
		return nil, fmt.Errorf("visibility exception inbox: recovery amount consumer dependency is nil")
	}
	gate, err := inboxconsume.New(inboxconsume.Spec[decidedRecoveryAmount]{
		Transactor: transactor,
		Store:      store,
		Name:       recoveryAmountConsumerName,
		EventType:  RecoveryAmountDecidedEventType,
		Decode:     decodeDecidedRecoveryAmount,
		Handle: func(ctx context.Context, decided decidedRecoveryAmount) error {
			return ledger.LearnAmount(ctx, decided.tenant, decided.matter, decided.amount)
		},
		UnexpectedType: "visibility exception inbox",
		HandleVerb:     "record recovery amount",
	})
	if err != nil {
		return nil, err
	}
	return &RecoveryAmountConsumer{gate: gate}, nil
}

// Consume 处理一份投递。舞步在 inboxconsume。
func (consumer *RecoveryAmountConsumer) Consume(ctx context.Context, envelope eventing.Envelope) error {
	return consumer.gate.Consume(ctx, envelope)
}

// decodeDecidedRecoveryAmount 译载荷。缺一格或数不成立即毒丸：重投同样内容不会长出字段来。
func decodeDecidedRecoveryAmount(payload []byte) (decidedRecoveryAmount, error) {
	var body struct {
		TenantID   string    `json:"tenantId"`
		Matter     string    `json:"matter"`
		Sequence   int       `json:"sequence"`
		Currency   string    `json:"currency"`
		TotalMinor int64     `json:"totalMinor"`
		DecidedAt  time.Time `json:"decidedAt"`
	}
	if err := json.Unmarshal(payload, &body); err != nil {
		return decidedRecoveryAmount{}, fmt.Errorf("%w: %v", ErrPoisonEnvelope, err)
	}
	tenant, matter, err := recoveryOf(body.TenantID, body.Matter)
	if err != nil {
		return decidedRecoveryAmount{}, err
	}
	if body.Sequence <= 0 || body.Currency == "" || body.TotalMinor <= 0 || body.DecidedAt.IsZero() {
		return decidedRecoveryAmount{}, fmt.Errorf("%w: recovery amount is incomplete", ErrPoisonEnvelope)
	}
	return decidedRecoveryAmount{tenant: tenant, matter: matter, amount: domain.RecoveryAmount{
		Sequence: body.Sequence, Currency: body.Currency, TotalMinor: body.TotalMinor, DecidedAt: body.DecidedAt,
	}}, nil
}

type collectedRecovery struct {
	tenant     domain.TenantID
	matter     domain.RecoveryMatterID
	collection domain.RecoveryCollection
}

// RecoveryCollectionConsumer 把已经收到多少记到事项上，收齐了它就结得了。
type RecoveryCollectionConsumer struct {
	gate *inboxconsume.Gate[collectedRecovery]
}

func NewRecoveryCollectionConsumer(transactor bentoapp.Transactor, store *inbox.Store, ledger RecoveryLedger) (*RecoveryCollectionConsumer, error) {
	if transactor == nil || store == nil || ledger == nil {
		return nil, fmt.Errorf("visibility exception inbox: recovery collection consumer dependency is nil")
	}
	gate, err := inboxconsume.New(inboxconsume.Spec[collectedRecovery]{
		Transactor: transactor,
		Store:      store,
		Name:       recoveryCollectionConsumerName,
		EventType:  RecoveryCollectedEventType,
		Decode:     decodeCollectedRecovery,
		Handle: func(ctx context.Context, collected collectedRecovery) error {
			return ledger.LearnCollection(ctx, collected.tenant, collected.matter, collected.collection)
		},
		UnexpectedType: "visibility exception inbox",
		HandleVerb:     "record recovery collection",
	})
	if err != nil {
		return nil, err
	}
	return &RecoveryCollectionConsumer{gate: gate}, nil
}

// Consume 处理一份投递。舞步在 inboxconsume。
func (consumer *RecoveryCollectionConsumer) Consume(ctx context.Context, envelope eventing.Envelope) error {
	return consumer.gate.Consume(ctx, envelope)
}

// decodeCollectedRecovery 译载荷；判毒丸的理由同 decodeDecidedRecoveryAmount。收到的可以是零：核销撤了就回到一分没收。
func decodeCollectedRecovery(payload []byte) (collectedRecovery, error) {
	var body struct {
		TenantID       string    `json:"tenantId"`
		Matter         string    `json:"matter"`
		CollectedMinor *int64    `json:"collectedMinor"`
		AsOf           time.Time `json:"asOf"`
	}
	if err := json.Unmarshal(payload, &body); err != nil {
		return collectedRecovery{}, fmt.Errorf("%w: %v", ErrPoisonEnvelope, err)
	}
	tenant, matter, err := recoveryOf(body.TenantID, body.Matter)
	if err != nil {
		return collectedRecovery{}, err
	}
	if body.CollectedMinor == nil || *body.CollectedMinor < 0 || body.AsOf.IsZero() {
		return collectedRecovery{}, fmt.Errorf("%w: recovery collection is incomplete", ErrPoisonEnvelope)
	}
	return collectedRecovery{tenant: tenant, matter: matter, collection: domain.RecoveryCollection{
		AmountMinor: *body.CollectedMinor, AsOf: body.AsOf,
	}}, nil
}

func recoveryOf(tenantID, matterID string) (domain.TenantID, domain.RecoveryMatterID, error) {
	tenant, err := domain.NewTenantID(tenantID)
	if err != nil {
		return domain.TenantID{}, domain.RecoveryMatterID{}, fmt.Errorf("%w: %v", ErrPoisonEnvelope, err)
	}
	matter, err := domain.NewRecoveryMatterID(matterID)
	if err != nil {
		return domain.TenantID{}, domain.RecoveryMatterID{}, fmt.Errorf("%w: %v", ErrPoisonEnvelope, err)
	}
	return tenant, matter, nil
}
