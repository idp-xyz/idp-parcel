package transportfulfillment

import (
	"context"
	"fmt"

	nrdomain "go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	nrports "go.idp.xyz/idp-parcel/internal/networkrouting/ports"
	ppdomain "go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	ppports "go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	psports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	tfdomain "go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	tfports "go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// SupplierCostCardDeps 是协议约定了几张卡时，选卡依据要问的三家：发生项的成员与段、对象进段时的交接节点（运输履约），包裹的
// 面单交易（小包托运），包裹路由逐腿挂的成本卡（网络路由）。约定了哪几张卡不在这里问：结算发起时已钉在请求上。
type SupplierCostCardDeps struct {
	Members tfports.ChargeOccurrenceMemberView
	Entries tfports.SegmentEntryView
	Labels  psports.LabelTransactionsByParcelView
	Routes  nrports.RouteLegCostCardView
}

// SupplierCostCards 实现 ppports.SupplierCostCardView。
//
// 协议只约定一张卡时不再往下问：那一张就是答案。约定了几张时，按这一段的事实收到其中一张——2026-12-09 用户定的两条：
// 末端段认这件包裹的面单交易译出的价卡（换哪个渠道是出面单那一刻定的）；干线段认路由上落在这一段起止之间那几腿挂的成本卡
// （哪一腿用哪张是路由判断时定的）。两边都只认协议约定了的卡，别家的面单交易、别家的腿因此自然落空。有面单交易译出约定的卡
// 就按它，没有才看路由。
// 发生项有几件成员时，每一件都得指向同一张卡才算收窄；各指各的、或哪一件没有事实，就不收窄，交选卡在约定的几张里答。
type SupplierCostCards struct {
	deps SupplierCostCardDeps
}

func NewSupplierCostCards(deps SupplierCostCardDeps) (*SupplierCostCards, error) {
	if deps.Members == nil || deps.Entries == nil || deps.Labels == nil || deps.Routes == nil {
		return nil, fmt.Errorf("parcel pricing: supplier cost cards need member, segment entry, label and route views")
	}
	return &SupplierCostCards{deps: deps}, nil
}

var _ ppports.SupplierCostCardView = (*SupplierCostCards)(nil)

func (cards *SupplierCostCards) LoadSupplierCostCards(
	ctx context.Context,
	tenant ppdomain.TenantID,
	sources ppports.EligibleSourceReferences,
	agreed []string,
) (ppports.SupplierCostCards, error) {
	none := ppports.SupplierCostCards{}
	result := ppports.SupplierCostCards{Agreed: append([]string(nil), agreed...)}
	agreedPlan := map[string]bool{}
	for _, card := range agreed {
		agreedPlan[ppports.PlanIdentityOf(card)] = true
	}
	if len(result.Agreed) <= 1 {
		return result, nil
	}

	key, err := occurrenceKey(ppports.PricingInputQuery{Tenant: tenant, Sources: sources})
	if err != nil {
		return none, fmt.Errorf("load supplier cost cards: occurrence: %w", err)
	}
	members, found, err := cards.deps.Members.LoadMembers(ctx, key)
	if err != nil {
		return none, fmt.Errorf("load supplier cost cards: members: %w", err)
	}
	if !found || len(members.Members) == 0 {
		return result, nil
	}
	segment, err := tfdomain.NewFulfillmentSegmentReference(members.Scope.String())
	if err != nil {
		return none, fmt.Errorf("load supplier cost cards: segment: %w", err)
	}
	chosen, basis := "", ""
	for _, member := range members.Members {
		plan, from, err := cards.segmentCard(ctx, key.TenantID, segment, member, agreedPlan)
		if err != nil {
			return none, err
		}
		if plan == "" || (chosen != "" && plan != chosen) {
			return result, nil
		}
		chosen, basis = plan, from
	}
	result.Segment, result.SegmentBasis = chosen, basis
	return result, nil
}

// segmentCard 答一件成员在这一段该用的方案标识，答空即没有能收窄到一张的事实。
func (cards *SupplierCostCards) segmentCard(
	ctx context.Context,
	tenant tfdomain.TenantID,
	segment tfdomain.FulfillmentSegmentReference,
	member tfdomain.CarriedObjectReference,
	agreedPlan map[string]bool,
) (string, string, error) {
	plan, err := cards.labelCard(ctx, tenant.String(), member.String(), agreedPlan)
	if err != nil || plan != "" {
		return plan, ppports.SegmentCardFromLabelTransaction, err
	}
	plan, err = cards.routeCard(ctx, tenant, segment, member, agreedPlan)
	return plan, ppports.SegmentCardFromRouteLeg, err
}

// labelCard 取这件包裹没失败的面单交易译出的、协议约定了的价卡。几笔交易译出的约定卡不止一张（换了渠道又都没作废）就答空。
// 成员不是正式包裹（集运单元）没有面单交易，答空。
func (cards *SupplierCostCards) labelCard(ctx context.Context, tenant, object string, agreedPlan map[string]bool) (string, error) {
	psTenant, err := psdomain.NewTenantID(tenant)
	if err != nil {
		return "", fmt.Errorf("load supplier cost cards: label tenant: %w", err)
	}
	parcel, err := psdomain.NewDeclaredParcelID(object)
	if err != nil {
		return "", nil
	}
	transactions, err := cards.deps.Labels.ListByCoveredParcel(ctx, psTenant, parcel)
	if err != nil {
		return "", fmt.Errorf("load supplier cost cards: label transactions: %w", err)
	}
	seen := ""
	for _, transaction := range transactions {
		if transaction.State() == psdomain.LabelTransactionFailed {
			continue
		}
		plan := ppports.PlanIdentityOf(transaction.Rate().String())
		if !agreedPlan[plan] {
			continue
		}
		if seen != "" && seen != plan {
			return "", nil
		}
		seen = plan
	}
	return seen, nil
}

// routeCard 取路由上从这件对象进段的交出节点起、到交出时声明的去向止那几腿挂的卡，只看协议约定了的。没声明去向就只看
// 交出节点起的那一腿。落在段里的几腿挂着协议约定的不止一张卡就答空。
func (cards *SupplierCostCards) routeCard(
	ctx context.Context,
	tenant tfdomain.TenantID,
	segment tfdomain.FulfillmentSegmentReference,
	member tfdomain.CarriedObjectReference,
	agreedPlan map[string]bool,
) (string, error) {
	entry, found, err := cards.deps.Entries.LoadSegmentEntry(ctx, tenant, segment, member)
	if err != nil {
		return "", fmt.Errorf("load supplier cost cards: segment entry: %w", err)
	}
	if !found || !entry.HasReleasing {
		return "", nil
	}
	nrTenant, err := nrdomain.NewTenantID(tenant.String())
	if err != nil {
		return "", fmt.Errorf("load supplier cost cards: route tenant: %w", err)
	}
	parcel, err := nrdomain.NewDeclaredParcelID(member.String())
	if err != nil {
		return "", nil
	}
	legs, found, err := cards.deps.Routes.LoadRouteLegCostCards(ctx, nrTenant, parcel)
	if err != nil {
		return "", fmt.Errorf("load supplier cost cards: route legs: %w", err)
	}
	if !found {
		return "", nil
	}
	seen, inside := "", false
	for _, leg := range legs {
		if !inside && leg.From != entry.Releasing.String() {
			continue
		}
		inside = true
		if plan := ppports.PlanIdentityOf(leg.Plan); leg.Plan != "" && agreedPlan[plan] {
			if seen != "" && seen != plan {
				return "", nil
			}
			seen = plan
		}
		if !entry.HasOnward || leg.To == entry.Onward.String() {
			break
		}
	}
	return seen, nil
}
