package accessidentity

import (
	"context"
	"errors"
	"fmt"

	identity "go.idp.xyz/idp-parcel/internal/accessidentity"
	governancehttp "go.idp.xyz/idp-parcel/internal/pilotgovernance/adapters/http"
)

// OperatorRegistrationAuthenticator 实现 governancehttp.RegistrationAuthenticator：以运营决定能力面、按各口的那一种治理决定铸
// 信封。不带准入要求——治理登记开的正是准入，要了就谁也开不了第一扇门（共享接入身份把这几种记为没有哪一口问准入）。
type OperatorRegistrationAuthenticator struct {
	minter Minter
}

var _ governancehttp.RegistrationAuthenticator = (*OperatorRegistrationAuthenticator)(nil)

func NewOperatorRegistrationAuthenticator(minter Minter) (*OperatorRegistrationAuthenticator, error) {
	if minter == nil {
		return nil, errors.New("pilot governance accessidentity: operator registration authenticator needs a minter")
	}
	return &OperatorRegistrationAuthenticator{minter: minter}, nil
}

// AuthenticateRegistration 交回租户与操作者。操作者写成「OPERATOR/发行方#sub」：sub 只在它的发行方之内唯一，与各登记口记
// 操作证据的写法同形。
func (authenticator *OperatorRegistrationAuthenticator) AuthenticateRegistration(
	ctx context.Context,
	bearerToken string,
	decision governancehttp.RegistrationDecision,
) (governancehttp.Requester, error) {
	kind, known := registrationDecisionKind(decision)
	if !known {
		return governancehttp.Requester{}, fmt.Errorf("pilot governance accessidentity: unknown registration decision %q", decision)
	}
	envelope, err := authenticator.minter.MintOperator(ctx, identity.NewOperatorCredential(bearerToken),
		identity.OperatorRequest{Face: identity.CapabilityOperationDecision, DecisionKind: kind})
	if err != nil {
		return governancehttp.Requester{}, answerOperationsRead(err)
	}
	subject := envelope.Subject()
	return governancehttp.Requester{
		Tenant:   envelope.TenantID(),
		Operator: "OPERATOR/" + subject.Issuer() + "#" + subject.Subject(),
	}, nil
}

func registrationDecisionKind(decision governancehttp.RegistrationDecision) (identity.DecisionKind, bool) {
	switch decision {
	case governancehttp.DecisionAdmissionOpening:
		return identity.DecisionGovernanceAdmissionOpening, true
	case governancehttp.DecisionSuspension:
		return identity.DecisionGovernanceSuspension, true
	case governancehttp.DecisionProposal:
		return identity.DecisionGovernanceProposal, true
	case governancehttp.DecisionConfirmation:
		return identity.DecisionGovernanceConfirmation, true
	case governancehttp.DecisionProposalWithdrawal:
		return identity.DecisionGovernanceProposalWithdrawal, true
	default:
		return "", false
	}
}
