package main

import (
	"context"

	nodeopsapp "go.idp.xyz/idp-parcel/internal/nodeoperations/application"
)

// unwiredMarkSupplement 是装配测试里不该被走到的补录编排：未配置 Intake 拒在它前面。
type unwiredMarkSupplement struct{}

func (unwiredMarkSupplement) Supplement(context.Context, nodeopsapp.SupplementMarkCommand) (nodeopsapp.SupplementMarkResult, error) {
	panic("unwired mark supplement reached")
}

func init() {
	registerUnwired(markSupplementWiring{markSupplement: unwiredMarkSupplement{}})
}
