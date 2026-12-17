package visibilityexception

import (
	"context"
	"fmt"

	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	saports "go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
	vedomain "go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
)

// RecoverySource 是向追偿那一侧取一项追偿的窄口；真实装配交给它的 adapters/postgres.Recoveries。
type RecoverySource interface {
	Find(ctx context.Context, tenant vedomain.TenantID, id vedomain.RecoveryMatterID) (*vedomain.RecoveryMatter, bool, error)
}

// RecoveriesForAmount 实现 saports.RecoveryMatterView。
type RecoveriesForAmount struct {
	recoveries RecoverySource
}

func NewRecoveriesForAmount(recoveries RecoverySource) (*RecoveriesForAmount, error) {
	if recoveries == nil {
		return nil, fmt.Errorf("settlement accounting visibilityexception adapter: recovery source is nil")
	}
	return &RecoveriesForAmount{recoveries: recoveries}, nil
}

var _ saports.RecoveryMatterView = (*RecoveriesForAmount)(nil)

func (view *RecoveriesForAmount) LoadRecoveryForAmount(
	ctx context.Context,
	tenant sadomain.TenantID,
	matter sadomain.RecoveryMatterReference,
) (saports.RecoveryForAmount, bool, error) {
	none := saports.RecoveryForAmount{}
	veTenant, err := vedomain.NewTenantID(tenant.String())
	if err != nil {
		return none, false, fmt.Errorf("%w: tenant: %v", ErrUntranslatableAnswer, err)
	}
	id, err := vedomain.NewRecoveryMatterID(matter.String())
	if err != nil {
		return none, false, fmt.Errorf("%w: recovery matter: %v", ErrUntranslatableAnswer, err)
	}
	found, present, err := view.recoveries.Find(ctx, veTenant, id)
	if err != nil {
		return none, false, fmt.Errorf("load recovery for amount: %w", err)
	}
	if !present {
		return none, false, nil
	}
	answer := saports.RecoveryForAmount{
		Parcel:       found.Parcel().String(),
		Kind:         found.Kind().String(),
		Counterparty: found.Counterparty().String(),
		Grounds:      found.Grounds(),
		LegalEntity:  found.LegalEntity().String(),
	}
	if agreement, agreed := found.Agreement(); agreed {
		answer.Agreement = agreement.String()
	}
	if reference, linked := found.Claim(); linked {
		claim, err := sadomain.NewCompensatedClaim(reference.Batch.String(), reference.Item.String())
		if err != nil {
			return none, false, fmt.Errorf("%w: claim of recovery: %v", ErrUntranslatableAnswer, err)
		}
		answer.Claim = &claim
	}
	_, answer.Closed = found.Closure()
	if verdict, decided := found.Verdict(); decided {
		answer.Accepted = verdict.Answer != vedomain.RecoveryRejected
	}
	return answer, true, nil
}
