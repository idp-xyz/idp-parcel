package postgres

import (
	"context"
	"fmt"

	"go.idp.xyz/idp-parcel/internal/partycommercial/domain"
	"go.idp.xyz/idp-parcel/internal/partycommercial/ports"
)

// CommercialVersionLabels 读一个商业对象上各版本号的占用情况（ports.CommercialVersionLabels）。
//
// 两张表各读一遍：版本册上的每一版都占着号；载体册上只取版本册里还没有的——已发布的载体与它发布出来的那一版是同一个号，
// 不重复数。载体的状态决定它算不算占住：待批准的归 Pending，其余（已批准；已发布而版本册上没有的不该出现，出现了也按
// 占住算，宁可跳过一个号也不排出撞号的）归 Taken。不带 LIMIT：排号要看全。
func (catalogue *OperationsCatalogue) CommercialVersionLabels(
	ctx context.Context,
	tenant domain.TenantID,
	kind domain.CommercialObjectKind,
	objectID domain.CommercialObjectID,
) (ports.CommercialVersionLabels, error) {
	querier, err := catalogue.db.ReadExecutor(ctx)
	if err != nil {
		return ports.CommercialVersionLabels{}, fmt.Errorf("read commercial version labels: %w", err)
	}
	rows, err := querier.Query(ctx,
		`SELECT version_label, false AS pending
		   FROM party_commercial.commercial_version
		  WHERE tenant_id = $1 AND object_kind = $2 AND object_id = $3
		 UNION ALL
		 SELECT draft.version_label, draft.status = $4
		   FROM party_commercial.publication_draft AS draft
		  WHERE draft.tenant_id = $1 AND draft.object_kind = $2 AND draft.object_id = $3
		    AND NOT EXISTS (
		        SELECT 1 FROM party_commercial.commercial_version AS published
		         WHERE published.tenant_id = draft.tenant_id
		           AND published.object_kind = draft.object_kind
		           AND published.object_id = draft.object_id
		           AND published.version_label = draft.version_label)
		  ORDER BY 1`,
		tenant.String(), int16(kind), objectID.String(), int16(domain.PublicationDraftPendingApproval),
	)
	if err != nil {
		return ports.CommercialVersionLabels{}, fmt.Errorf("read commercial version labels: %w", err)
	}
	defer rows.Close()

	var labels ports.CommercialVersionLabels
	for rows.Next() {
		var (
			text    string
			pending bool
		)
		if err := rows.Scan(&text, &pending); err != nil {
			return ports.CommercialVersionLabels{}, fmt.Errorf("read commercial version labels: %w", err)
		}
		label, err := domain.NewCommercialVersionLabel(text)
		if err != nil {
			return ports.CommercialVersionLabels{}, fmt.Errorf("read commercial version labels: 册上的版本号重建不出来：%w", err)
		}
		if pending {
			labels.Pending = append(labels.Pending, label)
		} else {
			labels.Taken = append(labels.Taken, label)
		}
	}
	if err := rows.Err(); err != nil {
		return ports.CommercialVersionLabels{}, fmt.Errorf("read commercial version labels: %w", err)
	}
	return labels, nil
}
