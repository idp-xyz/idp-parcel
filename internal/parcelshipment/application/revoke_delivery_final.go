package application

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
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
	Finals      ports.FinalOutcomeStore
	Revocations ports.FinalOutcomeRevocations
	Downstream  ports.FinalOutcomeRevocationHandoff
	// Identities 与 Restored 给恢复仍有效的上一份签收终局用：铸新终局版本，照常交出终局信封。
	Identities   ports.FinalIdentityFactory
	Restored     ports.FinalOutcomeHandoff
	BoundaryLock ports.CancellationBoundaryLock
	Clock        ports.Clock
}

type RevokeDeliveryFinalHandler struct{ deps RevokeDeliveryFinalDeps }

func NewRevokeDeliveryFinalHandler(deps RevokeDeliveryFinalDeps) (*RevokeDeliveryFinalHandler, error) {
	if deps.Finals == nil || deps.Revocations == nil || deps.Downstream == nil || deps.Identities == nil || deps.Restored == nil || deps.BoundaryLock == nil || deps.Clock == nil {
		return nil, errors.New("revoke delivery final: a dependency is missing")
	}
	return &RevokeDeliveryFinalHandler{deps: deps}, nil
}

// ErrRevokeDeliveryFinalUnsettled 说明取不到包裹边界锁或当前终局在锁内动了：回滚重投。
var ErrRevokeDeliveryFinalUnsettled = errors.New("revoke delivery final: the current final could not be settled")

// Handle 令依据这份签收的当前终局失效，答有没有失效一版。当前没有终局、或当前终局依据的是另一份结果（规则没把签收当终局、另一次派送已经
// 重新妥投），都没有东西可失效，不是错；依据它的旧版照样留下失效痕迹。失效之后若更早还有一份没被撤销的签收，终局回到那一份：
// 误登的第二次签收不能把真的第一次也带走。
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
		return false, handler.markOlder(ctx, command)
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
	if err := handler.markOlder(ctx, command); err != nil {
		return false, err
	}
	return true, handler.restoreStanding(ctx, command, current.Final.Version())
}

func (handler *RevokeDeliveryFinalHandler) markOlder(ctx context.Context, command RevokeDeliveryFinalCommand) error {
	if err := handler.deps.Revocations.MarkDeliveryFinalsRevoked(ctx, command.Tenant, command.Parcel, command.Decision,
		command.Reason, command.RevokedAt, handler.deps.Clock.Now()); err != nil {
		return fmt.Errorf("revoke delivery final: %w", err)
	}
	return nil
}

// restoreStanding 把仍有效的上一份签收终局另立一版接回当前位。规则不再问一遍：那一份当时已经判过。旧行不翻回来——下游按责任结果版本认
// 终局，同一版再交一次会被当成重到。
func (handler *RevokeDeliveryFinalHandler) restoreStanding(ctx context.Context, command RevokeDeliveryFinalCommand, revoked domain.FinalOutcomeVersionID) error {
	standing, found, err := handler.deps.Revocations.FindLatestStandingDeliveryFinal(ctx, command.Tenant, command.Parcel)
	if err != nil {
		return fmt.Errorf("revoke delivery final: %w", err)
	}
	if !found {
		return nil
	}
	version, err := restatedVersion(standing.Key.Version, revoked)
	if err != nil {
		return fmt.Errorf("revoke delivery final: restore: %w", err)
	}
	source := standing.Final.Source()
	outcome, err := domain.NewResponsibilityOutcome(domain.ResponsibilityOutcomeSpec{
		Kind: source.Kind(), Parcel: source.Parcel(), Decision: source.Decision(), Execution: source.Execution(),
		Version: version, OccurredAt: source.OccurredAt(),
	})
	if err != nil {
		return fmt.Errorf("revoke delivery final: restore: %w", err)
	}
	finalVersion, err := handler.deps.Identities.NextFinalOutcomeVersionID(ctx)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrRevokeDeliveryFinalUnsettled, err)
	}
	final, err := domain.FormParcelFinalOutcome(domain.ParcelFinalOutcomeSpec{
		Version: finalVersion, Parcel: command.Parcel, Kind: standing.Final.Kind(), Source: outcome, RuleVersion: standing.Final.RuleVersion(),
	})
	if err != nil {
		return fmt.Errorf("revoke delivery final: restore: %w", err)
	}
	record := ports.FinalOutcomeRecord{
		Key:           ports.FinalAdoptionKey{TenantID: command.Tenant, Parcel: command.Parcel, Kind: outcome.Kind(), Version: version},
		ContentDigest: finalContentDigest(outcome), Finalized: true, Final: final, AdoptedAt: handler.deps.Clock.Now(),
	}
	saved, err := handler.deps.Finals.Save(ctx, record)
	if err != nil {
		return fmt.Errorf("revoke delivery final: restore: %w", err)
	}
	if saved != ports.FinalOutcomeSaved {
		return ErrRevokeDeliveryFinalUnsettled
	}
	if err := handler.deps.Restored.HandOffFinalOutcome(ctx, ports.FinalOutcomeHandoffIntent{Record: record}); err != nil {
		return fmt.Errorf("revoke delivery final: restore: hand off: %w", err)
	}
	return nil
}

// restatedVersion 给「同一份内容再次成为当前」另起责任结果版本：由原版本与它接替的那一版终局推出，一次接替恰一个。
func restatedVersion(version domain.ResponsibilityOutcomeVersion, replaced domain.FinalOutcomeVersionID) (domain.ResponsibilityOutcomeVersion, error) {
	digest := sha256.Sum256([]byte(version.String() + "\x00" + replaced.String()))
	return domain.NewResponsibilityOutcomeVersion("RESTATED-" + hex.EncodeToString(digest[:12]))
}
