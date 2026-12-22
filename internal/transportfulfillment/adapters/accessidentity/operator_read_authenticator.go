package accessidentity

import (
	"context"
	"errors"
	"fmt"

	identity "go.idp.xyz/idp-parcel/internal/accessidentity"
	"go.idp.xyz/idp-parcel/internal/platform/customerscope"
	tfhttp "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/http"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
)

// OperatorOperationsReadAuthenticator 实现 tfhttp.OperatorOperationsReadAuthenticator：以主数据与运营查阅读能力面铸信封，
// 不带准入要求——查阅不形成生产事实（ADR-0100 决定四）。答复格的翻译与运营决定口共用 answer。
type OperatorOperationsReadAuthenticator struct {
	minter Minter
}

var _ tfhttp.OperatorOperationsReadAuthenticator = (*OperatorOperationsReadAuthenticator)(nil)

func NewOperatorOperationsReadAuthenticator(minter Minter) (*OperatorOperationsReadAuthenticator, error) {
	if minter == nil {
		return nil, errors.New("transport fulfillment accessidentity: operator operations read authenticator needs a minter")
	}
	return &OperatorOperationsReadAuthenticator{minter: minter}, nil
}

func (authenticator *OperatorOperationsReadAuthenticator) AuthenticateOperationsRead(ctx context.Context, bearerToken string) (domain.TenantID, customerscope.Visibility, error) {
	envelope, err := authenticator.minter.MintOperator(ctx, identity.NewOperatorCredential(bearerToken),
		identity.OperatorRequest{Face: identity.CapabilityMasterDataAndOperationsRead})
	if err != nil {
		return domain.TenantID{}, customerscope.Visibility{}, answer(err)
	}
	tenant, err := domain.NewTenantID(envelope.TenantID())
	if err != nil {
		return domain.TenantID{}, customerscope.Visibility{}, fmt.Errorf("transport fulfillment accessidentity: tenant: %w", err)
	}
	return tenant, customerscope.New(envelope.CustomerVisibility()), nil
}
