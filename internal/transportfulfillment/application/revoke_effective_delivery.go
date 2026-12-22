package application

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// DeliveryRevocationOutcome 是撤销签收的应用处理结果。
type DeliveryRevocationOutcome uint8

const (
	DeliveryRevocationOutcomeInvalid DeliveryRevocationOutcome = iota
	DeliveryRevocationRecorded
	// DeliveryAlreadyRevoked：这份签收已经撤销过，交回在册那一份，不因原因或原件不同另记一笔。
	DeliveryAlreadyRevoked
	DeliveryRevocationNotFound
	// DeliveryRevocationVersionMoved：操作者看到的那一版之后，签收单又更正过；重新核对后按现行版撤销。
	DeliveryRevocationVersionMoved
	DeliveryRevocationTimeNotAccepted
	DeliveryRevocationNotAccepted
)

func (outcome DeliveryRevocationOutcome) String() string {
	switch outcome {
	case DeliveryRevocationRecorded:
		return "DELIVERY_REVOKED"
	case DeliveryAlreadyRevoked:
		return "ALREADY_REVOKED"
	case DeliveryRevocationNotFound:
		return "DELIVERY_NOT_FOUND"
	case DeliveryRevocationVersionMoved:
		return "DELIVERY_VERSION_MOVED"
	case DeliveryRevocationTimeNotAccepted:
		return "REVOCATION_TIME_NOT_ACCEPTED"
	case DeliveryRevocationNotAccepted:
		return "SOURCE_NOT_ACCEPTED"
	default:
		return ""
	}
}

// RevokeEffectiveDeliveryCommand 撤销一份登错的签收。撤销只说「没有交到」；货在哪、下一步怎么走由后面的交接与派送尝试说。
type RevokeEffectiveDeliveryCommand struct {
	TenantID  domain.TenantID
	Attempt   string
	Object    string
	Version   string
	RevokedAt time.Time
	Reason    string
	Original  string
	RevokedBy string
}

type RevokeEffectiveDeliveryResult struct {
	outcome   DeliveryRevocationOutcome
	record    ports.EffectiveDeliveryRecord
	hasRecord bool
}

func (result RevokeEffectiveDeliveryResult) Outcome() DeliveryRevocationOutcome {
	return result.outcome
}

func (result RevokeEffectiveDeliveryResult) Record() (ports.EffectiveDeliveryRecord, bool) {
	return result.record, result.hasRecord
}

// DeliveryByKeyFinder 是撤销要读的那一口：按键取当前版。
type DeliveryByKeyFinder interface {
	FindByKey(ctx context.Context, key ports.EffectiveDeliveryKey) (ports.EffectiveDeliveryRecord, bool, error)
}

type RevokeEffectiveDeliveryDeps struct {
	Deliveries  DeliveryByKeyFinder
	Revocations ports.EffectiveDeliveryRevocations
	Downstream  ports.EffectiveDeliveryRevocationHandoff
	Clock       ports.Clock
}

type RevokeEffectiveDeliveryHandler struct{ deps RevokeEffectiveDeliveryDeps }

func NewRevokeEffectiveDeliveryHandler(deps RevokeEffectiveDeliveryDeps) (*RevokeEffectiveDeliveryHandler, error) {
	if deps.Deliveries == nil || deps.Revocations == nil || deps.Downstream == nil || deps.Clock == nil {
		return nil, errors.New("revoke effective delivery: a dependency is missing")
	}
	return &RevokeEffectiveDeliveryHandler{deps: deps}, nil
}

// Handle 要环境事务。撤销与意图同生共死：意图交不出去就整笔回滚——撤销没有自动重发的路，落了撤销而终局、追踪与费用不知道，
// 比这次没撤成更难发现。
//
// 撤销不重开已结束的参与：那一段承运方确实把货带出去派送过，时间、里程与该付的钱照旧成立。货重新交给谁，登新的交接进段。
func (handler *RevokeEffectiveDeliveryHandler) Handle(
	ctx context.Context,
	command RevokeEffectiveDeliveryCommand,
) (RevokeEffectiveDeliveryResult, error) {
	fail := func(err error) (RevokeEffectiveDeliveryResult, error) {
		return RevokeEffectiveDeliveryResult{}, fmt.Errorf("revoke effective delivery: %w", err)
	}
	answer := func(outcome DeliveryRevocationOutcome) (RevokeEffectiveDeliveryResult, error) {
		return RevokeEffectiveDeliveryResult{outcome: outcome}, nil
	}
	key, accepted := deliveryKeyFrom(command.TenantID, command.Attempt, command.Object)
	if !accepted {
		return answer(DeliveryRevocationNotAccepted)
	}
	version, err := domain.NewDeliveryResultVersion(command.Version)
	reason, original, revokedBy := strings.TrimSpace(command.Reason), strings.TrimSpace(command.Original), strings.TrimSpace(command.RevokedBy)
	if err != nil || reason == "" || original == "" || revokedBy == "" {
		return answer(DeliveryRevocationNotAccepted)
	}

	current, found, err := handler.deps.Deliveries.FindByKey(ctx, key)
	if err != nil {
		return fail(err)
	}
	if !found {
		return answer(DeliveryRevocationNotFound)
	}
	if current.Revocation != nil {
		return RevokeEffectiveDeliveryResult{outcome: DeliveryAlreadyRevoked, record: current, hasRecord: true}, nil
	}
	if current.Delivery.Version() != version {
		return RevokeEffectiveDeliveryResult{outcome: DeliveryRevocationVersionMoved, record: current, hasRecord: true}, nil
	}
	now := handler.deps.Clock.Now().UTC()
	if command.RevokedAt.IsZero() || command.RevokedAt.After(now) || command.RevokedAt.Before(current.Delivery.OccurredAt()) {
		return answer(DeliveryRevocationTimeNotAccepted)
	}

	revocation := ports.DeliveryRevocation{
		RevokedAt: command.RevokedAt.UTC(), Reason: reason, Original: original, RevokedBy: revokedBy, RecordedAt: now,
	}
	revoked, err := handler.deps.Revocations.RevokeEffectiveDelivery(ctx, key, version, revocation)
	if err != nil {
		return fail(err)
	}
	if !revoked {
		// 读到之后另一方先更正或撤销了它：不在旧读数上作答，整笔回滚重来。
		return fail(errors.New("the delivery changed while it was being revoked"))
	}
	current.Revocation = &revocation
	if err := handler.deps.Downstream.HandOffEffectiveDeliveryRevocation(ctx, current); err != nil {
		return fail(err)
	}
	return RevokeEffectiveDeliveryResult{outcome: DeliveryRevocationRecorded, record: current, hasRecord: true}, nil
}
