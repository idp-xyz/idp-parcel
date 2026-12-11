package domain_test

import (
	"errors"
	"testing"
	"time"

	"go.idp.xyz/idp-parcel/internal/pilotgovernance/domain"
)

// 两人规则：提议人不能确认自己的提议，别人不能替提议人撤回；关上的提议谁也动不了。开通与暂停不走提议册。
func TestARegistrationProposalTakesASecondPerson(t *testing.T) {
	at := time.Date(2026, 12, 10, 8, 0, 0, 0, time.UTC)
	proposal, err := domain.NewRegistrationProposal("SYN-PROPOSAL-1", domain.ChannelCommandStageReview, []byte(`{}`), "OPERATOR/SYN-ISSUER#alice", at)
	if err != nil {
		t.Fatal(err)
	}
	if err := proposal.CheckConfirmation("OPERATOR/SYN-ISSUER#alice"); !errors.Is(err, domain.ErrSelfConfirmation) {
		t.Fatalf("自己确认 err = %v", err)
	}
	if err := proposal.CheckConfirmation("OPERATOR/SYN-ISSUER#bob"); err != nil {
		t.Fatalf("别人确认 err = %v", err)
	}
	if err := proposal.CheckWithdrawal("OPERATOR/SYN-ISSUER#bob"); !errors.Is(err, domain.ErrNotTheProposer) {
		t.Fatalf("别人撤回 err = %v", err)
	}
	if err := proposal.CheckWithdrawal("OPERATOR/SYN-ISSUER#alice"); err != nil {
		t.Fatalf("提议人撤回 err = %v", err)
	}
	proposal.State = domain.ProposalWithdrawn
	if err := proposal.CheckConfirmation("OPERATOR/SYN-ISSUER#bob"); !errors.Is(err, domain.ErrProposalClosed) {
		t.Fatalf("撤回之后确认 err = %v", err)
	}
	for _, command := range []domain.ChannelCommand{domain.ChannelCommandSuspend, domain.ChannelCommandAuthorityInterval} {
		if _, err := domain.NewRegistrationProposal("SYN-PROPOSAL-2", command, []byte(`{}`), "OPERATOR/SYN-ISSUER#alice", at); !errors.Is(err, domain.ErrProposalCommandNotTwoPerson) {
			t.Fatalf("%s 进了提议册：%v", command, err)
		}
	}
	if _, err := domain.NewRegistrationProposal(" ", domain.ChannelCommandResume, []byte(`{}`), "OPERATOR/SYN-ISSUER#alice", at); !errors.Is(err, domain.ErrIncompleteRegistrationProposal) {
		t.Fatalf("缺标识 err = %v", err)
	}
}
