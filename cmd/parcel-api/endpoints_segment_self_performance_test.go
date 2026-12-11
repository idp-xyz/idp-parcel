package main

import (
	"context"

	tfapp "go.idp.xyz/idp-parcel/internal/transportfulfillment/application"
)

func init() {
	registerUnwired(segmentSelfPerformanceWiring{
		declaration: unwiredSegmentSelfPerformance{},
		withdrawal:  unwiredSegmentSelfPerformance{},
	})
}

// unwiredSegmentSelfPerformance 是自营声明两口的未接线占位：装配测试只看接入面，编排走不到。
type unwiredSegmentSelfPerformance struct{}

func (unwiredSegmentSelfPerformance) Declare(
	context.Context, tfapp.DeclareSegmentSelfPerformanceCommand,
) (tfapp.SelfPerformanceDeclarationResult, error) {
	return tfapp.SelfPerformanceDeclarationResult{}, errOrchestrationNotWired
}

func (unwiredSegmentSelfPerformance) Withdraw(
	context.Context, tfapp.WithdrawSegmentSelfPerformanceCommand,
) (tfapp.SelfPerformanceWithdrawalResult, error) {
	return tfapp.SelfPerformanceWithdrawalResult{}, errOrchestrationNotWired
}
