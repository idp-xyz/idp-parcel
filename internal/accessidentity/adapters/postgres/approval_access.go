package postgres

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"

	ai "go.idp.xyz/idp-parcel/internal/accessidentity"
	versions "go.idp.xyz/idp-parcel/internal/platform/ruleversion/postgres"
)

// 只返回审批相关的有效区间，包括未来起止和已安排撤销。资格计算不能只看操作者册当前一页。
func (registry *OperatorRegistry) ApprovalAccess(ctx context.Context, tenant string) ([]ai.ApprovalAccess, error) {
	q, err := registry.db.ReadExecutor(ctx)
	if err != nil {
		return nil, err
	}
	rows, err := q.Query(ctx, `SELECT g.issuer || '#' || g.subject,COALESCE(n.name,''),g.capability_face,
  g.effective_starts_at,LEAST(g.effective_ends_at,r.revoked_at)
  FROM access_identity.operator_grant g
  LEFT JOIN access_identity.operator_name n USING (tenant_id,issuer,subject)
  LEFT JOIN access_identity.operator_grant_revocation r USING (tenant_id,grant_id)
  WHERE g.tenant_id=$1 AND g.capability_face=ANY($2)
    AND (r.revoked_at IS NULL OR r.revoked_at>now())
    AND (g.effective_ends_at IS NULL OR g.effective_ends_at>now())
  ORDER BY g.issuer,g.subject,g.grant_id`, tenant, []ai.CapabilityFace{ai.CapabilityRegistryConfigurationWrite, ai.CapabilityMasterDataAndOperationsRead, ai.CapabilityCommercialApproval, ai.CapabilityPriceCardApproval, ai.CapabilityReferenceReview, ai.CapabilityOperatorAccessAdministration})
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[ai.ApprovalAccess])
}

func (registry *OperatorRegistry) LockApprovalChanges(ctx context.Context, tenant string) (time.Time, error) {
	q, err := registry.db.RequireExecutor(ctx)
	if err != nil {
		return time.Time{}, err
	}
	if err = versions.LockChange(ctx, q, tenant); err != nil {
		return time.Time{}, err
	}
	var at time.Time
	err = q.QueryRow(ctx, "SELECT clock_timestamp()").Scan(&at)
	return at.UTC(), err
}
