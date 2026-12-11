// release_occupation_share_on_cancellation.go 编排包裹取消之后的占用收口：已受理委托下一件包裹取消了，它在受理前估价里的
// 那一份不会再形成费用，从冻结与信用暴露里放掉，并按账重算各作用域的余额。
package application

import (
	"context"
	"fmt"
	"strings"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// ReleaseOccupationShareResult 交回这一次放掉了多少，给测试与运营留痕看；编排本身不据它分支。
type ReleaseOccupationShareResult struct {
	freezeReleasedMinor   int64
	exposureReleasedMinor int64
	scopes                int
}

// FreezeReleasedMinor 是这一次从冻结账本放回可用余额的金额。
func (result ReleaseOccupationShareResult) FreezeReleasedMinor() int64 {
	return result.freezeReleasedMinor
}

// ExposureReleasedMinor 是这一次从暴露账本让出的额度。
func (result ReleaseOccupationShareResult) ExposureReleasedMinor() int64 {
	return result.exposureReleasedMinor
}

// Scopes 是这一次动到并重算了的结算作用域个数；这件包裹没有占用时为零。
func (result ReleaseOccupationShareResult) Scopes() int { return result.scopes }

// ReleaseOccupationShareDeps 是份额释放的依赖。ScopeLock 与接受前控制的施加、整笔释放、费用确认的转出共用同一把作用域锁：
// 同一作用域上依次判，后一笔按前一笔已落的账判。
type ReleaseOccupationShareDeps struct {
	Book      ports.OccupationShareReleaseBook
	Freezes   ports.FreezeLedgerRepository
	Exposures ports.CreditExposureLedgerRepository
	ScopeLock ports.PreAcceptanceControlScopeLock
	Balances  ports.OperationalBalanceAdvance
	Books     ports.CustomerReceiptBooks
	Clock     ports.Clock
	// PositionRaised 理由同 MapExternalFundsDeps 那一格：重算把余额头一回立起或往上推时同事务交信。可空。
	PositionRaised ports.OperationalPositionRaisedHandoff
}

type ReleaseOccupationShareOnCancellationHandler struct {
	deps ReleaseOccupationShareDeps
}

func NewReleaseOccupationShareOnCancellationHandler(
	deps ReleaseOccupationShareDeps,
) (*ReleaseOccupationShareOnCancellationHandler, error) {
	if deps.Book == nil || deps.Freezes == nil || deps.Exposures == nil || deps.ScopeLock == nil ||
		deps.Balances == nil || deps.Books == nil || deps.Clock == nil {
		return nil, fmt.Errorf("%w: release occupation share on cancellation", ErrNilDependency)
	}
	return &ReleaseOccupationShareOnCancellationHandler{deps: deps}, nil
}

// Handle 在调用方的事务里放掉这件包裹的份额。basis 是凭哪一份取消放的，记在转出册上。
//
// 认领口径：包裹 → 受理前估价留痕里这件包裹挂着的各作用域、各控制请求 → 该请求在两本账上的占用。与费用确认转出的认领
// 是同一条链，只是起点不是费用——取消的包裹没有费用可以指出作用域，所以按包裹把作用域找出来。
//
// 放多少：这件包裹在估价里的份额，整份一次放掉，以（占用，包裹）为单位幂等——转出册认得出重放，也认得出这一份已经随费用
// 确认转出过（那时已是正式扣费，不放）。占用已整笔释放或已转满的没有可放的。
//
// 与整笔释放的分界：整笔释放是委托没受理成（拒绝、撤回、版本被取代），放的是整笔；这里是委托已受理、只有这一件不走了，
// 其余各件的份额照旧占着，等它们各自计费时转出。
//
// 任何依赖失败都作错误交回：调用方的事务整笔回滚，不留「册上记了放掉、账本还占着」的中间态。
func (handler *ReleaseOccupationShareOnCancellationHandler) Handle(
	ctx context.Context,
	tenant domain.TenantID,
	parcel string,
	basis string,
) (ReleaseOccupationShareResult, error) {
	if strings.TrimSpace(parcel) == "" || strings.TrimSpace(basis) == "" {
		return ReleaseOccupationShareResult{}, fmt.Errorf("release occupation share: parcel and release basis are required")
	}
	occupations, err := handler.deps.Book.ParcelOccupations(ctx, tenant, parcel)
	if err != nil {
		return ReleaseOccupationShareResult{}, fmt.Errorf("release occupation share: parcel occupations: %w", err)
	}

	// 按作用域分组，保持读口交回的次序（已按作用域排）：几个作用域的锁总按同一个次序取，两路并发不会互相等。
	var scopes []domain.SettlementScope
	shares := make(map[domain.SettlementScope][]ports.ParcelOccupation)
	for _, occupation := range occupations {
		if _, seen := shares[occupation.Scope]; !seen {
			scopes = append(scopes, occupation.Scope)
		}
		shares[occupation.Scope] = append(shares[occupation.Scope], occupation)
	}

	var result ReleaseOccupationShareResult
	for _, scope := range scopes {
		// 控制作用域锁先于账本读，后于它的是余额作用域锁（recomputeCustomerScope 内取）：与施加、整笔释放、转出同序。
		if err := handler.deps.ScopeLock.LockControlScope(ctx, tenant, scope); err != nil {
			return ReleaseOccupationShareResult{}, fmt.Errorf("release occupation share: %w", err)
		}
		changed, err := handler.releaseInScope(ctx, tenant, scope, parcel, basis, shares[scope], &result)
		if err != nil {
			return ReleaseOccupationShareResult{}, err
		}
		if !changed {
			continue
		}
		if _, err := recomputeCustomerScope(ctx, tenant, scope, handler.deps.Balances, handler.deps.Books, handler.deps.Clock,
			handler.deps.PositionRaised); err != nil {
			return ReleaseOccupationShareResult{}, fmt.Errorf("release occupation share: recompute: %w", err)
		}
		result.scopes++
	}
	return result, nil
}

func (handler *ReleaseOccupationShareOnCancellationHandler) releaseInScope(
	ctx context.Context,
	tenant domain.TenantID,
	scope domain.SettlementScope,
	parcel string,
	basis string,
	shares []ports.ParcelOccupation,
	result *ReleaseOccupationShareResult,
) (bool, error) {
	freezes, err := handler.deps.Freezes.LoadForScope(ctx, tenant, scope)
	if err != nil || freezes == nil {
		return false, fmt.Errorf("release occupation share: freeze ledger: %w", errOrNil(err))
	}
	exposures, err := handler.deps.Exposures.LoadForScope(ctx, tenant, scope)
	if err != nil || exposures == nil {
		return false, fmt.Errorf("release occupation share: exposure ledger: %w", errOrNil(err))
	}

	now := handler.deps.Clock.Now()
	freezeChanged, exposureChanged := false, false
	for _, share := range shares {
		if share.ShareMinor <= 0 {
			// 估价里这一件合计为零：没有占下东西，也就没有可放的。
			continue
		}
		if freeze, held := freezes.FindByRequest(share.RequestID); held && freeze.Status() == domain.FreezeHeld {
			minor := min(share.ShareMinor, freeze.RemainingMinor())
			recorded, err := handler.deps.Book.RecordShareRelease(
				ctx, tenant, scope, share.RequestID, parcel, ports.OccupationFreeze, minor, basis, now)
			if err != nil {
				return false, fmt.Errorf("release occupation share: record freeze release: %w", err)
			}
			if recorded {
				if _, err := freezes.ReleaseShare(share.RequestID, minor, now); err != nil {
					return false, fmt.Errorf("release occupation share: release freeze share: %w", err)
				}
				freezeChanged = true
				result.freezeReleasedMinor += minor
			}
		}
		if exposure, held := exposures.FindByRequest(share.RequestID); held && exposure.Status() == domain.ExposureRecorded {
			minor := min(share.ShareMinor, exposure.RemainingMinor())
			recorded, err := handler.deps.Book.RecordShareRelease(
				ctx, tenant, scope, share.RequestID, parcel, ports.OccupationExposure, minor, basis, now)
			if err != nil {
				return false, fmt.Errorf("release occupation share: record exposure release: %w", err)
			}
			if recorded {
				if _, err := exposures.ReleaseShare(share.RequestID, minor, now); err != nil {
					return false, fmt.Errorf("release occupation share: release exposure share: %w", err)
				}
				exposureChanged = true
				result.exposureReleasedMinor += minor
			}
		}
	}
	if freezeChanged {
		if err := handler.deps.Freezes.Save(ctx, tenant, scope, freezes); err != nil {
			return false, fmt.Errorf("release occupation share: save freeze ledger: %w", err)
		}
	}
	if exposureChanged {
		if err := handler.deps.Exposures.Save(ctx, tenant, scope, exposures); err != nil {
			return false, fmt.Errorf("release occupation share: save exposure ledger: %w", err)
		}
	}
	return freezeChanged || exposureChanged, nil
}
