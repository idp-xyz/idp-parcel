// Package transportfulfillment 是 visibility-exception 消费 transport-fulfillment
// 结果的适配器（ADR-0025 消费方侧）。它只翻译不判断：交付记录译成已接受源事实命令，
// 归类与派生由 DeriveProjectionHandler 回答。交付投影不是 parcel-shipment 终局。
package transportfulfillment

import (
	"context"
	"errors"
	"fmt"

	tfdomain "go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	tfports "go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
	veinbox "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/inbox"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/veconsume"
	veapplication "go.idp.xyz/idp-parcel/internal/visibilityexception/application"
	vedomain "go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
	veports "go.idp.xyz/idp-parcel/internal/visibilityexception/ports"
)

var (
	// ErrDeliveryNotVisible 表示按信封引用还读不回有效交付登记。可见性滞后是续办，重投
	// 会改变结果；不当毒丸拒收。
	ErrDeliveryNotVisible = errors.New(
		"visibility exception transportfulfillment adapter: effective delivery is not yet visible")
	// ErrDeliveryRecordInconsistent 表示按键取回的登记指着另一个键，或三时间缺席。
	// 仓储不变量已破（ADR-0029），不是等谁。禁止进 WithUndecidedSentinels。
	ErrDeliveryRecordInconsistent = errors.New(
		"visibility exception transportfulfillment adapter: effective delivery disagrees with its key")
	// ErrUntranslatableAnswer 表示引用译不成领域标识。引用坏了，不是等谁。
	ErrUntranslatableAnswer = errors.New(
		"visibility exception transportfulfillment adapter: untranslatable answer")
	// ErrProjectionUndecided 与 ErrProjectionHandoffPending 是 veconsume 同名哨兵的
	// 别名：派生结果如何落成消费两格由 veconsume 一处回答，本包只暴露口。
	ErrProjectionUndecided      = veconsume.ErrProjectionUndecided
	ErrProjectionHandoffPending = veconsume.ErrProjectionHandoffPending
)

// EffectiveDeliveryFinder 按（有效交付幂等键 + 结果版本）取回那一代登记。由 TF 的
// EffectiveDeliveryStore 满足。只取一法：本适配器不写 TF 的库。
type EffectiveDeliveryFinder interface {
	FindByKeyAndVersion(
		ctx context.Context,
		key tfports.EffectiveDeliveryKey,
		version tfdomain.DeliveryResultVersion,
	) (tfports.EffectiveDeliveryRecord, bool, error)
}

// ProjectionHandler 是派生编排在本适配器侧的窄口。真实装配交给
// *application.DeriveProjectionHandler。
type ProjectionHandler interface {
	Handle(
		ctx context.Context,
		command veapplication.DeriveProjectionCommand,
	) (veapplication.DeriveProjectionResult, error)
}

// DeriveOnEffectiveDeliveryAdapter 是 veinbox.EffectiveDeliveryConsumer 的真实处理方：
// 按引用重读 TF 有效交付登记，译成已接受源事实命令，再交给派生编排。
//
// 跨上下文翻译留在消费方（ADR-0025）。投影只引用源事实，不复制有效交付，也不把交付
// 投影当成 parcel-shipment 终局。
//
// 载运对象引用按 transport-fulfillment 的领域定义可能指正式包裹身份，也可能指集运
// 单元：不在本上下文猜，问节点作业那一刻是不是单元，是就入账不派生
// （deriveUnlessConsolidationUnit）。
type DeriveOnEffectiveDeliveryAdapter struct {
	deliveries EffectiveDeliveryFinder
	members    veports.ConsolidationMembershipView
	derive     ProjectionHandler
}

func NewDeriveOnEffectiveDeliveryAdapter(
	deliveries EffectiveDeliveryFinder,
	members veports.ConsolidationMembershipView,
	derive ProjectionHandler,
) (*DeriveOnEffectiveDeliveryAdapter, error) {
	if deliveries == nil {
		return nil, fmt.Errorf("visibility exception transportfulfillment adapter: delivery finder is nil")
	}
	if members == nil {
		return nil, fmt.Errorf("visibility exception transportfulfillment adapter: consolidation membership view is nil")
	}
	if derive == nil {
		return nil, fmt.Errorf("visibility exception transportfulfillment adapter: projection handler is nil")
	}
	return &DeriveOnEffectiveDeliveryAdapter{deliveries: deliveries, members: members, derive: derive}, nil
}

var _ veinbox.RegisteredEffectiveDeliveryHandler = (*DeriveOnEffectiveDeliveryAdapter)(nil)

