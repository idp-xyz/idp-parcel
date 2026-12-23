package nrinbox

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	bentoapp "go.idp.xyz/idp-bento-go/application"
	"go.idp.xyz/idp-bento-go/eventing"
	"go.idp.xyz/idp-bento-go/postgres/inbox"

	"go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	"go.idp.xyz/idp-parcel/internal/networkrouting/ports"
	"go.idp.xyz/idp-parcel/internal/platform/inboxconsume"
)

// 几类「参数已登记」信封各一份重驱门的稳定名。同一封信 parcel-shipment 的登记续办门也收，inbox 键是（消费者名、来源、事件
// 标识），各记各的一行；共名则几类信封互相吞没。
const (
	networkDefinitionRedriveConsumerName = "network-routing/redrive-initial-route-on-network-definition-registration"
	pricingParameterRedriveConsumerName  = "network-routing/redrive-initial-route-on-pricing-parameter-registration"
	customsCatalogueRedriveConsumerName  = "network-routing/redrive-initial-route-on-customs-catalogue-registration"
)

// 几份重驱门各认的事件类型。发布侧是本上下文的网络定义登记交接、parcel-pricing 的计价参数登记交接与 customs-compliance 的关务
// 目录登记交接，各写各的字面；两串漂开撞 dispatch.no_subscriber。
const (
	NetworkDefinitionRegisteredEventType eventing.EventType = "network-routing.network-definition.registered"
	PricingParameterRegisteredEventType  eventing.EventType = "parcel-pricing.pricing-parameter.registered"
	CustomsCatalogueRegisteredEventType  eventing.EventType = "customs-compliance.customs-catalogue.registered"
)

// ErrNotFormedRedriveUndecided 说明至少有一件包裹的再判停在重投推得动的依赖上（读不动 parcel-shipment、路由编排答未决）。
// 整封回滚、按重投节奏再送；已在各自事务里定出路线的那几件不再被队列列出，重投只推还没推动的。处理方把可重投的那几格
// 包上这个哨兵交回，本门据它分开「等重投」与「要人看」。
var ErrNotFormedRedriveUndecided = errors.New("network routing inbox: initial route not formed redrive is undecided")

// NotFormedRedriver 是重驱门转交的处理方：把一行未形成登记按受理那一拍原样再跑一次。它跑在本门为这一行开的顶层事务里。
type NotFormedRedriver interface {
	RedriveNotFormed(ctx context.Context, record ports.InitialRouteNotFormedRecord) error
}

// NotFormedRedriveConsumer 把一封「参数已登记」信封译成一轮重驱：按信封里的租户取回停在登记推得动那几格、至今没定出
// 初始路由的包裹，逐份按受理那一拍原样再跑一次初始路由（推得动的格见 ports.InitialRouteNotFormedReason.RedrivenByRegistration）。
//
// 事务形状与 parcel-shipment 的登记续办门同一条理由：一封信对多份交接，框架的嵌套事务没有保存点，一份回滚会带翻同笔里
// 其余已推进的工作。所以门只托住账本那一行，每份交接各开一笔顶层事务，各自提交或回滚。不按族、不按卡收窄：再判自会
// 发现这一版登记还不够，照旧停住、改写那一行，下一次登记再叫醒它。
type NotFormedRedriveConsumer struct {
	name       string
	eventType  eventing.EventType
	verb       string
	transactor bentoapp.Transactor
	store      *inbox.Store
	queue      ports.InitialRouteNotFormedRedriveQueue
	redriver   NotFormedRedriver
	pageSize   int
}

// NewNetworkDefinitionRedriveConsumer 装配收「网络定义已登记」的那一份。
func NewNetworkDefinitionRedriveConsumer(
	transactor bentoapp.Transactor,
	store *inbox.Store,
	queue ports.InitialRouteNotFormedRedriveQueue,
	redriver NotFormedRedriver,
	pageSize int,
) (*NotFormedRedriveConsumer, error) {
	return newNotFormedRedriveConsumer(networkDefinitionRedriveConsumerName, NetworkDefinitionRegisteredEventType,
		"redrive initial route on network definition registration", transactor, store, queue, redriver, pageSize)
}

// NewPricingParameterRedriveConsumer 装配收计价「参数已登记」的那一份。两个方向都重驱：候选成本按各段的采购价卡计，
// parcel-shipment 那一份只认 SELL 的理由在这里不成立。
func NewPricingParameterRedriveConsumer(
	transactor bentoapp.Transactor,
	store *inbox.Store,
	queue ports.InitialRouteNotFormedRedriveQueue,
	redriver NotFormedRedriver,
	pageSize int,
) (*NotFormedRedriveConsumer, error) {
	return newNotFormedRedriveConsumer(pricingParameterRedriveConsumerName, PricingParameterRegisteredEventType,
		"redrive initial route on pricing parameter registration", transactor, store, queue, redriver, pageSize)
}

// NewCustomsCatalogueRedriveConsumer 装配收「关务目录已登记」的那一份：候选证据不全里有一类缺的是口岸或申报路径的登记。
func NewCustomsCatalogueRedriveConsumer(
	transactor bentoapp.Transactor,
	store *inbox.Store,
	queue ports.InitialRouteNotFormedRedriveQueue,
	redriver NotFormedRedriver,
	pageSize int,
) (*NotFormedRedriveConsumer, error) {
	return newNotFormedRedriveConsumer(customsCatalogueRedriveConsumerName, CustomsCatalogueRegisteredEventType,
		"redrive initial route on customs catalogue registration", transactor, store, queue, redriver, pageSize)
}

