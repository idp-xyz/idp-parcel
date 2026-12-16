// Package customscompliance 是计价消费关务的一侧：采购评价请求指着的发生项可能登在关务那边（报关收费），造计价输入时要读它的成员。
package customscompliance

import (
	"context"
	"fmt"

	ccdomain "go.idp.xyz/idp-parcel/internal/customscompliance/domain"
	ccports "go.idp.xyz/idp-parcel/internal/customscompliance/ports"
	tfdomain "go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	tfports "go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// OccurrenceMembers 按发生项引用找成员：先问运输履约，没有再问关务。两侧的引用各自铸，不会撞；评价请求上没有「登在哪一侧」这一格，
// 也不为它加一格——加了就要两处说同一件事。
//
// 只给造计价输入那一路用。协议约定了几张价卡时收窄到一张的那一路（SupplierCostCards）仍只问运输履约：那里按面单与路由挑的是运输段
// 的卡，报关费照它挑会挑到运费卡上。
type OccurrenceMembers struct {
	transport tfports.ChargeOccurrenceMemberView
	customs   ccports.CustomsChargeView
}

func NewOccurrenceMembers(transport tfports.ChargeOccurrenceMemberView, customs ccports.CustomsChargeView) (*OccurrenceMembers, error) {
	if transport == nil || customs == nil {
		return nil, fmt.Errorf("parcel pricing: occurrence members need both the transport and the customs views")
	}
	return &OccurrenceMembers{transport: transport, customs: customs}, nil
}

var _ tfports.ChargeOccurrenceMemberView = (*OccurrenceMembers)(nil)

func (members *OccurrenceMembers) LoadMembers(
	ctx context.Context, key tfports.ChargeOccurrenceKey,
) (tfports.ChargeOccurrenceMembers, bool, error) {
	none := tfports.ChargeOccurrenceMembers{}
	loaded, found, err := members.transport.LoadMembers(ctx, key)
	if err != nil || found {
		return loaded, found, err
	}
	tenant, err := ccdomain.NewTenantID(key.TenantID.String())
	if err != nil {
		return none, false, fmt.Errorf("load customs charge members: tenant: %w", err)
	}
	reference, err := ccdomain.NewCustomsChargeReference(key.Occurrence.String())
	if err != nil {
		return none, false, fmt.Errorf("load customs charge members: occurrence: %w", err)
	}
	version, err := ccdomain.NewCustomsChargeVersion(key.Validity.String())
	if err != nil {
		// 版本不是关务的写法，这条引用就不是关务的；运输履约那边也没有，答没找到。
		return none, false, nil
	}
	charge, found, err := members.customs.FindCustomsCharge(ctx, ccports.CustomsChargeKey{TenantID: tenant, Reference: reference, Version: version})
	if err != nil || !found {
		return none, false, err
	}
	scope, err := tfdomain.NewOccurrenceScopeReference(charge.Unit().String())
	if err != nil {
		return none, false, fmt.Errorf("load customs charge members: scope: %w", err)
	}
	answer := tfports.ChargeOccurrenceMembers{OccurredAt: charge.OccurredAt(), Scope: scope}
	// 领域交回的成员已按引用升序，与运输履约那一口同序。
	for _, member := range charge.Members() {
		object, err := tfdomain.NewCarriedObjectReference(member.String())
		if err != nil {
			return none, false, fmt.Errorf("load customs charge members: member: %w", err)
		}
		answer.Members = append(answer.Members, object)
	}
	return answer, true, nil
}
