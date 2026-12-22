package accessidentity

import (
	"context"
	"errors"
	"fmt"

	identity "go.idp.xyz/idp-parcel/internal/accessidentity"
	settlementhttp "go.idp.xyz/idp-parcel/internal/settlementaccounting/adapters/http"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

// OperatorRegistryAuthenticator 实现 settlementhttp.OperatorRegistryAuthenticator：以登记册配置写能力面铸信封。不带准入要求——
// 登记一行结算参数不形成生产事实（ADR-0100 决定四），与关务、网络各族的登记写面同一判据。
type OperatorRegistryAuthenticator struct {
	minter OperatorMinter
}

var _ settlementhttp.OperatorRegistryAuthenticator = (*OperatorRegistryAuthenticator)(nil)

func NewOperatorRegistryAuthenticator(minter OperatorMinter) (*OperatorRegistryAuthenticator, error) {
	if minter == nil {
		return nil, errors.New("settlement accounting accessidentity: operator registry authenticator needs a minter")
	}
	return &OperatorRegistryAuthenticator{minter: minter}, nil
}

func (authenticator *OperatorRegistryAuthenticator) AuthenticateRegistryWrite(ctx context.Context, bearerToken string) (domain.TenantID, domain.CustomerVisibility, error) {
	envelope, err := authenticator.minter.MintOperator(ctx, identity.NewOperatorCredential(bearerToken),
		identity.OperatorRequest{Face: identity.CapabilityRegistryConfigurationWrite})
	if err != nil {
		return domain.TenantID{}, domain.CustomerVisibility{}, answerOperationsRead(err)
	}
	tenant, err := domain.NewTenantID(envelope.TenantID())
	if err != nil {
		return domain.TenantID{}, domain.CustomerVisibility{}, fmt.Errorf("settlement accounting accessidentity: tenant: %w", err)
	}
	return tenant, domain.NewCustomerVisibility(envelope.CustomerVisibility()), nil
}
