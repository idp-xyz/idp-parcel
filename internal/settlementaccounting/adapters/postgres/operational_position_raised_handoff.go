package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"go.idp.xyz/idp-bento-go/eventing"
	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	"go.idp.xyz/idp-parcel/internal/platform/outboxintent"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// operationalPositionRaisedEventType 是「运营余额或信用状况已上调」的事件类型，parcel-shipment 那一份登记续办门按它收信。与
// 消费侧各写各的字面；两串漂开撞 dispatch.no_subscriber，由 cmd/parcel-dispatch 那条用本适配器入队、走生产路由表的用例揪红。
const operationalPositionRaisedEventType eventing.EventType = "settlement-accounting.operational-position.raised"

// operationalPositionRaisedEventIDPort 是信封 ID 指纹的口名前缀，只求本来源名下几只口的 ID 空间互不相交。
const operationalPositionRaisedEventIDPort = "operational-position"

// OutboxOperationalPositionRaisedHandoff 把「运营余额或信用状况已上调」写入 Outbox，实现 ports.OperationalPositionRaisedHandoff。
// 入队写在推进余额的那一笔环境事务里：映射或重算回滚，信封跟着没了。
type OutboxOperationalPositionRaisedHandoff struct {
	db    *bentopg.DB
	store *outbox.Store
	clock ports.Clock
}

func NewOutboxOperationalPositionRaisedHandoff(
	db *bentopg.DB,
	store *outbox.Store,
	clock ports.Clock,
) (*OutboxOperationalPositionRaisedHandoff, error) {
	if db == nil || store == nil || clock == nil {
		return nil, fmt.Errorf("settlement accounting postgres: operational position raised handoff needs db, outbox store and clock")
	}
	return &OutboxOperationalPositionRaisedHandoff{db: db, store: store, clock: clock}, nil
}

var _ ports.OperationalPositionRaisedHandoff = (*OutboxOperationalPositionRaisedHandoff)(nil)

// operationalPositionRaisedPayload 与「结算账户已登记」同一份两键骨架（tenantId、registrationKind），消费门只读这两键：按租户
// 取回`等待运营登记`的委托逐份重驱，重驱时财务控制照旧问账。作用域与截至时点给读信的人查是哪一户、哪一刻。
type operationalPositionRaisedPayload struct {
	TenantID         string `json:"tenantId"`
	RegistrationKind string `json:"registrationKind"`
	LegalEntity      string `json:"legalEntity"`
	Account          string `json:"account"`
	Currency         string `json:"currency"`
	AsOf             string `json:"asOf"`
}

// HandOffOperationalPositionRaised 入队一次上调。ID 取（租户 / 种类 / 作用域三维 / 截至时点）的定长指纹：同一次推进重放重发
// 同一封、由 EnqueueOnce 吞掉，下一次上调是另一封。租户、种类、作用域或时点缺席是装配缺陷，响亮报错不入队。
func (handoff *OutboxOperationalPositionRaisedHandoff) HandOffOperationalPositionRaised(
	ctx context.Context,
	intent ports.OperationalPositionRaisedIntent,
) error {
	tenant := intent.Tenant.String()
	kind := intent.Kind.String()
	legal, account, currency := intent.Scope.LegalEntity().String(), intent.Scope.Account().String(), intent.Scope.Currency().String()
	if tenant == "" || kind == "" || legal == "" || account == "" || currency == "" || intent.AsOf.IsZero() {
		return fmt.Errorf("hand off operational position raised: tenant, kind, scope and as-of are required")
	}
	asOf := intent.AsOf.UTC().Format(time.RFC3339Nano)
	payload, err := json.Marshal(operationalPositionRaisedPayload{
		TenantID: tenant, RegistrationKind: kind, LegalEntity: legal, Account: account, Currency: currency, AsOf: asOf,
	})
	if err != nil {
		return fmt.Errorf("hand off operational position raised: %w", err)
	}
	envelope := eventing.Envelope{
		SpecVersion: eventing.SpecVersion,
		ID:          outboxintent.FingerprintEventID(operationalPositionRaisedEventIDPort, tenant, kind, legal, account, currency, asOf),
		Source:      saEventSource,
		Type:        operationalPositionRaisedEventType,
		Version:     1,
		Scope:       tenant,
		Subject:     kind,
		// 分区装租户，与「结算账户已登记」同一个字符串：驱的是同一张等待队列，同一租户的重驱一轮接一轮。
		PartitionKey: tenant,
		OccurredAt:   intent.AsOf.UTC(),
		RecordedAt:   handoff.clock.Now().UTC(),
		ContentType:  eventing.JSONContentType,
		Payload:      payload,
	}
	if err := outboxintent.EnqueueOnce(ctx, handoff.db, handoff.store, envelope); err != nil {
		if errors.Is(err, eventing.ErrInvalidEnvelope) {
			return fmt.Errorf("hand off operational position raised: %w: %w", ports.ErrOperationalPositionHandoffRejected, err)
		}
		return fmt.Errorf("hand off operational position raised: %w", err)
	}
	return nil
}
