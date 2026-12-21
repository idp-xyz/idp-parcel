package application

import (
	"context"
	"errors"
	"fmt"
	"time"

	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// 集运成员关系那一问没有形成答复时，那一件同样记读不动：说不出它是不是一袋，就不能当成一件包裹去问关务（ADR-0225）。依据种类
// 照关务那两种的分法：调用失败过一会儿可能就好，译不回来要查两边的口径。
const (
	gateMembershipUnavailable    = "CONSOLIDATION_MEMBERSHIP_UNAVAILABLE"
	gateMembershipUntranslatable = "CONSOLIDATION_MEMBERSHIP_UNTRANSLATABLE"
)

var errConsolidationMemberMisshaped = errors.New("transport fulfillment: the consolidation membership view answered a member of no known kind")

// gateExpansion 是一次门禁读数里逐对象问的那一遍，出发与交出两种读数共用（ADR-0225）。每一件先问 node-operations 是不是集运单元：
// 不是就按包裹问关务；是就按动作那一刻的直接成员逐件问，嵌套单元一层层展开到包裹，单元自己那一格由领域取成员里最重的一格
// （domain.FormConsolidationUnitGateFinding）。不问关务单元本身：关务按包裹认对象，境内动作会答出一格假的干净读数，跨关务区域的
// 动作则永远答不出范围。以哪种意图问，由 ask 定，展开只管问哪几件。
//
// 每件对象只问一次、只有一格：同一件包裹既直接在段里、又在某一袋里，或几袋都指名同一件，问来的是同一格，读数里也只记一格。一格按
// 对象引用记，所以每个引用都先经 object 认种类，成员认出的包裹也不例外：成员的包裹号若恰与段里另一件单元同串，先按包裹问关务记下
// 那一格，那件单元随后取到它就永不展开——同串按单元判（ADR-0214 决定二），先问的一侧不能替后到的一侧定种类。展开
// 只沿这一条路径防环：嵌套成员已在路径上，就记成那一袋的缘由、不再回头；对象与成员都按定序走，同样的三源展开出同样的读数——出发
// 前问询与随后同参出发靠的就是这一点（ADR-0219 决定二）。
type gateExpansion struct {
	members ports.ConsolidationMembershipView
	tenant  domain.TenantID
	at      time.Time
	ask     func(ctx context.Context, object domain.CarriedObjectReference) (domain.GateFinding, error)
	cells   map[domain.CarriedObjectReference]domain.GateFinding
	onPath  map[domain.CarriedObjectReference]bool
}

func newGateExpansion(
	members ports.ConsolidationMembershipView,
	tenant domain.TenantID,
	at time.Time,
	ask func(ctx context.Context, object domain.CarriedObjectReference) (domain.GateFinding, error),
) *gateExpansion {
	return &gateExpansion{
		members: members,
		tenant:  tenant,
		at:      at,
		ask:     ask,
		cells:   map[domain.CarriedObjectReference]domain.GateFinding{},
		onPath:  map[domain.CarriedObjectReference]bool{},
	}
}

// object 为一件不知种类的对象形成它那一格：动作直接指名的对象与各直接成员（认出的包裹、嵌套单元）都从这里进。
func (expansion *gateExpansion) object(ctx context.Context, object domain.CarriedObjectReference) (domain.GateFinding, error) {
	if cell, formed := expansion.cells[object]; formed {
		return cell, nil
	}
	membership, err := expansion.members.MembersAt(ctx, ports.ConsolidationMembershipQuery{
		TenantID: expansion.tenant,
		Object:   object,
		At:       expansion.at,
	})
	if err != nil {
		cause := gateMembershipUnavailable
		if errors.Is(err, ports.ErrConsolidationMembershipUntranslatable) {
			cause = gateMembershipUntranslatable
		}
		return expansion.keep(domain.NewGateFinding(object, domain.GateUnreadable, "", []domain.GateBasis{{Cause: cause}}))
	}
	if !membership.Unit {
		return expansion.keep(expansion.ask(ctx, object))
	}
	return expansion.unit(ctx, object, membership.Members)
}

// unit 按直接成员形成一件集运单元那一格。问不到关务的成员按缘由记进单元那一格的依据，各缘由所属的格由领域定。
func (expansion *gateExpansion) unit(
	ctx context.Context,
	unit domain.CarriedObjectReference,
	members []ports.ConsolidationMember,
) (domain.GateFinding, error) {
	expansion.onPath[unit] = true
	defer delete(expansion.onPath, unit)

	var cells []domain.GateFinding
	named := map[domain.CarriedObjectReference]bool{}
	sources := map[domain.ConsolidationMemberStop][]string{}
	for _, member := range members {
		switch member.Kind {
		case ports.ConsolidationMemberParcel, ports.ConsolidationMemberUnit:
			if named[member.Object] {
				continue
			}
			if expansion.onPath[member.Object] {
				sources[domain.ConsolidationMembershipCycle] = append(sources[domain.ConsolidationMembershipCycle], member.Object.String())
				continue
			}
			cell, err := expansion.object(ctx, member.Object)
			if err != nil {
				return domain.GateFinding{}, err
			}
			named[member.Object] = true
			cells = append(cells, cell)
		case ports.ConsolidationMemberIdentityUnresolved:
			sources[domain.ConsolidationMemberIdentityUnresolved] = append(sources[domain.ConsolidationMemberIdentityUnresolved], member.Handling)
		case ports.ConsolidationMemberIdentityUnreadable:
			sources[domain.ConsolidationMemberIdentityUnreadable] = append(sources[domain.ConsolidationMemberIdentityUnreadable], member.Handling)
		default:
			// 成员落在封闭集外：那是适配器坏了，不是那一件读不动——记成一格只会把它藏起来。
			return domain.GateFinding{}, fmt.Errorf("%w: member %q of %q", errConsolidationMemberMisshaped, member.Handling, unit)
		}
	}
	var gaps []domain.ConsolidationMemberGap
	for _, stop := range []domain.ConsolidationMemberStop{
		domain.ConsolidationMemberIdentityUnresolved, domain.ConsolidationMemberIdentityUnreadable, domain.ConsolidationMembershipCycle,
	} {
		if len(sources[stop]) > 0 {
			gaps = append(gaps, domain.ConsolidationMemberGap{Stop: stop, Sources: sources[stop]})
		}
	}
	return expansion.keep(domain.FormConsolidationUnitGateFinding(unit, cells, gaps))
}

func (expansion *gateExpansion) keep(finding domain.GateFinding, err error) (domain.GateFinding, error) {
	if err != nil {
		return domain.GateFinding{}, err
	}
	expansion.cells[finding.Object()] = finding
	return finding, nil
}