// HandleRegisteredEffectiveDelivery 按信封引用取回有效交付并派生投影。
//
// 信封只做唤醒指针：业务发生时间取 Delivery.OccurredAt，有效时间同发生时间，接收
// 时间取记录 RecordedAt，禁止用信封 OccurredAt/RecordedAt 顶业务时间。取回必须带结果
// 版本——每份信封代表一代，按（租户+对象+尝试）读「当前版」会让更正之前入队的那一份
// 也读成更正后那一代，先到的那一代于是撞幂等键答`已有记录`，再也不进投影。这与交接
// 适配器「FindByKey 必须带版本」是同一条道理。
func (adapter *DeriveOnEffectiveDeliveryAdapter) HandleRegisteredEffectiveDelivery(
	ctx context.Context,
	registered veinbox.RegisteredEffectiveDelivery,
) error {
	key, err := deliveryKeyFor(registered)
	if err != nil {
		return err
	}
	version, err := tfdomain.NewDeliveryResultVersion(registered.Version)
	if err != nil {
		return fmt.Errorf("%w: delivery result version: %v", ErrUntranslatableAnswer, err)
	}
	record, found, err := adapter.deliveries.FindByKeyAndVersion(ctx, key, version)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrDeliveryNotVisible, err)
	}
	if !found {
		return fmt.Errorf("%w: object %q attempt %q version %q",
			ErrDeliveryNotVisible, registered.Object, registered.Attempt, registered.Version)
	}
	if record.Key != key || record.Delivery.Object() != key.Object ||
		record.Delivery.Attempt() != key.Attempt || record.Delivery.TenantID() != key.TenantID ||
		record.Delivery.Version() != version {
		return fmt.Errorf("%w: object %q attempt %q version %q",
			ErrDeliveryRecordInconsistent, registered.Object, registered.Attempt, registered.Version)
	}
	if record.Delivery.OccurredAt().IsZero() || record.RecordedAt.IsZero() {
		return fmt.Errorf("%w: object %q attempt %q version %q",
			ErrDeliveryRecordInconsistent, registered.Object, registered.Attempt, registered.Version)
	}

	command, err := projectionCommand(record)
	if err != nil {
		return err
	}
	return deriveUnlessConsolidationUnit(ctx, adapter.members, adapter.derive, command)
}

func projectionCommand(record tfports.EffectiveDeliveryRecord) (veapplication.DeriveProjectionCommand, error) {
	none := veapplication.DeriveProjectionCommand{}
	tenant, err := vedomain.NewTenantID(record.Delivery.TenantID().String())
	if err != nil {
		return none, fmt.Errorf("%w: tenant: %v", ErrUntranslatableAnswer, err)
	}
	parcel, err := vedomain.NewTrackedParcelReference(record.Delivery.Object().String())
	if err != nil {
		return none, fmt.Errorf("%w: carried object: %v", ErrUntranslatableAnswer, err)
	}
	// 事实引用必须带 effective-delivery/ 前缀：同包揽收投影会用同一 Source 与同一
	// （对象+尝试）三维，裸键会让两路事实撞车。
	fact, err := vedomain.NewSourceFactReference(
		"effective-delivery/" + record.Delivery.Object().String() + "/" + record.Delivery.Attempt().String())
	if err != nil {
		return none, fmt.Errorf("%w: source fact: %v", ErrUntranslatableAnswer, err)
	}
	version, err := vedomain.NewSourceFactVersion(record.Delivery.Version().String())
	if err != nil {
		return none, fmt.Errorf("%w: delivery version: %v", ErrUntranslatableAnswer, err)
	}
	kind, err := vedomain.NewSourceFactKind(vedomain.EffectiveDeliveryFactKind)
	if err != nil {
		return none, fmt.Errorf("%w: source fact kind: %v", ErrUntranslatableAnswer, err)
	}
	// 来源事实替代关系由源上下文给出，VE 只登记不裁决：POD 更正在 TF 侧以 Corrects()
	// 回指前版，这里原样译进 Supersedes——事实引用不含版本，前身天然落在同一源上下文、
	// 同一事实引用的版本之间（CONTEXT 硬句）。首登无前身，留零值。新的源接上来时依
	// 同一条不变量把它的前身引用译进这一维，不各写一份替代语义。
	var supersedes vedomain.SourceFactVersion
	if predecessor, corrected := record.Delivery.Corrects(); corrected {
		supersedes, err = vedomain.NewSourceFactVersion(predecessor.String())
		if err != nil {
			return none, fmt.Errorf("%w: superseded delivery version: %v", ErrUntranslatableAnswer, err)
		}
	}
	occurred := record.Delivery.OccurredAt()
	return veapplication.DeriveProjectionCommand{
		TenantID: tenant,
		Fact: vedomain.AcceptedSourceFactSpec{
			Source:      vedomain.SourceTransportFulfillment,
			Parcel:      parcel,
			Fact:        fact,
			Kind:        kind,
			Version:     version,
			Supersedes:  supersedes,
			OccurredAt:  occurred,
			EffectiveAt: occurred,
			ReceivedAt:  record.RecordedAt,
		},
	}, nil
}

func deliveryKeyFor(registered veinbox.RegisteredEffectiveDelivery) (tfports.EffectiveDeliveryKey, error) {
	none := tfports.EffectiveDeliveryKey{}
	tenant, err := tfdomain.NewTenantID(registered.TenantID)
	if err != nil {
		return none, fmt.Errorf("%w: tenant: %v", ErrUntranslatableAnswer, err)
	}
	object, err := tfdomain.NewCarriedObjectReference(registered.Object)
	if err != nil {
		return none, fmt.Errorf("%w: carried object: %v", ErrUntranslatableAnswer, err)
	}
	attempt, err := tfdomain.NewAttemptReference(registered.Attempt)
	if err != nil {
		return none, fmt.Errorf("%w: attempt: %v", ErrUntranslatableAnswer, err)
	}
	return tfports.EffectiveDeliveryKey{TenantID: tenant, Object: object, Attempt: attempt}, nil
}
