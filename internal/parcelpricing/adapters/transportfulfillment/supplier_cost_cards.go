package transportfulfillment

import (
	"context"
	"fmt"
	"time"

	nrdomain "go.idp.xyz/idp-parcel/internal/networkrouting/domain"
	nrports "go.idp.xyz/idp-parcel/internal/networkrouting/ports"
	ppdomain "go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	ppports "go.idp.xyz/idp-parcel/internal/parcelpricing/ports"
	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	psports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
	tfdomain "go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	tfports "go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// SupplierCostCardDeps 是协议约定了几张卡时，选卡依据要问的四家：发生项的成员与段、段登记时声明的服务动作、对象进段时的交接
// 节点（运输履约），包裹的面单交易（小包托运），包裹路由逐腿挂的成本卡（网络路由），成员是集运单元时袋里装着哪几件（节点作业）。
// 约定了哪几张卡不在这里问：结算发起时已钉在请求上。
type SupplierCostCardDeps struct {
	Members  tfports.ChargeOccurrenceMemberView
	Segments SegmentServiceActionView
	Entries  tfports.SegmentEntryView
	Labels   psports.LabelTransactionsByParcelView
	Routes   nrports.RouteLegCostCardView
	Units    UnitParcelsView
}

// SegmentServiceActionView 答一段成立时登记方声明的服务动作；未声明 declared 为假。真实装配用 SegmentServiceActions 包运输
// 履约的段登记册。
type SegmentServiceActionView interface {
	SegmentServiceAction(ctx context.Context, tenant tfdomain.TenantID, segment tfdomain.FulfillmentSegmentReference) (action tfdomain.SegmentServiceAction, declared bool, err error)
}

// SegmentRecords 是段登记册的只读那一半，tfpostgres.FulfillmentSegments 天然满足它。
type SegmentRecords interface {
	FindByKey(ctx context.Context, key tfports.FulfillmentSegmentKey) (tfports.FulfillmentSegmentRecord, bool, error)
}

// SegmentServiceActions 从段登记册读回的段上取服务动作。段读不到答未声明：选卡照未声明的段办，不因此停住。
type SegmentServiceActions struct{ Records SegmentRecords }

func (actions SegmentServiceActions) SegmentServiceAction(
	ctx context.Context, tenant tfdomain.TenantID, segment tfdomain.FulfillmentSegmentReference,
) (tfdomain.SegmentServiceAction, bool, error) {
	record, found, err := actions.Records.FindByKey(ctx, tfports.FulfillmentSegmentKey{TenantID: tenant, Segment: segment})
	if err != nil || !found {
		return tfdomain.SegmentServiceActionUndeclared, false, err
	}
	action, declared := record.Segment.ServiceAction()
	return action, declared, nil
}

// UnitParcelsView 答一件对象在某一刻是不是集运单元、袋里装着哪几件包裹（套袋逐层展开）；成员按什么时间算、实物认成哪件包裹
// 都由节点作业答，真实装配交给 parcelpricing/adapters/nodeoperations.UnitParcels。认不出的实物不猜，交 unresolved。
type UnitParcelsView interface {
	ParcelsInUnitAt(ctx context.Context, tenant string, object string, at time.Time) (unit bool, parcels []string, unresolved bool, err error)
}

// SupplierCostCards 实现 ppports.SupplierCostCardView。
//
// 协议只约定一张卡时不再往下问：那一张就是答案。约定了几张时，按这一段的事实收到其中一张——2026-12-09 用户定的两条：
// 末端段认这件包裹的面单交易译出的价卡（换哪个渠道是出面单那一刻定的）；干线段认路由上落在这一段起止之间那几腿挂的成本卡
// （哪一腿用哪张是路由判断时定的）。两边都只认协议约定了的卡，别家的面单交易、别家的腿因此自然落空。段是不是末端段只认段成立
// 时声明的服务动作：声明了节点间运输或场外揽收的段不看面单交易——同一家既跑干线又出末端面单、两张卡约定在同一份协议里时，
// 不这样分，干线段会被收到末端卡上，价错了也没有一处显出来。没声明的段有面单交易译出约定的卡就按它，没有才看路由。
// 发生项有几件成员时，每一件都得指向同一张卡才算收窄；各指各的、或哪一件没有事实，就不收窄，交选卡在约定的几张里答。
// 成员是集运单元时（干线上走的常是一只袋），按发生那一刻展开成袋里的包裹逐件照这两条问：袋子自己没有面单交易也没有路由，
// 进段的交出节点与去向取袋子自己的那份交接，腿取各件自己的路由；各件指向同一张卡、依据也相同才算收窄，袋里有认不出的实物就
// 不收窄。
type SupplierCostCards struct {
	deps SupplierCostCardDeps
}

func NewSupplierCostCards(deps SupplierCostCardDeps) (*SupplierCostCards, error) {
	if deps.Members == nil || deps.Segments == nil || deps.Entries == nil || deps.Labels == nil || deps.Routes == nil || deps.Units == nil {
		return nil, fmt.Errorf("parcel pricing: supplier cost cards need member, segment service action, segment entry, label, route and unit views")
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
	action, declared, err := cards.deps.Segments.SegmentServiceAction(ctx, key.TenantID, segment)
	if err != nil {
		return none, fmt.Errorf("load supplier cost cards: segment service action: %w", err)
	}
	ask := segmentQuestion{segment: segment, labels: !declared || action == tfdomain.SegmentServesFinalDelivery, agreedPlan: agreedPlan}
	chosen, basis := "", ""
	for _, member := range members.Members {
		plan, from, err := cards.memberCard(ctx, key.TenantID, ask, member, members.OccurredAt)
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

// segmentQuestion 是一段对每件成员都相同的那几格：哪一段、这一段看不看面单交易、协议约定了哪几张卡（按方案标识）。
type segmentQuestion struct {
	segment    tfdomain.FulfillmentSegmentReference
	labels     bool
	agreedPlan map[string]bool
}

// memberCard 答一件成员在这一段该用的方案标识与依据，答空即没有能收窄到一张的事实。成员是集运单元时展开成袋里的包裹逐件问。
func (cards *SupplierCostCards) memberCard(
	ctx context.Context,
	tenant tfdomain.TenantID,
	ask segmentQuestion,
	member tfdomain.CarriedObjectReference,
	at time.Time,
) (string, string, error) {
	unit, parcels, unresolved, err := cards.deps.Units.ParcelsInUnitAt(ctx, tenant.String(), member.String(), at)
	if err != nil {
		return "", "", fmt.Errorf("load supplier cost cards: unit parcels: %w", err)
	}
	if !unit {
		return cards.segmentCard(ctx, tenant, ask, member, member)
	}
	if unresolved || len(parcels) == 0 {
		return "", "", nil
	}
	chosen, basis := "", ""
	for _, text := range parcels {
		parcel, err := tfdomain.NewCarriedObjectReference(text)
		if err != nil {
			return "", "", nil
		}
		plan, from, err := cards.segmentCard(ctx, tenant, ask, member, parcel)
		if err != nil {
			return "", "", err
		}
		if plan == "" || (chosen != "" && (plan != chosen || from != basis)) {
			return "", "", nil
		}
		chosen, basis = plan, from
	}
	return chosen, basis, nil
}

// segmentCard 答一件包裹在这一段该用的方案标识。entered 是进段的那件对象：包裹自己进段时就是它，装在袋里进段时是那只袋。
func (cards *SupplierCostCards) segmentCard(
	ctx context.Context,
	tenant tfdomain.TenantID,
	ask segmentQuestion,
	entered tfdomain.CarriedObjectReference,
	parcel tfdomain.CarriedObjectReference,
) (string, string, error) {
	if ask.labels {
		plan, err := cards.labelCard(ctx, tenant.String(), parcel.String(), ask.agreedPlan)
		if err != nil || plan != "" {
			return plan, ppports.SegmentCardFromLabelTransaction, err
		}
	}
	plan, err := cards.routeCard(ctx, tenant, ask.segment, entered, parcel, ask.agreedPlan)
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

// routeCard 取包裹路由上从进段对象的交出节点起、到交出时声明的去向止那几腿挂的卡，只看协议约定了的。没声明去向就只看
// 交出节点起的那一腿。落在段里的几腿挂着协议约定的不止一张卡就答空。
func (cards *SupplierCostCards) routeCard(
	ctx context.Context,
	tenant tfdomain.TenantID,
	segment tfdomain.FulfillmentSegmentReference,
	entered tfdomain.CarriedObjectReference,
	member tfdomain.CarriedObjectReference,
	agreedPlan map[string]bool,
) (string, error) {
	entry, found, err := cards.deps.Entries.LoadSegmentEntry(ctx, tenant, segment, entered)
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
