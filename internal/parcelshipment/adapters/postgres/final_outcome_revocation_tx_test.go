package postgres_test

import (
	"errors"
	"testing"
	"time"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	adapter "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// Covers: PBC-08 行为面——终局失效的写口与信封、处置收尾登记的写口，在无事务上下文必须被拒绝。
func TestTheFinalRevocationAndCompletionWritesRefuseToRunOutsideATransaction(t *testing.T) {
	handoff, db, _ := newFinalOutcomeHandoffFixture(t)
	finals, err := adapter.NewFinalOutcomes(db)
	if err != nil {
		t.Fatal(err)
	}
	completions, err := adapter.NewPostIntakeCompletions(db)
	if err != nil {
		t.Fatal(err)
	}
	at := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	key := ports.FinalAdoptionKey{
		TenantID: mustBuild(t, domain.NewTenantID, "tenant-1"), Parcel: mustBuild(t, domain.NewDeclaredParcelID, "parcel-1"),
		Kind: domain.EffectiveDeliveryOutcome, Version: mustBuild(t, domain.NewResponsibilityOutcomeVersion, "delivery/v1"),
	}
	revocation := ports.FinalOutcomeRevocation{
		Key: key, FinalVersion: mustBuild(t, domain.NewFinalOutcomeVersionID, "final-1"), Reason: "SYN-REASON", RevokedAt: at, RecordedAt: at,
	}
	if _, err := finals.RevokeCurrentFinal(t.Context(), revocation); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务失效应返回 ErrTransactionRequired，实得：%v", err)
	}
	decision := mustBuild(t, domain.NewResponsibilityDecisionReference, "SYN-DECISION")
	if err := finals.MarkDeliveryFinalsRevoked(t.Context(), key.TenantID, key.Parcel, decision, "SYN-REASON", at, at); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务给旧版留失效痕迹应返回 ErrTransactionRequired，实得：%v", err)
	}
	if err := handoff.HandOffFinalOutcomeRevocation(t.Context(), revocation); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务入队应返回 ErrTransactionRequired，实得：%v", err)
	}
	if err := completions.RecordPostIntakeCompletion(t.Context(), ports.PostIntakeCompletion{
		Key: key, DecisionVersion: 1, Evidence: "SYN-EVIDENCE", OccurredAt: at, RegisteredAt: at,
		RegisteredBy: mustBuild(t, domain.NewPostIntakeDispositionDeciderReference, "SYN-OPERATOR-01"),
	}); !errors.Is(err, bentopg.ErrTransactionRequired) {
		t.Errorf("无事务登记应返回 ErrTransactionRequired，实得：%v", err)
	}
}
