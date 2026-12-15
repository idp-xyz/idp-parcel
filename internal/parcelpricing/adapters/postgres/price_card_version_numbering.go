package postgres

import (
	"context"
	"fmt"

	"go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	"go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
)

var _ ports.PriceCardVersionLabelRead = (*OperationsCatalogue)(nil)

// PriceCardVersionLabels 读一个定价方案上各版本号的占用情况。
//
// 两张表各读一遍：版本册上的每一版都占着号；草稿册上只取版本册里还没有的——发布了的草稿与它发布出来的那一版是同一个号，
// 不重复数。草稿占不占号照领域的 HoldsVersion 判，这里不另写一份状态名单。不带 LIMIT：排号要看全。
func (catalogue *OperationsCatalogue) PriceCardVersionLabels(
	ctx context.Context,
	tenant domain.TenantID,
	planID string,
) (ports.PriceCardVersionLabels, error) {
	querier, err := catalogue.db.ReadExecutor(ctx)
	if err != nil {
		return ports.PriceCardVersionLabels{}, fmt.Errorf("read price card version labels: %w", err)
	}
	rows, err := querier.Query(ctx,
		`SELECT plan_version, '' AS draft_status
		   FROM parcel_pricing.price_card_version
		  WHERE tenant_id = $1 AND plan_id = $2
		 UNION ALL
		 SELECT draft.plan_version, draft.status
		   FROM parcel_pricing.price_card_draft AS draft
		  WHERE draft.tenant_id = $1 AND draft.plan_id = $2
		    AND NOT EXISTS (
		        SELECT 1 FROM parcel_pricing.price_card_version AS registered
		         WHERE registered.tenant_id = draft.tenant_id
		           AND registered.plan_id = draft.plan_id
		           AND registered.plan_version = draft.plan_version)
		  ORDER BY 1`,
		tenant.String(), planID,
	)
	if err != nil {
		return ports.PriceCardVersionLabels{}, fmt.Errorf("read price card version labels: %w", err)
	}
	defer rows.Close()

	var labels ports.PriceCardVersionLabels
	for rows.Next() {
		var version, draftStatus string
		if err := rows.Scan(&version, &draftStatus); err != nil {
			return ports.PriceCardVersionLabels{}, fmt.Errorf("read price card version labels: %w", err)
		}
		if draftStatus == "" {
			labels.Taken = append(labels.Taken, version)
			continue
		}
		status, known := domain.ParsePriceCardDraftStatus(draftStatus)
		// 认不出的状态按占住算：宁可跳过一个号，也不排出一个可能撞上的。
		if !known || status.HoldsVersion() {
			labels.Taken = append(labels.Taken, version)
		} else {
			labels.Pending = append(labels.Pending, version)
		}
	}
	if err := rows.Err(); err != nil {
		return ports.PriceCardVersionLabels{}, fmt.Errorf("read price card version labels: %w", err)
	}
	return labels, nil
}
