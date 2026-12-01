package parcelshipment

import (
	"context"
	"errors"
	"fmt"

	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	sainbox "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/inbox"
	saapplication "go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// ErrReleaseShareUndecided 表示「取消放掉占用份额」停在自己的未决上（取消册读不动，或份额释放的依赖读写不动）。重投会改变
// 结果，生产装配把它登进 WithUndecidedSentinels；原因留在错误正文里。
var ErrReleaseShareUndecided = errors.New(
	"settlement accounting parcelshipment adapter: releasing the occupation share on cancellation is undecided")

// cancellationBasisPrefix 是转出册上「凭哪一份取消放的」那一格的写法：前缀加 PS 的取消决定标识。
const cancellationBasisPrefix = "PARCEL_CANCELLATION/"

// EffectiveCancellationSource 按包裹取回有效的取消决定，由 PS 的 *pspostgres.ParcelCancellations 满足；只声明读的这一口。
// 有效的口径归 PS：已成立、且没有被取消先后冲突决定认定为依据不成立。
type EffectiveCancellationSource interface {
	FindCancellation(
		ctx context.Context,
		tenant psdomain.TenantID,
		parcel psdomain.DeclaredParcelID,
	) (psdomain.ParcelCancellation, bool, error)
}

// OccupationShareReleaser 是「放掉这件包裹的占用份额」那一口。真实装配接
// saapplication.ReleaseOccupationShareOnCancellationHandler。
type OccupationShareReleaser interface {
	Handle(
		ctx context.Context,
		tenant sadomain.TenantID,
		parcel string,
		basis string,
	) (saapplication.ReleaseOccupationShareResult, error)
}

// ReleaseShareOnCancellationAdapter 是取消信封那一路的真实处理方：按信封上的包裹回读 PS 的有效取消，这件包裹此刻确实
// 取消了才放掉它的份额。
//
// 信封对每一份取消判断都发——转了待处置的、被拒的也发——所以不能见信封就放：货已收寄而转待处置的那一件还在走，它的份额
// 要等计费时转出。取消后来被认定依据不成立的也读不到有效取消，同样不放；它若已经放过，费用确认时照常完整入账。
type ReleaseShareOnCancellationAdapter struct {
	cancellations EffectiveCancellationSource
	releaser      OccupationShareReleaser
}

var _ sainbox.RecordedParcelCancellationHandler = (*ReleaseShareOnCancellationAdapter)(nil)

func NewReleaseShareOnCancellationAdapter(
	cancellations EffectiveCancellationSource,
	releaser OccupationShareReleaser,
) (*ReleaseShareOnCancellationAdapter, error) {
	if cancellations == nil {
		return nil, fmt.Errorf("settlement accounting parcelshipment adapter: effective cancellation source is nil")
	}
	if releaser == nil {
		return nil, fmt.Errorf("settlement accounting parcelshipment adapter: occupation share releaser is nil")
	}
	return &ReleaseShareOnCancellationAdapter{cancellations: cancellations, releaser: releaser}, nil
}

func (adapter *ReleaseShareOnCancellationAdapter) HandleRecordedParcelCancellation(
	ctx context.Context,
	recorded sainbox.RecordedParcelCancellation,
) error {
	psTenant, err := psdomain.NewTenantID(recorded.TenantID)
	if err != nil {
		return fmt.Errorf("%w: tenant: %v", ErrUntranslatableAnswer, err)
	}
	psParcel, err := psdomain.NewDeclaredParcelID(recorded.Parcel)
	if err != nil {
		return fmt.Errorf("%w: parcel: %v", ErrUntranslatableAnswer, err)
	}
	cancellation, found, err := adapter.cancellations.FindCancellation(ctx, psTenant, psParcel)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrReleaseShareUndecided, err)
	}
	if !found {
		return nil
	}
	tenant, err := sadomain.NewTenantID(recorded.TenantID)
	if err != nil {
		return fmt.Errorf("%w: tenant: %v", ErrUntranslatableAnswer, err)
	}
	if _, err := adapter.releaser.Handle(ctx, tenant, recorded.Parcel, cancellationBasisPrefix+cancellation.ID().String()); err != nil {
		return fmt.Errorf("%w: %v", ErrReleaseShareUndecided, err)
	}
	return nil
}
