package accessidentity

import (
	"context"
	"errors"
	"fmt"

	identity "go.idp.xyz/idp-parcel/internal/accessidentity"
	commercialhttp "go.idp.xyz/idp-parcel/internal/partycommercial/adapters/http"
	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
)

// OperatorAccessAdministrationAuthenticator 以操作者接入管理能力面铸信封。本上下文只有审批职责规则的登记与它给管理者的
// 读回挂这一面：规则约束的是持登记册配置写的人，登记它的不能是同一格授予。不带准入要求——登记一条规则不形成生产事实。
type OperatorAccessAdministrationAuthenticator struct {
	minter Minter
}

var _ commercialhttp.OperatorAccessAdministrationAuthenticator = (*OperatorAccessAdministrationAuthenticator)(nil)

func NewOperatorAccessAdministrationAuthenticator(minter Minter) (*OperatorAccessAdministrationAuthenticator, error) {
	if minter == nil {
		return nil, errors.New("party commercial accessidentity: operator access administration authenticator needs a minter")
	}
	return &OperatorAccessAdministrationAuthenticator{minter: minter}, nil
}

func (authenticator *OperatorAccessAdministrationAuthenticator) AuthenticateAccessAdministration(
	ctx context.Context,
	bearerToken string,
) (commercialhttp.OperatorIdentity, error) {
	envelope, err := authenticator.minter.MintOperator(ctx, identity.NewOperatorCredential(bearerToken),
		identity.OperatorRequest{Face: identity.CapabilityOperatorAccessAdministration})
	if err != nil {
		return commercialhttp.OperatorIdentity{}, answer(err)
	}
	tenant, err := domain.NewTenantID(envelope.TenantID())
	if err != nil {
		return commercialhttp.OperatorIdentity{}, fmt.Errorf("party commercial accessidentity: tenant: %w", err)
	}
	operator, err := operatorSubjectOf(envelope)
	if err != nil {
		return commercialhttp.OperatorIdentity{}, err
	}
	return commercialhttp.OperatorIdentity{Tenant: tenant, Operator: operator}, nil
}

// HoldableApproverLevels 答操作者主体可能持有的等级全集：就是 operatorSubjectOf 会译进授予集的那几格能力面。审批职责
// 规则的登记面据它拦住一条谁也满足不了的规则；两处读同一份 grantableFaces，加一格能力面时不会一边认一边不认。
type HoldableApproverLevels struct{}

var _ ports.HoldableApproverLevels = HoldableApproverLevels{}

func (HoldableApproverLevels) HoldableApproverLevels() []domain.AuthorityLevel {
	levels := make([]domain.AuthorityLevel, 0, len(grantableFaces))
	for _, face := range grantableFaces {
		level, err := domain.NewAuthorityLevel(face.String())
		if err != nil {
			// 能力面的字面量是产品定死的非空串；立不住说明这份清单被改坏了，不交一份缺了格的清单出去。
			panic(fmt.Sprintf("party commercial accessidentity: grantable face %q is not an authority level: %v", face, err))
		}
		levels = append(levels, level)
	}
	return levels
}
