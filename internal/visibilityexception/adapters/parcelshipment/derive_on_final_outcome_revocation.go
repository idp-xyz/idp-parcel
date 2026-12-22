package parcelshipment

import (
	"context"
	"fmt"

	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	psports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	veinbox "go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/inbox"
	"go.idp.xyz/idp-parcel/internal/visibilityexception/adapters/veconsume"
	vedomain "go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
)

// FinalOutcomeRevocationFinder 按终局采用键取回失效记录与那一版终局。由 PS 的 FinalOutcomes 满足。
type FinalOutcomeRevocationFinder interface {
	FindByKey(ctx context.Context, key psports.FinalAdoptionKey) (psports.FinalOutcomeRecord, bool, error)
	FindFinalOutcomeRevocation(ctx context.Context, key psports.FinalAdoptionKey) (psports.FinalOutcomeRevocation, bool, error)
}

// DeriveOnFinalOutcomeRevocationAdapter 把终局失效派生进投影：同一事实引用下取代失效的那一版，对客的终局随之退回未终局。
type DeriveOnFinalOutcomeRevocationAdapter struct {
	finals FinalOutcomeRevocationFinder
	derive FinalProjectionHandler
}

func NewDeriveOnFinalOutcomeRevocationAdapter(finals FinalOutcomeRevocationFinder, derive FinalProjectionHandler) (*DeriveOnFinalOutcomeRevocationAdapter, error) {
	if finals == nil || derive == nil {
		return nil, fmt.Errorf("visibility exception parcelshipment adapter: derive on final outcome revocation: a dependency is nil")
	}
	return &DeriveOnFinalOutcomeRevocationAdapter{finals: finals, derive: derive}, nil
}

var _ veinbox.RevokedFinalOutcomeHandler = (*DeriveOnFinalOutcomeRevocationAdapter)(nil)

func (adapter *DeriveOnFinalOutcomeRevocationAdapter) HandleRevokedFinalOutcome(ctx context.Context, revoked veinbox.FormedFinalOutcome) error {
	key, err := finalKeyFor(revoked)
	if err != nil {
		return err
	}
	revocation, found, err := adapter.finals.FindFinalOutcomeRevocation(ctx, key)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrFinalNotVisible, err)
	}
	if !found {
		return fmt.Errorf("%w: revocation of parcel %q kind %q version %q", ErrFinalNotVisible, revoked.Parcel, revoked.Kind, revoked.Version)
	}
	record, found, err := adapter.finals.FindByKey(ctx, key)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrFinalNotVisible, err)
	}
	if !found || !record.Finalized || record.Final.Version() != revocation.FinalVersion {
		return fmt.Errorf("%w: revocation of parcel %q kind %q version %q names no such final",
			ErrFinalRecordInconsistent, revoked.Parcel, revoked.Kind, revoked.Version)
	}
	command, err := finalProjectionCommand(record, psdomain.ResponsibilityOutcomeVersion{}, false, revoked.VoidGeneration)
	if err != nil {
		return err
	}
	command.Fact.Supersedes = command.Fact.Version
	if command.Fact.Version, err = vedomain.NewSourceFactVersion(command.Fact.Version.String() + "#revoked"); err != nil {
		return fmt.Errorf("%w: revocation version: %v", ErrFinalUntranslatableAnswer, err)
	}
	if command.Fact.Kind, err = vedomain.NewSourceFactKind(vedomain.FinalOutcomeRevokedFactKind); err != nil {
		return fmt.Errorf("%w: source fact kind: %v", ErrFinalUntranslatableAnswer, err)
	}
	command.Fact.OccurredAt, command.Fact.EffectiveAt = revocation.RevokedAt, revocation.RevokedAt
	command.Fact.ReceivedAt = revocation.RecordedAt
	result, err := adapter.derive.Handle(ctx, command)
	if err != nil {
		return err
	}
	return veconsume.Consumption(result)
}
