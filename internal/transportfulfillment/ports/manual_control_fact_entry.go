package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
)

// ManualControlFactEntry 是一条人工登记留痕：一次交接、一次派送尝试或一份有效交付是谁照着哪份原件（交接单、签收单的编号或
// 存档引用）录的。运输全部外包的租户没有场外作业设备，这三样事实只能这样进来。
type ManualControlFactEntry struct {
	EnteredBy string
	Original  string
	EnteredAt time.Time
}

// ManualControlFactLedger 记人工登记的控制事实留痕，与事实同一事务落；设备报来的事实没有这一条。一条事实至多一条，撞键照错误上抛。
type ManualControlFactLedger interface {
	RecordManualHandover(ctx context.Context, key TransportHandoverKey, entry ManualControlFactEntry) error
	RecordManualDeliveryAttempt(ctx context.Context, key DeliveryAttemptKey, entry ManualControlFactEntry) error
	RecordManualEffectiveDelivery(ctx context.Context, key EffectiveDeliveryKey, version domain.DeliveryResultVersion, entry ManualControlFactEntry) error
}
