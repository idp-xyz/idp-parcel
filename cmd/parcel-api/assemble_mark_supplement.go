package main

import (
	"context"
	"fmt"

	bentoapp "go.idp.xyz/idp-bento-go/application"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	nodeopshttp "go.idp.xyz/idp-parcel/internal/nodeoperations/adapters/http"
	nodeopsapp "go.idp.xyz/idp-parcel/internal/nodeoperations/application"
)

// transactionalMarkSupplement 把补录包进一笔事务，理由同 transactionalIdentityRecheck：身份判断里的包裹锁、追加的那一版与它的收寄
// 意图必须同生共死；身份核对读不动时编排交回 error，整笔回滚、什么也不写。
type transactionalMarkSupplement struct {
	transactor bentoapp.Transactor
	inner      *nodeopsapp.RecheckPendingIdentityHandler
}

var _ nodeopshttp.MarkSupplementHandler = transactionalMarkSupplement{}

func (supplement transactionalMarkSupplement) Supplement(
	ctx context.Context,
	command nodeopsapp.SupplementMarkCommand,
) (nodeopsapp.SupplementMarkResult, error) {
	var result nodeopsapp.SupplementMarkResult
	err := supplement.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		supplemented, supplementErr := supplement.inner.Supplement(txCtx, command)
		if supplementErr != nil {
			return supplementErr
		}
		result = supplemented
		return nil
	})
	if err != nil {
		return nodeopsapp.SupplementMarkResult{}, err
	}
	return result, nil
}

// buildMarkSupplementOrchestration 装配 `/node-operations/mark-supplements` 的真编排。补录走的是重核那一份依赖：同一份身份判断、
// 同一本收寄册、同一只意图交付。
func buildMarkSupplementOrchestration(db *bentopg.DB) (nodeopshttp.MarkSupplementHandler, error) {
	deps, err := buildIdentityRecheckDeps(db)
	if err != nil {
		return nil, err
	}
	handler, err := nodeopsapp.NewRecheckPendingIdentityHandler(deps)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: mark supplement orchestration: %w", err)
	}
	return transactionalMarkSupplement{transactor: db.Transactor(), inner: handler}, nil
}