func newNotFormedRedriveConsumer(
	name string,
	eventType eventing.EventType,
	verb string,
	transactor bentoapp.Transactor,
	store *inbox.Store,
	queue ports.InitialRouteNotFormedRedriveQueue,
	redriver NotFormedRedriver,
	pageSize int,
) (*NotFormedRedriveConsumer, error) {
	switch {
	case transactor == nil:
		return nil, fmt.Errorf("network routing inbox: transactor is nil")
	case store == nil:
		return nil, fmt.Errorf("network routing inbox: inbox store is nil")
	case queue == nil:
		return nil, fmt.Errorf("network routing inbox: not formed redrive queue is nil")
	case redriver == nil:
		return nil, fmt.Errorf("network routing inbox: not formed redriver is nil")
	case pageSize <= 0:
		return nil, fmt.Errorf("network routing inbox: not formed redrive page size must be positive, got %d", pageSize)
	}
	return &NotFormedRedriveConsumer{
		name: name, eventType: eventType, verb: verb, transactor: transactor, store: store,
		queue: queue, redriver: redriver, pageSize: pageSize,
	}, nil
}

// Consume 处理一份投递。门每次现建，理由同 parcel-shipment 登记续办门的 Consume：处理函数要拿进事务之前的 ctx 去开各份
// 交接自己的顶层事务。
func (consumer *NotFormedRedriveConsumer) Consume(ctx context.Context, envelope eventing.Envelope) error {
	gate, err := inboxconsume.New(inboxconsume.Spec[domain.TenantID]{
		Transactor: consumer.transactor,
		Store:      consumer.store,
		Name:       consumer.name,
		EventType:  consumer.eventType,
		Decode:     decodeRegisteredTenant,
		Handle: func(_ context.Context, tenant domain.TenantID) error {
			return consumer.redrive(ctx, tenant)
		},
		UnexpectedType: "network routing inbox",
		HandleVerb:     consumer.verb,
	})
	if err != nil {
		return err
	}
	return gate.Consume(ctx, envelope)
}

// redrive 按判断键往后一页页取，逐份在各自的顶层事务里再跑。同一份交接的几件包裹一次再跑就全判了，同一轮里只跑一次。
// 硬错误压过未决上抛：它要人改代码或看数据，折进未决会重投到预算耗尽。
func (consumer *NotFormedRedriveConsumer) redrive(ctx context.Context, tenant domain.TenantID) error {
	var (
		after               *domain.InitialRouteJudgmentKey
		total, settled      int
		undecided, failures []error
	)
	seen := map[[3]string]bool{}
	for {
		records, err := consumer.queue.ListRedrivableNotFormed(ctx, tenant, after, consumer.pageSize)
		if err != nil {
			return fmt.Errorf("%w: list redrivable initial routes not formed: %v", ErrNotFormedRedriveUndecided, err)
		}
		for _, record := range records {
			key := record.Key
			after = &key
			handoff := [3]string{key.CustomerAccountID.String(), key.ShipmentRequestID.String(), key.AcceptanceBaseline.String()}
			if seen[handoff] {
				continue
			}
			seen[handoff] = true
			total++
			err := consumer.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
				return consumer.redriver.RedriveNotFormed(txCtx, record)
			})
			switch {
			case err == nil:
				settled++
			case errors.Is(err, ErrNotFormedRedriveUndecided):
				undecided = append(undecided, fmt.Errorf("%s: %w", key.ShipmentRequestID, err))
			default:
				failures = append(failures, fmt.Errorf("%s: %w", key.ShipmentRequestID, err))
			}
		}
		if len(records) < consumer.pageSize {
			break
		}
	}
	if len(failures) > 0 {
		return fmt.Errorf("%d of %d not formed initial routes failed to redrive (%d settled, %d undecided); first: %w",
			len(failures), total, settled, len(undecided), failures[0])
	}
	if len(undecided) > 0 {
		return fmt.Errorf("%w: %d of %d not formed initial routes stayed undecided (%d settled); first: %v",
			ErrNotFormedRedriveUndecided, len(undecided), total, settled, undecided[0])
	}
	return nil
}

// decodeRegisteredTenant 只读几类载荷共有的两键：tenantId 立不起来即毒丸；registrationKind 只核在场（缺了说明发布侧契约
// 漂了），不据它分派。计价那一类的方向不读：两个方向都重驱。
func decodeRegisteredTenant(payload []byte) (domain.TenantID, error) {
	var body struct {
		TenantID         string `json:"tenantId"`
		RegistrationKind string `json:"registrationKind"`
	}
	if err := json.Unmarshal(payload, &body); err != nil {
		return domain.TenantID{}, fmt.Errorf("%w: %v", ErrPoisonEnvelope, err)
	}
	tenant, err := domain.NewTenantID(body.TenantID)
	if err != nil {
		return domain.TenantID{}, fmt.Errorf("%w: %v", ErrPoisonEnvelope, err)
	}
	if body.RegistrationKind == "" {
		return domain.TenantID{}, fmt.Errorf("%w: missing registration kind", ErrPoisonEnvelope)
	}
	return tenant, nil
}
