package main

import (
	"context"

	nodeopsapp "go.idp.xyz/idp-parcel/internal/nodeoperations/application"
)

// unwiredConsolidation 是装配测试里不该被走到的集运编排：未配置 Intake 拒在它前面。
type unwiredConsolidation struct{}

func (unwiredConsolidation) Open(context.Context, nodeopsapp.OpenUnitCommand) (nodeopsapp.ConsolidationResult, error) {
	panic("未配置 Intake 应先拒绝，编排不该被走到")
}

func (unwiredConsolidation) AddMember(context.Context, nodeopsapp.AddMemberCommand) (nodeopsapp.ConsolidationResult, error) {
	panic("未配置 Intake 应先拒绝，编排不该被走到")
}

func (unwiredConsolidation) RemoveMember(context.Context, nodeopsapp.RemoveMemberCommand) (nodeopsapp.ConsolidationResult, error) {
	panic("未配置 Intake 应先拒绝，编排不该被走到")
}

func (unwiredConsolidation) Seal(context.Context, nodeopsapp.SealUnitCommand) (nodeopsapp.ConsolidationResult, error) {
	panic("未配置 Intake 应先拒绝，编排不该被走到")
}

func (unwiredConsolidation) Unseal(context.Context, nodeopsapp.UnsealUnitCommand) (nodeopsapp.ConsolidationResult, error) {
	panic("未配置 Intake 应先拒绝，编排不该被走到")
}

func (unwiredConsolidation) Close(context.Context, nodeopsapp.CloseUnitCommand) (nodeopsapp.ConsolidationResult, error) {
	panic("未配置 Intake 应先拒绝，编排不该被走到")
}

func init() {
	registerUnwired(manualConsolidationWiring{handler: unwiredConsolidation{}})
}
