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

	"go.idp.xyz/idp-parcel/internal/customscompliance/ports"
	"go.idp.xyz/idp-parcel/internal/platform/outboxintent"
)

// customsCatalogueRegisteredEventType 是「关务目录已登记」的事件类型，小包托运的登记续办门与网络路由的初始路由重驱门按它收信。
// 与消费侧各写各的字面；两串漂开撞 dispatch.no_subscriber，由 cmd/parcel-dispatch 用本适配器入队、走生产路由表的用例揪红。
const customsCatalogueRegisteredEventType eventing.EventType = "customs-compliance.customs-catalogue.registered"

// customsCatalogueRegisteredEventIDPort 是信封 ID 指纹的口名前缀，只求本来源名下几只口的 ID 空间互不相交。
const customsCatalogueRegisteredEventIDPort = "customs-catalogue"

// OutboxCustomsCatalogueRegisteredHandoff 把「关务目录已登记」写入 Outbox，实现 ports.CustomsCatalogueRegisteredHandoff。
// 入队写在调用方给的环境事务里：登记口的事务壳回滚，信封跟着没了。
type OutboxCustomsCatalogueRegisteredHandoff struct {
	db    *bentopg.DB
	store *outbox.Store
	clock ports.Clock
}

func NewOutboxCustomsCatalogueRegisteredHandoff(
	db *bentopg.DB,
	store *outbox.Store,
	clock ports.Clock,
) (*OutboxCustomsCatalogueRegisteredHandoff, error) {
	if db == nil || store == nil || clock == nil {
		return nil, fmt.Errorf("customs compliance postgres: customs catalogue registered handoff needs db, outbox store and clock")
	}
	return &OutboxCustomsCatalogueRegisteredHandoff{db: db, store: store, clock: clock}, nil
}

var _ ports.CustomsCatalogueRegisteredHandoff = (*OutboxCustomsCatalogueRegisteredHandoff)(nil)

// customsCatalogueRegisteredPayload 与其余「参数已登记」类信封同一份契约骨架：tenantId 与 registrationKind 两键是消费门要读
// 的，identity 与 appliesFrom 给读信的人查是哪一版，消费门不据它们分派。
type customsCatalogueRegisteredPayload struct {
	TenantID         string    `json:"tenantId"`
	RegistrationKind string    `json:"registrationKind"`
	Identity         string    `json:"identity"`
	AppliesFrom      time.Time `json:"appliesFrom"`
}

// HandOffCustomsCatalogueRegistered 把一版口岸或申报路径的登记入队。租户、哪一本、身份与起点缺席都是装配缺陷，响亮报错不入队。
func (handoff *OutboxCustomsCatalogueRegisteredHandoff) HandOffCustomsCatalogueRegistered(
	ctx context.Context,
	intent ports.CustomsCatalogueRegisteredIntent,
) error {
	tenant, register := intent.Tenant.String(), intent.Register.String()
	if tenant == "" || register == "" || intent.Identity == "" || intent.AppliesFrom.IsZero() {
		return fmt.Errorf("hand off customs catalogue registered: tenant, register, identity and start are required")
	}
	appliesFrom := intent.AppliesFrom.UTC()
	payload, err := json.Marshal(customsCatalogueRegisteredPayload{
		TenantID:         tenant,
		RegistrationKind: register,
		Identity:         intent.Identity,
		AppliesFrom:      appliesFrom,
	})
	if err != nil {
		return fmt.Errorf("hand off customs catalogue registered: %w", err)
	}
	now := handoff.clock.Now().UTC()
	envelope := eventing.Envelope{
		SpecVersion: eventing.SpecVersion,
		ID: outboxintent.FingerprintEventID(customsCatalogueRegisteredEventIDPort,
			tenant, register, intent.Identity, appliesFrom.Format(time.RFC3339Nano)),
		Source:  ccEventSource,
		Type:    customsCatalogueRegisteredEventType,
		Version: 1,
		Scope:   tenant,
		Subject: register,
		// 分区装租户，与其余登记续办口同一个字符串：同一租户的续办一轮接一轮，不会两轮并发去推同一份委托。
		PartitionKey: tenant,
		OccurredAt:   now,
		RecordedAt:   now,
		ContentType:  eventing.JSONContentType,
		Payload:      payload,
	}
	if err := outboxintent.EnqueueOnce(ctx, handoff.db, handoff.store, envelope); err != nil {
		if errors.Is(err, eventing.ErrInvalidEnvelope) {
			return fmt.Errorf("hand off customs catalogue registered: %w: %w", ports.ErrCustomsCatalogueHandoffRejected, err)
		}
		return fmt.Errorf("hand off customs catalogue registered: %w", err)
	}
	return nil
}
