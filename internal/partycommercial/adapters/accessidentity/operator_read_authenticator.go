package accessidentity

import (
	"context"
	"errors"
	"fmt"

	identity "go.idp.xyz/idp-parcel/internal/accessidentity"
	commercialhttp "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/http"
	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
)

// OperatorOperationsReadAuthenticator 以主数据与运营查阅读能力面铸信封，不带准入要求——目录查阅不形成生产事实
// （ADR-0100 决定四、ADR-0077）。
type OperatorOperationsReadAuthenticator struct {
	minter Minter
}

var _ commercialhttp.OperatorOperationsReadAuthenticator = (*OperatorOperationsReadAuthenticator)(nil)

func NewOperatorOperationsReadAuthenticator(minter Minter) (*OperatorOperationsReadAuthenticator, error) {
	if minter == nil {
		return nil, errors.New("party commercial accessidentity: operator operations read authenticator needs a minter")
	}
	return &OperatorOperationsReadAuthenticator{minter: minter}, nil
}

func (authenticator *OperatorOperationsReadAuthenticator) AuthenticateOperationsRead(ctx context.Context, bearerToken string) (domain.TenantID, error) {
	tenant, _, err := authenticator.ReadReferenceVisibility(ctx, bearerToken)
	return tenant, err
}

func (authenticator *OperatorOperationsReadAuthenticator) ReadReferenceVisibility(ctx context.Context, bearerToken string) (domain.TenantID, commercialhttp.ReferenceVisibility, error) {
	var scope commercialhttp.ReferenceVisibility
	envelope, err := authenticator.minter.MintOperator(ctx, identity.NewOperatorCredential(bearerToken),
		identity.OperatorRequest{Face: identity.CapabilityMasterDataAndOperationsRead})
	if err != nil {
		return domain.TenantID{}, scope, answer(err)
	}
	tenant, err := domain.NewTenantID(envelope.TenantID())
	if err != nil {
		return domain.TenantID{}, scope, fmt.Errorf("party commercial accessidentity: tenant: %w", err)
	}
	scope.AllCustomers, scope.Customers = envelope.CustomerVisibility()
	scope.AllWarehouses, scope.Warehouses = envelope.WarehouseVisibility()
	return tenant, scope, nil
}
