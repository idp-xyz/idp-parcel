package application

import (
	"context"
	"fmt"
	"time"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// RecoveryVerdict 是追偿那一侧交来的对方一次定论。拒赔时 Currency、AcceptedMinor 与 AmountSequence 都没有。
type RecoveryVerdict struct {
	TenantID       domain.TenantID
	Matter         domain.RecoveryMatterReference
	Response       int
	Parcel         domain.ParcelReference
	Counterparty   domain.RecoveryCounterpartyReference
	LegalEntity    domain.LegalEntityReference
	Reference      string
	Currency       string
	AcceptedMinor  int64
	AmountSequence int
	RespondedAt    time.Time
}

// RecordRecoveryAcknowledgementHandler 把对方认可多少记成要收的钱。认可是要收的上限，不是已经收到；不从给客户的赔付里减。
type RecordRecoveryAcknowledgementHandler struct {
	acknowledgements ports.RecoveryAcknowledgementStore
	clock            ports.Clock
}

func NewRecordRecoveryAcknowledgementHandler(
	acknowledgements ports.RecoveryAcknowledgementStore,
	clock ports.Clock,
) (*RecordRecoveryAcknowledgementHandler, error) {
	if acknowledgements == nil || clock == nil {
		return nil, fmt.Errorf("%w: recovery acknowledgement", ErrNilDependency)
	}
	return &RecordRecoveryAcknowledgementHandler{acknowledgements: acknowledgements, clock: clock}, nil
}

// Record 记下一次定论，须在事务里。拒赔而先前没有认可过的，没有要记的：册上记的是要收的钱。
func (handler *RecordRecoveryAcknowledgementHandler) Record(ctx context.Context, verdict RecoveryVerdict) error {
	acknowledgement := domain.RecoveryAcknowledgement{
		Matter: verdict.Matter, Response: verdict.Response, Parcel: verdict.Parcel, Counterparty: verdict.Counterparty,
		LegalEntity: verdict.LegalEntity, AcknowledgedMinor: verdict.AcceptedMinor, AmountSequence: verdict.AmountSequence,
		Reference: verdict.Reference, RespondedAt: verdict.RespondedAt,
	}
	if verdict.AcceptedMinor == 0 {
		standing, found, err := handler.acknowledgements.FindRecoveryAcknowledgement(ctx, verdict.TenantID, verdict.Matter)
		if err != nil {
			return fmt.Errorf("record recovery acknowledgement: standing: %w", err)
		}
		if !found {
			return nil
		}
		acknowledgement.Currency, acknowledgement.AmountSequence = standing.Currency, standing.AmountSequence
	} else {
		currency, err := domain.NewCurrencyCode(verdict.Currency)
		if err != nil {
			return fmt.Errorf("record recovery acknowledgement: %w", err)
		}
		acknowledgement.Currency = currency
	}
	if !acknowledgement.Valid() {
		return domain.ErrInvalidRecoveryAcknowledgement
	}
	// 没写成就是册上已有更新的一次：晚到的旧答复不盖过它。
	if _, err := handler.acknowledgements.RecordRecoveryAcknowledgement(
		ctx, verdict.TenantID, acknowledgement, handler.clock.Now().UTC(),
	); err != nil {
		return fmt.Errorf("record recovery acknowledgement: %w", err)
	}
	return nil
}
