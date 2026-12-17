package main

import (
	"context"
	"errors"

	saapplication "go.idp.xyz/idp-parcel/internal/settlementaccounting/application"
	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
)

func init() {
	registerUnwired(recoveryAmountWiring{standing: unwiredRecoveryAmounts{}, decisions: unwiredRecoveryAmounts{}})
}

// 不接库的应追偿金额：路由与准入的测试只看请求到没到它，不看它答了什么。
type unwiredRecoveryAmounts struct{}

func (unwiredRecoveryAmounts) Standing(
	context.Context, sadomain.TenantID, saapplication.RecoveryAmountQuery,
) (saapplication.RecoveryAmountStanding, saapplication.LossRefusal, error) {
	return saapplication.RecoveryAmountStanding{}, "", errors.New("unwired")
}

func (unwiredRecoveryAmounts) DecideRecoveryAmount(
	context.Context, saapplication.DecideRecoveryAmountCommand,
) (saapplication.RecoveryAmountResult, error) {
	return saapplication.RecoveryAmountResult{}, errors.New("unwired")
}
