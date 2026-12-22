package main

import (
	"context"
	"errors"

	"go.idp.xyz/idp-parcel/internal/platform/cataloguepage"
	saapplication "go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	saports "go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

func init() {
	registerUnwired(claimCompensationWiring{
		standing: unwiredClaimCompensations{}, decisions: unwiredClaimCompensations{}, catalogue: unwiredClaimCompensations{},
	})
}

// 不接库的赔付核定：路由与准入的测试只看请求到没到它，不看它答了什么。
type unwiredClaimCompensations struct{}

func (unwiredClaimCompensations) Standing(
	context.Context, sadomain.TenantID, saapplication.CompensationQuery,
) (saapplication.CompensationStanding, saapplication.LossRefusal, error) {
	return saapplication.CompensationStanding{}, "", errors.New("unwired")
}

func (unwiredClaimCompensations) DecideClaimCompensation(
	context.Context, saapplication.DecideClaimCompensationCommand,
) (saapplication.ClaimCompensationResult, error) {
	return saapplication.ClaimCompensationResult{}, errors.New("unwired")
}

func (unwiredClaimCompensations) ListClaimCompensations(
	context.Context, sadomain.TenantID, sadomain.CustomerVisibility, int, cataloguepage.Query,
) (cataloguepage.Result[saports.ClaimCompensationStanding], error) {
	return cataloguepage.Result[saports.ClaimCompensationStanding]{}, errors.New("unwired")
}
