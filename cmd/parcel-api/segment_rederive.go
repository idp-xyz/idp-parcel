package main

import (
	"context"
	"fmt"
	"time"

	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	tfdomain "go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
)

// segmentRederiveRequester 是采用、解除采用、关段、明确终止离段与交接更正成立时，在同一笔事务里记下「走过这一段的包裹要重算直接成本毛利」的那一口，
// 由 sapostgres.DirectOperatingRederives 满足。网络服务包裹的成本到没到齐按它走过的每一段判，段变了而结算一侧没有新事实，
// 不记这一笔，那几件就一直停在旧答案上。
type segmentRederiveRequester interface {
	RequestSegmentRederive(ctx context.Context, tenant sadomain.TenantID, segment string, at time.Time) error
}

// requestSegmentRederive 没装上就不记：单测里的壳保持原来的行为；生产装配必须装上。
func requestSegmentRederive(
	ctx context.Context,
	requester segmentRederiveRequester,
	tenant tfdomain.TenantID,
	segment string,
) error {
	if requester == nil {
		return nil
	}
	saTenant, err := sadomain.NewTenantID(tenant.String())
	if err != nil {
		return fmt.Errorf("parcel-api: segment rederive tenant: %w", err)
	}
	if err := requester.RequestSegmentRederive(ctx, saTenant, segment, systemClock{}.Now()); err != nil {
		return fmt.Errorf("parcel-api: segment rederive: %w", err)
	}
	return nil
}
