package postgres

import (
	"context"
	"fmt"

	bentopg "go.idp.xyz/idp-bento-go/postgres"

	"go.idp.xyz/idp-parcel/internal/nodeoperations/domain"
	"go.idp.xyz/idp-parcel/internal/nodeoperations/ports"
)

// ParcelControls 实现 ports.ParcelControls。只读，走 ReadExecutor，不取实物锁：答的是此刻册上怎么说，问的人拿它核一句话，
// 不据它推进控制。
type ParcelControls struct {
	db *bentopg.DB
}

func NewParcelControls(db *bentopg.DB) (*ParcelControls, error) {
	if db == nil {
		return nil, fmt.Errorf("node operations postgres: db is nil")
	}
	return &ParcelControls{db: db}, nil
}

var _ ports.ParcelControls = (*ParcelControls)(nil)

// LoadParcelControls 先按当前有效判断版本上的关联认出每件包裹的实物（谓词与 ResolveHandoverObject 同一条），再取每件实物有过的
// 各份控制，最近成立的在前。两处来源与折叠同 unitControls：收寄成立的与交接转入的，都折进转出；各条判断链照抄同一份，按控制依据去重。
func (view *ParcelControls) LoadParcelControls(
	ctx context.Context,
	tenant domain.TenantID,
	parcels []domain.ParcelAssociationReference,
) (map[domain.ParcelAssociationReference][]domain.PhysicalControl, error) {
	held := make(map[domain.ParcelAssociationReference][]domain.PhysicalControl, len(parcels))
	if len(parcels) == 0 {
		return held, nil
	}
	querier, err := view.db.ReadExecutor(ctx)
	if err != nil {
		return nil, fmt.Errorf("load parcel controls: %w", err)
	}
	associations := make([]string, 0, len(parcels))
	for _, parcel := range parcels {
		associations = append(associations, parcel.String())
	}
	rows, err := querier.Query(ctx,
		`WITH associated AS (
		     SELECT DISTINCT r.intake ->> 'association' AS parcel, r.intake ->> 'unit' AS unit
		       FROM node_operations.reception AS r
		      WHERE r.tenant_id = $1
		        AND r.intake IS NOT NULL
		        AND (r.intake ->> 'association') = ANY($2::text[])
		        AND `+currentJudgmentPredicate+`
		 ), controls AS (
		     SELECT a.parcel, a.unit, node_operations.control_with_transfer_out(c.tenant_id, c.control) AS control
		       FROM associated AS a
		       JOIN node_operations.reception AS c
		         ON c.tenant_id = $1 AND c.intake IS NOT NULL AND (c.intake ->> 'unit') = a.unit
		     UNION ALL
		     SELECT a.parcel, a.unit, node_operations.control_with_transfer_out(t.tenant_id, jsonb_build_object(
		                'unit', t.unit, 'node', t.node, 'kind', t.control_kind, 'basis', t.control_basis,
		                'establishedAt', t.control_established_at))
		       FROM associated AS a
		       JOIN node_operations.physical_control_transition AS t
		         ON t.tenant_id = $1 AND t.unit = a.unit AND t.direction = 'IN' AND t.outcome = 'ADVANCED'
		 )
		 SELECT parcel, control
		   FROM (SELECT DISTINCT ON (parcel, unit, control ->> 'basis') parcel, unit, control
		           FROM controls
		          ORDER BY parcel, unit, control ->> 'basis') AS held
		  ORDER BY parcel, (control ->> 'establishedAt')::timestamptz DESC,
		           (control ->> 'releasedAt')::timestamptz DESC NULLS FIRST, unit`,
		tenant.String(), associations)
	if err != nil {
		return nil, fmt.Errorf("load parcel controls: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var (
			parcelRaw string
			raw       []byte
		)
		if err := rows.Scan(&parcelRaw, &raw); err != nil {
			return nil, fmt.Errorf("load parcel controls: %w", err)
		}
		parcel, err := domain.NewParcelAssociationReference(parcelRaw)
		if err != nil {
			return nil, fmt.Errorf("load parcel controls: %w", err)
		}
		control, err := rebuildControl(tenant, raw)
		if err != nil {
			return nil, fmt.Errorf("load parcel controls: parcel %q: %w", parcelRaw, err)
		}
		held[parcel] = append(held[parcel], control)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("load parcel controls: %w", err)
	}
	return held, nil
}
