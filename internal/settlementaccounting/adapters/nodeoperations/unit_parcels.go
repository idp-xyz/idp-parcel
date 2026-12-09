package nodeoperations

import (
	"context"
	"fmt"
	"time"

	nodomain "go.idp.xyz/idp-parcel/internal/nodeoperations/domain"
	noports "go.idp.xyz/idp-parcel/internal/nodeoperations/ports"
	sadomain "go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	saports "go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// MembershipAtReader 是节点作业集运成员关系按时点的那一问；真实装配交给 nodeoperations/adapters/postgres.ConsolidationMembershipsAt。
type MembershipAtReader interface {
	ReadConsolidationMembershipAt(ctx context.Context, tenant nodomain.TenantID, object string, at time.Time) (noports.ConsolidationMembershipAt, error)
}

// IntakeIdentityReader 是节点作业按作业实物读收寄册的那一问；真实装配交给 nodeoperations/adapters/postgres.IntakeIdentities。
type IntakeIdentityReader interface {
	FindIntakeIdentities(ctx context.Context, tenant nodomain.TenantID, unit nodomain.HandlingUnitID) ([]nodomain.IntakeIdentityObservation, error)
}

// UnitParcels 实现 saports.UnitParcelsView：一件对象在某一刻是不是集运单元、里面装着哪几件包裹（ADR-0225）。成员按什么时间算、
// 实物认成哪件包裹，都由节点作业答，与运输履约展开出发读数是同一套问法；本适配器只逐层展开套着的袋，不另判。认不出的实物
// （待识别、身份冲突、读不动）不猜成哪一件，标成 unresolved。
type UnitParcels struct {
	memberships MembershipAtReader
	identities  IntakeIdentityReader
}

var _ saports.UnitParcelsView = (*UnitParcels)(nil)

func NewUnitParcels(memberships MembershipAtReader, identities IntakeIdentityReader) (*UnitParcels, error) {
	if memberships == nil || identities == nil {
		return nil, fmt.Errorf("settlement accounting nodeoperations adapter: the membership and the intake identity readers are both required")
	}
	return &UnitParcels{memberships: memberships, identities: identities}, nil
}

// 套袋最多展开这么多层：节点作业不许一件同时在两处，层数本身有限；这只是防坏数据成环。
const maxUnitDepth = 16

func (view *UnitParcels) ParcelsInUnitAt(
	ctx context.Context,
	tenant sadomain.TenantID,
	object string,
	at time.Time,
) (bool, []string, bool, error) {
	noTenant, err := nodomain.NewTenantID(tenant.String())
	if err != nil {
		return false, nil, false, fmt.Errorf("unit parcels: tenant: %w", err)
	}
	membership, err := view.memberships.ReadConsolidationMembershipAt(ctx, noTenant, object, at)
	if err != nil {
		return false, nil, false, fmt.Errorf("unit parcels: %w", err)
	}
	if !membership.Unit {
		return false, nil, false, nil
	}
	parcels := []string{}
	unresolved := false
	var walk func(members []noports.ConsolidationMemberAt, depth int) error
	walk = func(members []noports.ConsolidationMemberAt, depth int) error {
		for _, member := range members {
			if member.NestedUnit {
				if depth >= maxUnitDepth {
					unresolved = true
					continue
				}
				nested, err := view.memberships.ReadConsolidationMembershipAt(ctx, noTenant, member.Member.String(), at)
				if err != nil {
					return fmt.Errorf("unit parcels: nested %s: %w", member.Member, err)
				}
				if err := walk(nested.Members, depth+1); err != nil {
					return err
				}
				continue
			}
			observations, err := view.identities.FindIntakeIdentities(ctx, noTenant, member.Member)
			if err != nil {
				unresolved = true
				continue
			}
			identity, err := nodomain.JudgeIdentityBasis(observations)
			if err != nil || identity.Cell().Answer() != nodomain.BasisEstablished {
				unresolved = true
				continue
			}
			parcel, _ := identity.Association()
			parcels = append(parcels, parcel.String())
		}
		return nil
	}
	if err := walk(membership.Members, 0); err != nil {
		return false, nil, false, err
	}
	return true, parcels, unresolved, nil
}
