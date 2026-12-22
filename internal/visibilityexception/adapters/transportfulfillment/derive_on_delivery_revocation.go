package transportfulfillment

import (
	"context"
	"fmt"

	tfdomain "go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	veinbox "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/inbox"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/veconsume"
	vedomain "go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
)

var _ veinbox.RevokedEffectiveDeliveryHandler = (*DeriveOnEffectiveDeliveryAdapter)(nil)

// revokedSuffix 接在被撤销那一版的版本后面，作撤销这份事实自己的版本：一版至多撤销一次，重放得同一个版本。
const revokedSuffix = "#revoked"

// HandleRevokedEffectiveDelivery 把签收撤销派生进投影：同一事实引用下取代被撤销的那一版，妥投随之退出当前有效集。原签收留在账上可查。
func (adapter *DeriveOnEffectiveDeliveryAdapter) HandleRevokedEffectiveDelivery(ctx context.Context, revoked veinbox.RegisteredEffectiveDelivery) error {
	key, err := deliveryKeyFor(revoked)
	if err != nil {
		return err
	}
	version, err := tfdomain.NewDeliveryResultVersion(revoked.Version)
	if err != nil {
		return fmt.Errorf("%w: delivery result version: %v", ErrUntranslatableAnswer, err)
	}
	record, found, err := adapter.deliveries.FindByKeyAndVersion(ctx, key, version)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrDeliveryNotVisible, err)
	}
	if !found {
		return fmt.Errorf("%w: object %q attempt %q version %q", ErrDeliveryNotVisible, revoked.Object, revoked.Attempt, revoked.Version)
	}
	if record.Key != key || record.Delivery.Version() != version || record.Revocation == nil {
		return fmt.Errorf("%w: object %q attempt %q version %q carries no revocation",
			ErrDeliveryRecordInconsistent, revoked.Object, revoked.Attempt, revoked.Version)
	}
	command, err := projectionCommand(record)
	if err != nil {
		return err
	}
	// 是不是集运单元按签收那一刻问，与签收当时同一个答案；撤销那天单元可能早已拆开。
	unit, err := adapter.members.IsUnitAt(ctx, membershipQuery(command.TenantID, command.Fact.Parcel, record.Delivery.OccurredAt()))
	if err != nil {
		return membershipFailure(command.Fact.Parcel, err)
	}
	if unit {
		return nil
	}
	command.Fact.Supersedes = command.Fact.Version
	if command.Fact.Version, err = vedomain.NewSourceFactVersion(revoked.Version + revokedSuffix); err != nil {
		return fmt.Errorf("%w: revocation version: %v", ErrUntranslatableAnswer, err)
	}
	if command.Fact.Kind, err = vedomain.NewSourceFactKind(vedomain.EffectiveDeliveryRevokedFactKind); err != nil {
		return fmt.Errorf("%w: source fact kind: %v", ErrUntranslatableAnswer, err)
	}
	command.Fact.OccurredAt, command.Fact.EffectiveAt = record.Revocation.RevokedAt, record.Revocation.RevokedAt
	command.Fact.ReceivedAt = record.Revocation.RecordedAt
	result, err := adapter.derive.Handle(ctx, command)
	if err != nil {
		return err
	}
	return veconsume.Consumption(result)
}
