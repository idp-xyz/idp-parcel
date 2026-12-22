package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
)

// DeliveryRevocation 是一份签收的撤销：哪天起不算数、为什么、照哪份原件、谁撤的。它不说出新的交付内容，所以不成新版本。
type DeliveryRevocation struct {
	RevokedAt  time.Time
	Reason     string
	Original   string
	RevokedBy  string
	RecordedAt time.Time
}

// EffectiveDeliveryRevocations 撤销指名的那一版有效交付。答 false 说明那一版此刻不是当前版、或已经撤销过。
type EffectiveDeliveryRevocations interface {
	RevokeEffectiveDelivery(
		ctx context.Context,
		key EffectiveDeliveryKey,
		version domain.DeliveryResultVersion,
		revocation DeliveryRevocation,
	) (bool, error)
}

// EffectiveDeliveryRevocationHandoff 把撤销写入 Outbox，与撤销同一事务；与登记、更正同一条队，按先后送达。
type EffectiveDeliveryRevocationHandoff interface {
	HandOffEffectiveDeliveryRevocation(ctx context.Context, record EffectiveDeliveryRecord) error
}
