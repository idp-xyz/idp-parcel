package ports

import (
	"context"
	"time"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
)

// PostIntakeCompletion 是一次收寄后处置办完的登记留痕：哪一版处置决定、以哪种责任结果收尾、凭哪份原件、谁登的。终局本体在终局采用账上，
// 这里只回答「谁照着什么登的」。
type PostIntakeCompletion struct {
	Key             FinalAdoptionKey
	DecisionVersion int
	Evidence        string
	OccurredAt      time.Time
	RegisteredBy    domain.PostIntakeDispositionDeciderReference
	RegisteredAt    time.Time
}

// PostIntakeCompletions 是收尾登记的留痕册，与终局同一事务写。
type PostIntakeCompletions interface {
	RecordPostIntakeCompletion(ctx context.Context, completion PostIntakeCompletion) error
}

// FinalOutcomeRevocation 是一版终局的失效：指名失效的那一版、为什么、哪天起不算数。
type FinalOutcomeRevocation struct {
	Key          FinalAdoptionKey
	FinalVersion domain.FinalOutcomeVersionID
	Reason       string
	RevokedAt    time.Time
	RecordedAt   time.Time
}

// FinalOutcomeRevocations 记终局失效：留痕并把那一版翻下当前位，历史行不删。答 false 说明那一版此刻已不是当前终局。
type FinalOutcomeRevocations interface {
	RevokeCurrentFinal(ctx context.Context, revocation FinalOutcomeRevocation) (bool, error)
	FindFinalOutcomeRevocation(ctx context.Context, key FinalAdoptionKey) (FinalOutcomeRevocation, bool, error)
	// MarkDeliveryFinalsRevoked 给依据同一份签收、已不在当前位的各版也留痕：之后恢复旧终局时不会恢复到它们。
	MarkDeliveryFinalsRevoked(ctx context.Context, tenant domain.TenantID, parcel domain.DeclaredParcelID,
		decision domain.ResponsibilityDecisionReference, reason string, revokedAt, recordedAt time.Time) error
	// FindLatestStandingDeliveryFinal 找签收没被撤销过的最近一版签收终局，不论它此刻是不是当前位。
	FindLatestStandingDeliveryFinal(ctx context.Context, tenant domain.TenantID, parcel domain.DeclaredParcelID) (FinalOutcomeRecord, bool, error)
}

// FinalOutcomeRevocationHandoff 把终局失效写入 Outbox，与留痕同一事务；一版终局至多一封。
type FinalOutcomeRevocationHandoff interface {
	HandOffFinalOutcomeRevocation(ctx context.Context, revocation FinalOutcomeRevocation) error
}
