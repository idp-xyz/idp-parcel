package application

import (
	"context"
	"errors"
	"fmt"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// RevokeDeliveryFinalCommand：运输撤销了一份签收，依据它形成的终局不再算数。Decision 是那份交付判断的引用（与终局采用时译出的同一串），
// 不指名结果版本：交付证明更正过几次都是同一份判断。
type RevokeDeliveryFinalCommand struct {
	Tenant    domain.TenantID
	Parcel    domain.DeclaredParcelID
	Decision  domain.ResponsibilityDecisionReference
	Reason    string
	RevokedAt time.Time
}

type RevokeDeliveryFinalDeps struct {
	Finals       ports.FinalOutcomeStore
	Revocations  ports.FinalOutcomeRevocations
	Downstream   ports.FinalOutcomeRevocationHandoff
	BoundaryLock ports.CancellationBoundaryLock
	Clock        ports.Clock
}

type RevokeDeliveryFinalHandler struct{ deps RevokeDeliveryFinalDeps }

func NewRevokeDeliveryFinalHandler(deps RevokeDeliveryFinalDeps) (*RevokeDeliveryFinalHandler, error) {
	if deps.Finals == nil || deps.Revocations == nil || deps.Downstream == nil || deps.BoundaryLock == nil || deps.Clock == nil {
		return nil, errors.New("revoke delivery final: a dependency is missing")
	}
	return &RevokeDeliveryFinalHandler{deps: deps}, nil
}

// ErrRevokeDeliveryFinalUnsettled 说明取不到包裹边界锁或当前终局在锁内动了：回滚重投。
var ErrRevokeDeliveryFinalUnsettled = errors.New("revoke delivery final: the current final could not be settled")

// Handle 令依据这份签收的当前终局失效，答有没有失效一版。当前没有终局、或当前终局依据的是另一份结果（规则没把签收当终局、另一次派送已经
// 重新妥投），都没有东西可失效，不是错。
func (handler *RevokeDeliveryFinalHandler) Handle(ctx context.Context, command RevokeDeliveryFinalCommand) (bool, error) {
	if !lockCancellationBoundary(ctx, handler.deps.BoundaryLock, command.Tenant, command.Parcel) {
		return false, ErrRevokeDeliveryFinalUnsettled
	}
	current, found, err := handler.deps.Finals.FindCurrentFinal(ctx, command.Tenant, command.Parcel)
	if err != nil {
		return false, fmt.Errorf("%w: %v", ErrRevokeDeliveryFinalUnsettled, err)
	}
	if !found || !current.Finalized || current.Key.Kind != domain.EffectiveDeliveryOutcome ||
		current.Final.Source().Decision() != command.Decision {
		return false, nil
	}
	revocation := ports.FinalOutcomeRevocation{
		Key: current.Key, FinalVersion: current.Final.Version(), Reason: command.Reason,
		RevokedAt: command.RevokedAt.UTC(), RecordedAt: handler.deps.Clock.Now().UTC(),
	}
	revoked, err := handler.deps.Revocations.RevokeCurrentFinal(ctx, revocation)
	if err != nil {
		return false, fmt.Errorf("revoke delivery final: %w", err)
	}
	if !revoked {
		return false, ErrRevokeDeliveryFinalUnsettled
	}
	if err := handler.deps.Downstream.HandOffFinalOutcomeRevocation(ctx, revocation); err != nil {
		return false, fmt.Errorf("revoke delivery final: hand off: %w", err)
	}
	return true, nil
}
