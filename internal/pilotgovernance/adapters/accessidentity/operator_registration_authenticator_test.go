package accessidentity

import (
	"testing"

	identity "go.idp.xyz/idp-parcel/internal/accessidentity"
	governancehttp "go.idp.xyz/idp-parcel/internal/pilotgovernance/adapters/http"
)

// 在线口的五种治理决定与共享接入身份的决定种类一一同拼：两边各写一份词，拼错一个，那一口就永远认证不过。
func TestEveryRegistrationDecisionIsADecisionKindOfTheSameSpelling(t *testing.T) {
	for _, decision := range []governancehttp.RegistrationDecision{
		governancehttp.DecisionAdmissionOpening, governancehttp.DecisionSuspension, governancehttp.DecisionProposal,
		governancehttp.DecisionConfirmation, governancehttp.DecisionProposalWithdrawal,
	} {
		kind, known := registrationDecisionKind(decision)
		parsed, err := identity.ParseDecisionKind(string(decision))
		if !known || kind != parsed || err != nil {
			t.Errorf("%s → (%s, %v)，共享接入身份认作 (%s, %v)", decision, kind, known, parsed, err)
		}
	}
	if _, known := registrationDecisionKind("GOVERNANCE_SOMETHING_ELSE"); known {
		t.Error("集合外的词被认了")
	}
}
