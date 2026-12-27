package main

import (
	"context"
	"errors"
	"fmt"

	bentoapp "go.idp.xyz/idp-bento-go/application"
	bentopg "go.idp.xyz/idp-bento-go/postgres"
	"go.idp.xyz/idp-bento-go/postgres/outbox"

	nodeopshttp "go.idp.xyz/idp-parcel/internal/nodeoperations/adapters/http"
	nonetwork "go.idp.xyz/idp-parcel/internal/nodeoperations/adapters/networkrouting"
	nopostgres "go.idp.xyz/idp-parcel/internal/nodeoperations/adapters/postgres"
	nodeopsapp "go.idp.xyz/idp-parcel/internal/nodeoperations/application"
)

// transactionalConsolidation 把集运六口各包进一笔事务：单元那一步与它的来源事实必须同生共死。一笔只调一口，锁序约定见
// nodeopsapp.ConsolidateParcelsHandler。
type transactionalConsolidation struct {
	transactor bentoapp.Transactor
	inner      *nodeopsapp.ConsolidateParcelsHandler
	judge      *nodeopsapp.DirectionalBasisJudge
}

var _ nodeopshttp.ConsolidationHandler = transactionalConsolidation{}

// errStepNotKept 让一笔事务退回而答案照给：编排答了来源冲突，这一步却可能已经写了单元。它不出这个文件。
var errStepNotKept = errors.New("parcel-api: the consolidation step is answered but not kept")

// within 跑一步。封装快照意图没交出去时编排答`已封装`带续办引用，由批量导入的报告说给内勤；在线这一口没有人接着续办，所以整笔退回，
// 人再按一次就是重来。来源冲突也整笔退回：同一来源标识的两份内容同时到，后到的那份要到写完单元才撞上，留着它单元里就多出一步没有
// 作业事实的动作。
func (consolidation transactionalConsolidation) within(
	ctx context.Context,
	step func(context.Context) (nodeopsapp.ConsolidationResult, error),
) (nodeopsapp.ConsolidationResult, error) {
	var result nodeopsapp.ConsolidationResult
	err := consolidation.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		handled, handleErr := step(txCtx)
		if handleErr != nil {
			return handleErr
		}
		if reference := handled.HandoffReference(); reference != "" {
			return fmt.Errorf("parcel-api: sealed snapshot was not handed off: %s", reference)
		}
		result = handled
		if handled.Outcome() == nodeopsapp.ConsolidationSourceConflict {
			return errStepNotKept
		}
		return nil
	})
	if err != nil && !errors.Is(err, errStepNotKept) {
		return nodeopsapp.ConsolidationResult{}, err
	}
	return result, nil
}

func (consolidation transactionalConsolidation) Open(ctx context.Context, command nodeopsapp.OpenUnitCommand) (nodeopsapp.ConsolidationResult, error) {
	return consolidation.within(ctx, func(txCtx context.Context) (nodeopsapp.ConsolidationResult, error) {
		return consolidation.inner.Open(txCtx, command)
	})
}

// AddMember 先判方向依据、再开事务：理由在 nodeopsapp.DirectionalBasisJudge。
func (consolidation transactionalConsolidation) AddMember(ctx context.Context, command nodeopsapp.AddMemberCommand) (nodeopsapp.ConsolidationResult, error) {
	basis, err := consolidation.judge.Judge(ctx, command)
	if err != nil {
		return nodeopsapp.ConsolidationResult{}, err
	}
	return consolidation.within(ctx, func(txCtx context.Context) (nodeopsapp.ConsolidationResult, error) {
		return consolidation.inner.AddMember(txCtx, command, basis)
	})
}

func (consolidation transactionalConsolidation) RemoveMember(ctx context.Context, command nodeopsapp.RemoveMemberCommand) (nodeopsapp.ConsolidationResult, error) {
	return consolidation.within(ctx, func(txCtx context.Context) (nodeopsapp.ConsolidationResult, error) {
		return consolidation.inner.RemoveMember(txCtx, command)
	})
}

func (consolidation transactionalConsolidation) Seal(ctx context.Context, command nodeopsapp.SealUnitCommand) (nodeopsapp.ConsolidationResult, error) {
	return consolidation.within(ctx, func(txCtx context.Context) (nodeopsapp.ConsolidationResult, error) {
		return consolidation.inner.Seal(txCtx, command)
	})
}

func (consolidation transactionalConsolidation) Unseal(ctx context.Context, command nodeopsapp.UnsealUnitCommand) (nodeopsapp.ConsolidationResult, error) {
	return consolidation.within(ctx, func(txCtx context.Context) (nodeopsapp.ConsolidationResult, error) {
		return consolidation.inner.Unseal(txCtx, command)
	})
}

func (consolidation transactionalConsolidation) Close(ctx context.Context, command nodeopsapp.CloseUnitCommand) (nodeopsapp.ConsolidationResult, error) {
	return consolidation.within(ctx, func(txCtx context.Context) (nodeopsapp.ConsolidationResult, error) {
		return consolidation.inner.Close(txCtx, command)
	})
}

// buildConsolidationOrchestration 装配 `/node-operations/manual-consolidation-work` 背后的真编排，依赖与 parcel-frontline-import 的
// 集运子命令相同：单元库兼容纳索引、来源事实登记、封装快照意图经 Outbox 交付，方向依据的路由那一格显式未配置。
func buildConsolidationOrchestration(db *bentopg.DB) (nodeopshttp.ConsolidationHandler, error) {
	clock := systemClock{}
	units, err := nopostgres.NewConsolidationUnits(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: consolidation units: %w", err)
	}
	facts, err := nopostgres.NewConsolidationFacts(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: consolidation facts: %w", err)
	}
	store, err := outbox.NewStore(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: outbox store: %w", err)
	}
	downstream, err := nopostgres.NewOutboxSealedSnapshotHandoff(db, store, clock)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: sealed snapshot handoff: %w", err)
	}
	handler, err := nodeopsapp.NewConsolidateParcelsHandler(nodeopsapp.ConsolidateParcelsDeps{
		Store:       units,
		Facts:       facts,
		Containment: units,
		Downstream:  downstream,
		Clock:       clock,
	})
	if err != nil {
		return nil, fmt.Errorf("parcel-api: consolidation orchestration: %w", err)
	}
	intakes, err := nopostgres.NewIntakeIdentities(db)
	if err != nil {
		return nil, fmt.Errorf("parcel-api: intake identities: %w", err)
	}
	serviceResults, err := buildParcelServiceResultView(db)
	if err != nil {
		return nil, err
	}
	judge, err := nodeopsapp.NewDirectionalBasisJudge(nodeopsapp.DirectionalBasisDeps{
		Intakes:        intakes,
		ServiceResults: serviceResults,
		Routing:        nonetwork.UnconfiguredRoutingBasis{},
		Clock:          clock,
	})
	if err != nil {
		return nil, fmt.Errorf("parcel-api: directional basis: %w", err)
	}
	return transactionalConsolidation{transactor: db.Transactor(), inner: handler, judge: judge}, nil
}
