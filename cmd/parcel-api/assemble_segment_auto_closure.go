package main

import (
	"context"
	"fmt"

	bentoapp "go.idp.xyz/idp-bento-go/application"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	tfhttp "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/http"
	tfpostgres "go.idp.xyz/idp-parcel/internal/transportfulfillment/adapters/postgres"
	tfapp "go.idp.xyz/idp-parcel/internal/transportfulfillment/application"
)

// transactionalSegmentAutoClosureRuleRegistrar 把每次登记包进一笔事务：登记册的写口按框架合同无事务即拒，事务边界归装配点。
type transactionalSegmentAutoClosureRuleRegistrar struct {
	transactor bentoapp.Transactor
	inner      *tfapp.RegisterSegmentAutoClosureRuleHandler
}

var _ tfhttp.SegmentAutoClosureRuleRegistrar = transactionalSegmentAutoClosureRuleRegistrar{}

func (registrar transactionalSegmentAutoClosureRuleRegistrar) Register(
	ctx context.Context,
	command tfapp.RegisterSegmentAutoClosureRuleCommand,
) (tfapp.RegisterSegmentAutoClosureRuleResult, error) {
	var result tfapp.RegisterSegmentAutoClosureRuleResult
	err := registrar.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		handled, handleErr := registrar.inner.Register(txCtx, command)
		if handleErr != nil {
			return handleErr
		}
		result = handled
		return nil
	})
	if err != nil {
		return tfapp.RegisterSegmentAutoClosureRuleResult{}, err
	}
	return result, nil
}

// buildSegmentAutoClosureRuleRegistration 装配自动关段规则的登记。按规则关段不在本进程：那是派发进程的一拍。
func buildSegmentAutoClosureRuleRegistration(db *bentopg.DB) (transactionalSegmentAutoClosureRuleRegistrar, error) {
	rules, err := tfpostgres.NewSegmentAutoClosures(db)
	if err != nil {
		return transactionalSegmentAutoClosureRuleRegistrar{}, fmt.Errorf("parcel-api: segment auto closure rules: %w", err)
	}
	return transactionalSegmentAutoClosureRuleRegistrar{
		transactor: db.Transactor(),
		inner: tfapp.NewRegisterSegmentAutoClosureRuleHandler(tfapp.RegisterSegmentAutoClosureRuleDeps{
			Rules: rules, Clock: systemClock{},
		}),
	}, nil
}
