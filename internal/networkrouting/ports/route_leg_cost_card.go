package ports

import (
	"context"

	"go.idp.xyz/idp-parcel/internal/networkrouting/domain"
)

// RouteLegCostCard 是路由计划上的一腿与判断时给它计过成本的那张卡（「方案/版本」）。那一腿当时没有成本出处时 Plan 为空。
type RouteLegCostCard struct {
	From string
	To   string
	Plan string
}

// RouteLegCostCardView 按包裹答它在册的路由计划逐腿挂的成本卡，按腿的先后。计价按 BUY 请求给干线段选卡时用它：
// 段上的事实只有起止节点，哪一腿用哪张卡是路由判断时定下的。
//
// 一件包裹在不同接受基线下各有一份初始路由时取最后登的那一份；没有成形的路由答 found=false。
type RouteLegCostCardView interface {
	LoadRouteLegCostCards(
		ctx context.Context,
		tenant domain.TenantID,
		parcel domain.DeclaredParcelID,
	) ([]RouteLegCostCard, bool, error)
}
