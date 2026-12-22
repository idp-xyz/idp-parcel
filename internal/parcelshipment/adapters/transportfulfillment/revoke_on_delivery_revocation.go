package transportfulfillment

import (
	"context"
	"fmt"

	psinbox "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/inbox"
	psapplication "go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
)

// DeliveryFinalRevoker 令依据一份签收形成的终局失效。真实装配用 *application.RevokeDeliveryFinalHandler。
type DeliveryFinalRevoker interface {
	Handle(ctx context.Context, command psapplication.RevokeDeliveryFinalCommand) (bool, error)
}

// RevokeOnDeliveryRevocationAdapter 是 psinbox.EffectiveDeliveryRevocationConsumer 的真实处理方：按引用重读被撤销的签收，译成同一份交付判断的
// 引用交给终局失效。对象是集运单元的签收从来没有形成过终局，编排答没有可失效的，照常收工。
type RevokeOnDeliveryRevocationAdapter struct {
	deliveries EffectiveDeliveryFinder
	revoke     DeliveryFinalRevoker
}

func NewRevokeOnDeliveryRevocationAdapter(deliveries EffectiveDeliveryFinder, revoke DeliveryFinalRevoker) (*RevokeOnDeliveryRevocationAdapter, error) {
	if deliveries == nil || revoke == nil {
		return nil, fmt.Errorf("parcel shipment transportfulfillment adapter: revoke on delivery revocation: a dependency is nil")
	}
	return &RevokeOnDeliveryRevocationAdapter{deliveries: deliveries, revoke: revoke}, nil
}

var _ psinbox.RevokedEffectiveDeliveryHandler = (*RevokeOnDeliveryRevocationAdapter)(nil)

func (adapter *RevokeOnDeliveryRevocationAdapter) HandleRevokedEffectiveDelivery(ctx context.Context, revoked psinbox.RegisteredEffectiveDelivery) error {
	key, err := deliveryKeyFor(revoked)
	if err != nil {
		return err
	}
	record, found, err := adapter.deliveries.FindByKey(ctx, key)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrDeliveryNotVisible, err)
	}
	if !found {
		return fmt.Errorf("%w: object %q attempt %q", ErrDeliveryNotVisible, revoked.Object, revoked.Attempt)
	}
	// 撤销与信封同一事务落，读得到登记却没有撤销就是账坏了。
	if record.Key != key || record.Revocation == nil {
		return fmt.Errorf("%w: object %q attempt %q carries no revocation", ErrDeliveryRecordInconsistent, revoked.Object, revoked.Attempt)
	}
	tenant, err := psdomain.NewTenantID(revoked.TenantID)
	if err != nil {
		return fmt.Errorf("%w: tenant: %v", ErrUntranslatableAnswer, err)
	}
	parcel, err := psdomain.NewDeclaredParcelID(record.Delivery.Object().String())
	if err != nil {
		return fmt.Errorf("%w: carried object: %v", ErrUntranslatableAnswer, err)
	}
	decision, err := deliveryDecision(record.Delivery)
	if err != nil {
		return fmt.Errorf("%w: delivery judgment: %v", ErrUntranslatableAnswer, err)
	}
	_, err = adapter.revoke.Handle(ctx, psapplication.RevokeDeliveryFinalCommand{
		Tenant: tenant, Parcel: parcel, Decision: decision,
		Reason: "DELIVERY-REVOKED/" + record.Revocation.Original, RevokedAt: record.Revocation.RevokedAt,
	})
	return err
}
