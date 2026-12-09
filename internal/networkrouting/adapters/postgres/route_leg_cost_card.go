package postgres

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"

	"go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	"go.idp.xyz/idp-parcel/internal/networkrouting/ports"
)

var _ ports.RouteLegCostCardView = (*InitialRoutes)(nil)

// LoadRouteLegCostCards 读这件包裹最后登的一份成形初始路由，把逐段成本出处按序号挂回各腿：出处的 ordinal 从 1 数，
// 第 n 条对第 n 腿（取数侧合成出处时就按腿的先后编号）。
func (routes *InitialRoutes) LoadRouteLegCostCards(
	ctx context.Context,
	tenant domain.TenantID,
	parcel domain.DeclaredParcelID,
) ([]ports.RouteLegCostCard, bool, error) {
	querier, err := routes.db.ReadExecutor(ctx)
	if err != nil {
		return nil, false, fmt.Errorf("load route leg cost cards: %w", err)
	}
	var raw []byte
	err = querier.QueryRow(ctx,
		`SELECT plan
		   FROM network_routing.initial_route
		  WHERE tenant_id = $1 AND declared_parcel_id = $2 AND conclusion = $3
		  ORDER BY recorded_at DESC
		  LIMIT 1`,
		tenant.String(), parcel.String(), conclusionRouteFormed,
	).Scan(&raw)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, fmt.Errorf("load route leg cost cards: %w", err)
	}
	var plan planRow
	if err := json.Unmarshal(raw, &plan); err != nil {
		return nil, false, fmt.Errorf("load route leg cost cards: plan: %w", err)
	}
	cited := make(map[int]string, len(plan.CostCitations))
	for _, citation := range plan.CostCitations {
		cited[citation.Ordinal] = citation.PlanReference
	}
	legs := make([]ports.RouteLegCostCard, 0, len(plan.Legs))
	for index, leg := range plan.Legs {
		legs = append(legs, ports.RouteLegCostCard{From: leg.From, To: leg.To, Plan: cited[index+1]})
	}
	return legs, true, nil
}
