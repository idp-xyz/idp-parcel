package accessidentity

import (
	"context"
	"errors"
	"fmt"

	identity "go.idp.xyz/idp-parcel/internal/accessidentity"
	pricinghttp "go.idp.xyz/idp-parcel/internal/parcelpricing/adapters/http"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
)

// OperatorAccessAdministrationAuthenticator 以操作者接入管理能力面铸信封。本上下文只有两条职责规则的登记与它给管理者的读回
// 挂这一面：规则约束的是持登记册配置写的人，登记它的不能是同一格授予。不带准入要求——登记一条规则不形成生产事实。
type OperatorAccessAdministrationAuthenticator struct {
	minter Minter
}

var _ pricinghttp.OperatorAccessAdministrationAuthenticator = (*OperatorAccessAdministrationAuthenticator)(nil)

func NewOperatorAccessAdministrationAuthenticator(minter Minter) (*OperatorAccessAdministrationAuthenticator, error) {
	if minter == nil {
		return nil, errors.New("pricing accessidentity: operator access administration authenticator needs a minter")
	}
	return &OperatorAccessAdministrationAuthenticator{minter: minter}, nil
}

func (authenticator *OperatorAccessAdministrationAuthenticator) AuthenticateAccessAdministration(
	ctx context.Context,
	bearerToken string,
) (pricinghttp.OperatorIdentity, error) {
	envelope, err := authenticator.minter.MintOperator(ctx, identity.NewOperatorCredential(bearerToken),
		identity.OperatorRequest{Face: identity.CapabilityOperatorAccessAdministration})
	if err != nil {
		return pricinghttp.OperatorIdentity{}, answer(err)
	}
	tenant, err := domain.NewTenantID(envelope.TenantID())
	if err != nil {
		return pricinghttp.OperatorIdentity{}, fmt.Errorf("pricing accessidentity: tenant: %w", err)
	}
	subject := envelope.Subject()
	return pricinghttp.OperatorIdentity{Tenant: tenant, Operator: subject.Issuer() + "#" + subject.Subject()}, nil
}

// HoldableOperatorGrants 答操作者主体可能持有的授予全集：就是登记册配置写那一面会译进授予集的几格能力面。两处读同一份
// grantableFaces，加一格能力面时登记面与批准门、复核门不会一边认一边不认。
type HoldableOperatorGrants struct{}

var _ ports.HoldableOperatorGrants = HoldableOperatorGrants{}

func (HoldableOperatorGrants) HoldableOperatorGrants() []domain.OperatorGrant {
	grants := make([]domain.OperatorGrant, 0, len(grantableFaces))
	for _, face := range grantableFaces {
		grant, err := domain.NewOperatorGrant(face.String())
		if err != nil {
			// 能力面的字面量是产品定死的非空串；立不住说明这份清单被改坏了，不交一份缺了格的清单出去。
			panic(fmt.Sprintf("pricing accessidentity: grantable face %q is not an operator grant: %v", face, err))
		}
		grants = append(grants, grant)
	}
	return grants
}
