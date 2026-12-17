package visibilityexception_test

import (
	"context"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/visibilityexception"
	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	vedomain "go.idp.xyz/idp-parcel/internal/visibilityexception/domain"
)

type recoveryDouble struct{ matter *vedomain.RecoveryMatter }

func (double recoveryDouble) Find(context.Context, vedomain.TenantID, vedomain.RecoveryMatterID) (*vedomain.RecoveryMatter, bool, error) {
	return double.matter, double.matter != nil, nil
}

// Covers: 核定要知道的几格逐格译过来；对方最近一次定论是认可就说已认可，拒赔不算；结束了的说结束了；没有的一项如实答没有。
func TestARecoveryMatterIsTranslatedForItsAmount(t *testing.T) {
	at := time.Date(2026, 12, 10, 2, 0, 0, 0, time.UTC)
	matter, err := vedomain.OpenRecoveryMatter(vedomain.RecoveryMatterSpec{
		ID: value(t, vedomain.NewRecoveryMatterID, "RM-1"), Parcel: value(t, vedomain.NewTrackedParcelReference, "SYN-PARCEL-1"),
		Kind: value(t, vedomain.NewClaimKindReference, "LOSS"), Counterparty: value(t, vedomain.NewCounterpartyReference, "SYN-HAIYU"),
		Agreement: value(t, vedomain.NewLiabilityBasisReference, "SYN-AGREEMENT-1/v2"), LegalEntity: value(t, vedomain.NewLegalEntityReference, "SYN-LE-01"),
		Claim:    vedomain.ClaimReference{Batch: value(t, vedomain.NewClaimBatchReference, "SYN-BATCH-1"), Item: value(t, vedomain.NewClaimItemID, "SYN-ITEM-1")},
		OpenedBy: "SYN-OPERATOR", OpenedAt: at,
	})
	if err != nil {
		t.Fatal(err)
	}
	load := func(double recoveryDouble) (found bool, closed, accepted bool) {
		t.Helper()
		view, err := visibilityexception.NewRecoveriesForAmount(double)
		if err != nil {
			t.Fatal(err)
		}
		answer, found, err := view.LoadRecoveryForAmount(t.Context(), value(t, sadomain.NewTenantID, "tenant-1"), value(t, sadomain.NewRecoveryMatterReference, "RM-1"))
		if err != nil {
			t.Fatal(err)
		}
		if found && (answer.Parcel != "SYN-PARCEL-1" || answer.Kind != "LOSS" || answer.Counterparty != "SYN-HAIYU" || answer.Agreement != "SYN-AGREEMENT-1/v2" ||
			answer.LegalEntity != "SYN-LE-01" || answer.Claim == nil || answer.Claim.Item() != "SYN-ITEM-1") {
			t.Fatalf("译出来 = %+v", answer)
		}
		return found, answer.Closed, answer.Accepted
	}
	if found, _, _ := load(recoveryDouble{}); found {
		t.Fatal("没有的一项答成了有")
	}
	step := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
	}
	if found, closed, accepted := load(recoveryDouble{matter}); !found || closed || accepted {
		t.Fatalf("刚立的一项 = %v %v %v", found, closed, accepted)
	}
	step(matter.RecordAction(vedomain.RecoveryAction{
		Kind: vedomain.FormalAssertion, Milestone: vedomain.RecoverySubmitted, Channel: "邮件", Content: "索赔函", OccurredAt: at, RecordedBy: "SYN-OPERATOR", RecordedAt: at,
	}))
	step(matter.LearnAmount(vedomain.RecoveryAmount{Sequence: 1, Currency: "USD", TotalMinor: 5000, DecidedAt: at}))
	respond := func(answer vedomain.RecoveryAnswer) {
		t.Helper()
		step(matter.RecordResponse(vedomain.RecoveryResponse{Answer: answer, Reference: "SYN-REPLY", RespondedAt: at, RecordedBy: "SYN-OPERATOR", RecordedAt: at}))
	}
	respond(vedomain.RecoveryAccepted)
	if _, _, accepted := load(recoveryDouble{matter}); !accepted {
		t.Fatal("对方认可了却说没有")
	}
	respond(vedomain.RecoveryRejected)
	step(matter.Close(vedomain.RecoveryClosure{Reason: "不追了", ClosedBy: "SYN-OPERATOR", ClosedAt: at}))
	if _, closed, accepted := load(recoveryDouble{matter}); !closed || accepted {
		t.Fatalf("拒赔又结束 = %v %v", closed, accepted)
	}
}
