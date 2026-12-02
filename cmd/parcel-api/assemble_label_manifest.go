package main

import (
	"context"
	"fmt"

	bentoapp "go.idp.xyz/idp-bento-go/application"
	bentopg "go.idp.xyz/idp-bento-go/postgres"

	shipmenthttp "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/http"
	pspostgres "go.idp.xyz/idp-parcel/internal/parcelshipment/adapters/postgres"
	shipmentapp "go.idp.xyz/idp-parcel/internal/parcelshipment/application"
	shipmentports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// 本文件是渠道交接清单的组合根：建立、发往渠道、录入结果、查看。它与面单渠道写链（assemble_label_channel.go）读的是同
// 一批册——面单交易、渠道端点、面单文件本体——与同一张随产品发布的渠道适配器表，只是另起一组编排：清单是面单买完之后的
// 事，不进面单交易的状态机。

// labelManifestOrchestration 是接线的产物。Operator 的 Establish 与 RecordResult 各套一笔事务；Dispatch 自己不持事务——它
// 要的清单各步已套好壳，先把`已发往渠道`单独提交，再调渠道。
type labelManifestOrchestration struct {
	Operator  shipmenthttp.LabelManifestOperator
	Manifests shipmenthttp.LabelManifestsReader
}

func buildLabelManifestOrchestration(db *bentopg.DB, gateways shipmentapp.LabelChannelGatewayResolver) (labelManifestOrchestration, error) {
	none := labelManifestOrchestration{}
	if db == nil {
		return none, fmt.Errorf("parcel-api: label manifest: db is nil")
	}
	clock := systemClock{}
	manifests, err := pspostgres.NewLabelManifests(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: label manifests: %w", err)
	}
	transactions, err := pspostgres.NewLabelTransactions(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: label transactions for manifests: %w", err)
	}
	documents, err := pspostgres.NewLabelDocumentBodies(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: label document bodies for manifests: %w", err)
	}
	endpoints, err := pspostgres.NewLabelChannelEndpoints(db)
	if err != nil {
		return none, fmt.Errorf("parcel-api: label channel endpoints for manifests: %w", err)
	}
	handler, err := shipmentapp.NewLabelManifestHandler(shipmentapp.LabelManifestDeps{
		Manifests: manifests, Transactions: transactions, Documents: documents, Clock: clock,
	})
	if err != nil {
		return none, fmt.Errorf("parcel-api: label manifest handler: %w", err)
	}
	steps := transactionalLabelManifests{transactor: db.Transactor(), inner: handler}
	dispatch, err := shipmentapp.NewDispatchLabelManifestHandler(shipmentapp.DispatchLabelManifestDeps{
		Manifests: manifests, Endpoints: endpoints, Gateways: gateways, Steps: steps, Clock: clock,
	})
	if err != nil {
		return none, fmt.Errorf("parcel-api: label manifest dispatch handler: %w", err)
	}
	return labelManifestOrchestration{Operator: labelManifestOperator{steps: steps, dispatch: dispatch}, Manifests: manifests}, nil
}

// labelManifestOperator 把清单的写步与出向编排合成运营口看到的一只，实现 shipmenthttp.LabelManifestOperator。
type labelManifestOperator struct {
	steps    transactionalLabelManifests
	dispatch *shipmentapp.DispatchLabelManifestHandler
}

var _ shipmenthttp.LabelManifestOperator = labelManifestOperator{}

func (operator labelManifestOperator) Establish(ctx context.Context, command shipmentapp.EstablishLabelManifestCommand) (shipmentapp.LabelManifestResult, error) {
	return operator.steps.within(ctx, func(txCtx context.Context) (shipmentapp.LabelManifestResult, error) {
		return operator.steps.inner.Establish(txCtx, command)
	})
}

func (operator labelManifestOperator) Dispatch(ctx context.Context, command shipmentapp.LabelManifestStepCommand) (shipmentapp.LabelManifestDispatchResult, error) {
	return operator.dispatch.Dispatch(ctx, command)
}

func (operator labelManifestOperator) RecordResult(ctx context.Context, command shipmentapp.RecordLabelManifestResultCommand) (shipmentapp.LabelManifestResult, error) {
	return operator.steps.RecordResult(ctx, command)
}

// transactionalLabelManifests 是清单各步的事务壳：每步各一笔。记结果那一步里清单文件的本体与清单上的摘要同笔落。
type transactionalLabelManifests struct {
	transactor bentoapp.Transactor
	inner      *shipmentapp.LabelManifestHandler
}

var _ shipmentapp.LabelManifestDispatchSteps = transactionalLabelManifests{}

func (steps transactionalLabelManifests) SubmitToChannel(ctx context.Context, command shipmentapp.LabelManifestStepCommand) (shipmentapp.LabelManifestResult, error) {
	return steps.within(ctx, func(txCtx context.Context) (shipmentapp.LabelManifestResult, error) {
		return steps.inner.SubmitToChannel(txCtx, command)
	})
}

func (steps transactionalLabelManifests) MarkResultUncertain(ctx context.Context, command shipmentapp.LabelManifestStepCommand) (shipmentapp.LabelManifestResult, error) {
	return steps.within(ctx, func(txCtx context.Context) (shipmentapp.LabelManifestResult, error) {
		return steps.inner.MarkResultUncertain(txCtx, command)
	})
}

func (steps transactionalLabelManifests) RecordResult(ctx context.Context, command shipmentapp.RecordLabelManifestResultCommand) (shipmentapp.LabelManifestResult, error) {
	return steps.within(ctx, func(txCtx context.Context) (shipmentapp.LabelManifestResult, error) {
		return steps.inner.RecordResult(txCtx, command)
	})
}

func (steps transactionalLabelManifests) within(
	ctx context.Context,
	step func(context.Context) (shipmentapp.LabelManifestResult, error),
) (shipmentapp.LabelManifestResult, error) {
	var result shipmentapp.LabelManifestResult
	err := steps.transactor.WithinTransaction(ctx, func(txCtx context.Context) error {
		handled, stepErr := step(txCtx)
		if stepErr != nil {
			return stepErr
		}
		result = handled
		return nil
	})
	if err != nil {
		return shipmentapp.LabelManifestResult{}, err
	}
	return result, nil
}

var _ shipmentports.LabelManifestRepository = (*pspostgres.LabelManifests)(nil)
