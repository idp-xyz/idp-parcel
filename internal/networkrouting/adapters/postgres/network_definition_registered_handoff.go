package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"

	"go.idp.xyz/idp-bento-go/eventing"
	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	"go.idp.xyz/idp-parcel/internal/networkrouting/ports"
	"go.idp.xyz/idp-parcel/internal/platform/outboxintent"
)

// networkDefinitionRegisteredEventType 是「网络定义已登记」的事件类型，小包托运的登记续办门按它收信。与消费侧各写各的
// 字面；两串漂开撞 dispatch.no_subscriber，由 cmd/parcel-dispatch 那条用本适配器入队、走生产路由表的用例揪红。
const networkDefinitionRegisteredEventType eventing.EventType = "network-routing.network-definition.registered"

// networkDefinitionRegisteredEventIDPort 是信封 ID 指纹的口名前缀，只求本来源名下几只口的 ID 空间互不相交。
const networkDefinitionRegisteredEventIDPort = "network-definition"

// OutboxNetworkDefinitionRegisteredHandoff 把「网络定义已登记」写入 Outbox，实现 ports.NetworkDefinitionRegisteredHandoff。
// 入队一步由 outboxintent.EnqueueOnce 承担，写在调用方给的环境事务里：登记口的事务壳回滚，信封跟着没了。
type OutboxNetworkDefinitionRegisteredHandoff struct {
	db    *bentopg.DB
	store *outbox.Store
	clock ports.Clock
}

func NewOutboxNetworkDefinitionRegisteredHandoff(
	db *bentopg.DB,
	store *outbox.Store,
	clock ports.Clock,
) (*OutboxNetworkDefinitionRegisteredHandoff, error) {
	if db == nil || store == nil || clock == nil {
		return nil, fmt.Errorf("network routing postgres: network definition registered handoff needs db, outbox store and clock")
	}
	return &OutboxNetworkDefinitionRegisteredHandoff{db: db, store: store, clock: clock}, nil
}

var _ ports.NetworkDefinitionRegisteredHandoff = (*OutboxNetworkDefinitionRegisteredHandoff)(nil)

// networkDefinitionRegisteredPayload 与其余「参数已登记」类信封同一份契约骨架：tenantId 与 registrationKind 两键是消费门
// 要读的（只读租户、只核种类在场），identity 与 version 给读信的人查是哪一版，消费门不据它们分派。
type networkDefinitionRegisteredPayload struct {
	TenantID         string `json:"tenantId"`
	RegistrationKind string `json:"registrationKind"`
	Identity         string `json:"identity"`
	Version          int32  `json:"version"`
}

// HandOffNetworkDefinitionRegistered 把一版网络定义的登记入队。ID 取（租户 / 族 / 身份 / 版本）的定长指纹：同一版重放
// 重发同一封、由 EnqueueOnce 吞掉，新登一版是另一封。租户、族、身份缺席或版本非正都是装配缺陷，响亮报错不入队。
func (handoff *OutboxNetworkDefinitionRegisteredHandoff) HandOffNetworkDefinitionRegistered(
	ctx context.Context,
	intent ports.NetworkDefinitionRegisteredIntent,
) error {
	tenant := intent.Tenant.String()
	family := intent.Family.String()
	if tenant == "" || family == "" || intent.Identity == "" || intent.Version < 1 {
		return fmt.Errorf("hand off network definition registered: tenant, family, identity and a positive version are required")
	}
	payload, err := json.Marshal(networkDefinitionRegisteredPayload{
		TenantID:         tenant,
		RegistrationKind: family,
		Identity:         intent.Identity,
		Version:          intent.Version,
	})
	if err != nil {
		return fmt.Errorf("hand off network definition registered: %w", err)
	}
	now := handoff.clock.Now().UTC()
	envelope := eventing.Envelope{
		SpecVersion: eventing.SpecVersion,
		ID: outboxintent.FingerprintEventID(networkDefinitionRegisteredEventIDPort,
			tenant, family, intent.Identity, strconv.FormatInt(int64(intent.Version), 10)),
		Source:  nrEventSource,
		Type:    networkDefinitionRegisteredEventType,
		Version: 1,
		Scope:   tenant,
		Subject: family,
		// 分区装租户，与结算、计价、party-commercial 的登记续办口同一个字符串：同一租户的续办一轮接一轮，不会两轮并发去推
		// 同一份委托。
		PartitionKey: tenant,
		OccurredAt:   now,
		RecordedAt:   now,
		ContentType:  eventing.JSONContentType,
		Payload:      payload,
	}
	if err := outboxintent.EnqueueOnce(ctx, handoff.db, handoff.store, envelope); err != nil {
		if errors.Is(err, eventing.ErrInvalidEnvelope) {
			return fmt.Errorf("hand off network definition registered: %w: %w", ports.ErrNetworkDefinitionHandoffRejected, err)
		}
		return fmt.Errorf("hand off network definition registered: %w", err)
	}
	return nil
}
