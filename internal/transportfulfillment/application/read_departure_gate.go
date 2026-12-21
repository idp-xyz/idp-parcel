package application

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/transportfulfillment/domain"
	"go.idp.xyz/idp-parcel/internal/transportfulfillment/ports"
)

// 关务那一问没有形成本上下文认得的答复时，那一件记读不动，依据种类按救法分三种：
//   - departureGateCustomsUnavailable：调用失败，要查接线与关务进程，过一会儿可能就好；
//   - departureGateCustomsUntranslatable：答复译不回来，重问也是同一个结果，要查两边的口径；
//   - 关务自己答读不动时取关务指名的那一口（不是这里的常量），要查关务的某本册。
const (
	departureGateCustomsUnavailable    = "CUSTOMS_ADMISSION_UNAVAILABLE"
	departureGateCustomsUntranslatable = "CUSTOMS_ADMISSION_UNTRANSLATABLE"
)

var (
	errDepartureGateViewMisanswered   = errors.New("transport fulfillment: the departure gate view answered for another object")
	errDepartureEntryBindingUnknown   = errors.New("transport fulfillment: the departure entry binding answered outside its closed set")
	errTargetMemberIdentityUnreadable = errors.New("transport fulfillment: the identity of the member being asked about cannot be read right now")
)

// DepartureGateReadDeps 是出发门禁读数要问的几口：本上下文自己的段册、班次册与交接册（核班次是不是载着这一段），node-operations
// 的集运成员关系，以及关务的动作准入判断。
type DepartureGateReadDeps struct {
	Segments  ports.DepartureSegmentView
	Schedules ports.TransportScheduleReader
	Handovers ports.EntryHandoverView
	Members   ports.ConsolidationMembershipView
	Customs   ports.DepartureGateView
}

// DepartureGateReader 为一条出发形成门禁读数，供 RecordMovementFactHandler.Record 与事实同一笔落册（ADR-0205）；
// 设备出发前问询（PreviewDepartureGateHandler，ADR-0219）走同一条路，读数交回设备、不落册。
//
// 它由组合根在写事务之前、用外层 ctx 调：关务的判断在它自己的事务里记下（ADR-0206 决定六），嵌进出发登记那一笔会
// 随它回滚；读在池上，不在写事务里，任何一口读不动都只是读数里的一格，挡不住落册。
type DepartureGateReader struct {
	deps DepartureGateReadDeps
}

// NewDepartureGateReader 构造期拒缺件：漏装的一口到第一条出发才暴露，会被记成一格读不动，把装配缺陷演成依赖故障。
func NewDepartureGateReader(deps DepartureGateReadDeps) (*DepartureGateReader, error) {
	if deps.Segments == nil || deps.Schedules == nil || deps.Handovers == nil || deps.Members == nil || deps.Customs == nil {
		return nil, errors.New("transport fulfillment: the departure gate reader needs the segment view, the schedule reader, the entry handover view, the consolidation membership view and the customs view")
	}
	return &DepartureGateReader{deps: deps}, nil
}

// Read 只为出发问；移动、到达与受理不了的命令交回零值读数，由登记编排照常答（移动与到达不带读数，受理不了的答
// 未受理）。问不问关务不看设备自报：设门与否由关务按对象与起讫判（ADR-0205 决定三）。
func (reader *DepartureGateReader) Read(ctx context.Context, command RecordMovementFactCommand) (domain.DepartureGateReading, error) {
	spec, _, accepted := movementFactSpecFrom(command)
	if !accepted || spec.Kind != domain.DepartureFact {
		return domain.DepartureGateReading{}, nil
	}
	intent, accepted := departureGateIntentOf(command.TenantID, command.Schedule, command.Segment, command.OccurredAt)
	if !accepted {
		return domain.DepartureGateReading{}, nil
	}
	return reader.readIntent(ctx, intent, nil)
}

// errDepartureGateReaskMisplaced：交来补问的不是一条声明了段的出发。补问只由 ReaskDepartureGatesHandler 按段列出的出发调，
// 走到这里是接线错了，上抛而不形成一份读数。
var errDepartureGateReaskMisplaced = errors.New("transport fulfillment: only a departure declaring its segment can be re-asked")

// Reask 按一条在册出发的原出发时点、只替 object 再问一次（ADR-0305）：意图取那一版事实自己的租户、班次、声明的段与业务发生时间，
// 与登记那一刻同一条读数路径（readIntent），只是在控的对象收到 object 这一件——集运单元照旧按出发那一刻的成员展开，班次与段照旧
// 核这一件进段的那次交接。段册、班次册、交接册、成员关系与关务都按此刻的册子读：段登记了、对象凭控制事实进了段、某一口读得动了，
// 补问才问得出登记那一刻问不出的东西。object 此刻在那一刻不在控，停在「出发那一刻段里没有在控对象」。
func (reader *DepartureGateReader) Reask(
	ctx context.Context,
	fact domain.TransportMovementFact,
	object domain.CarriedObjectReference,
) (domain.DepartureGateReading, error) {
	segment, declared := fact.Segment()
	if fact.Kind() != domain.DepartureFact || !declared {
		return domain.DepartureGateReading{}, errDepartureGateReaskMisplaced
	}
	intent := departureGateIntent{tenant: fact.TenantID(), schedule: fact.Schedule(), segment: segment, at: fact.OccurredAt()}
	return reader.readIntent(ctx, intent, &gateFocus{inControl: object})
}

// ReaskMember 按一条在册出发的原出发时点，替一件经集运单元随袋走过这条出发的成员再问一次关务（ADR-0331）：段与班次的核对落在出发
// 那一刻在控的那件单元身上（它进段的那次交接），关务只问 member 这一件包裹，单元与同袋别的成员一概不问，读数里只有这一件的一格。
// 其余同 Reask：与登记那一刻同一条读数路径，册子按此刻读。member 在那一刻是不是随这件单元走，由 CarriesMember 先答，本方法不重判。
func (reader *DepartureGateReader) ReaskMember(
	ctx context.Context,
	fact domain.TransportMovementFact,
	unit, member domain.CarriedObjectReference,
) (domain.DepartureGateReading, error) {
	segment, declared := fact.Segment()
	if fact.Kind() != domain.DepartureFact || !declared {
		return domain.DepartureGateReading{}, errDepartureGateReaskMisplaced
	}
	intent := departureGateIntent{tenant: fact.TenantID(), schedule: fact.Schedule(), segment: segment, at: fact.OccurredAt()}
	return reader.readIntent(ctx, intent, &gateFocus{inControl: unit, member: &member})
}

// CarriesMember 说集运单元 unit 在 at 那一刻，逐层往下是不是装着 member 这件包裹。成员口径就是出发读数展开用的那一口
// （ConsolidationMembershipView.MembersAt）：按成员关系事实的业务发生时间取，成员的包裹身份取此刻的当前有效版本。memberHandling 是
// member 在 node-operations 里的作业实物标识，用来认出「目标成员自己」。
//
// 目标成员自己的身份此刻读不动，是读不动不是「不在袋里」：说不出它是不是这件包裹，就不能答不在，答不在等于让这封信（它是这件
// 成员唯一的唤醒）收工、受限的出发永远没有信号，所以作为错误交回、原样重投。身份不成立（待识别、身份冲突）是确定的答复，目标
// 成员那一格是不成立，则答不在；同袋别的成员身份读不动或不成立，都不是 member，跳过。嵌套单元逐层往下、每件只问一次，成环的册
// 也走得完。
//
// error 是成员关系那一问没有形成答复（包住 ports.ErrConsolidationMembershipUntranslatable 的是译不回来，其余是读不动）：说不出就
// 不能答「不在」，那等于放过一件本该问关务的包裹。
func (reader *DepartureGateReader) CarriesMember(
	ctx context.Context,
	tenant domain.TenantID,
	unit, member domain.CarriedObjectReference,
	memberHandling string,
	at time.Time,
) (bool, error) {
	seen := map[domain.CarriedObjectReference]bool{unit: true}
	queue := []domain.CarriedObjectReference{unit}
	for len(queue) > 0 {
		current := queue[0]
		queue = queue[1:]
		membership, err := reader.deps.Members.MembersAt(ctx, ports.ConsolidationMembershipQuery{TenantID: tenant, Object: current, At: at})
		if err != nil {
			return false, err
		}
		for _, held := range membership.Members {
			switch held.Kind {
			case ports.ConsolidationMemberParcel:
				if held.Object == member {
					return true, nil
				}
			case ports.ConsolidationMemberUnit:
				if !seen[held.Object] {
					seen[held.Object] = true
					queue = append(queue, held.Object)
				}
			case ports.ConsolidationMemberIdentityUnresolved:
			case ports.ConsolidationMemberIdentityUnreadable:
				if held.Handling == memberHandling {
					return false, fmt.Errorf("%w: member %q in %q", errTargetMemberIdentityUnreadable, held.Handling, current)
				}
			default:
				return false, fmt.Errorf("%w: member %q of %q", ports.ErrConsolidationMembershipUntranslatable, held.Handling, current)
			}
		}
	}
	return false, nil
}

// departureGateIntent 是读数从输入里只取的那四样：租户、班次、声明的段（零值即没声明）与出发时点；其余取决于此刻的段册、
// 班次册与关务。出发登记与出发前问询（ADR-0219）都经 departureGateIntentOf 把输入收成它，再走同一个 readIntent——「同参
// 同读数」靠的是只有这一条路，不靠两边各写一遍再比对。
type departureGateIntent struct {
	tenant   domain.TenantID
	schedule domain.ScheduleReference
	segment  domain.FulfillmentSegmentReference
	at       time.Time
}

// departureGateIntentOf 是两口把输入收成 departureGateIntent 的唯一一处：出发登记的 Read 与出发前问询的 Preview 都调它，
// 同名三格加时点在两口受理与否一致由结构保证，不靠两份判据各自跟着改。时点的判据同出发构造门（domain.RecordMovementFact）：
// 按登记精度为零即不受理——不拿服务端时钟补（ADR-0023）。
func departureGateIntentOf(tenant domain.TenantID, schedule, segment string, at time.Time) (departureGateIntent, bool) {
	if domain.AtRegistryPrecision(at).IsZero() {
		return departureGateIntent{}, false
	}
	scheduleRef, segmentRef, accepted := gateReferencesFrom(tenant, schedule, segment)
	if !accepted {
		return departureGateIntent{}, false
	}
	return departureGateIntent{tenant: tenant, schedule: scheduleRef, segment: segmentRef, at: at}, true
}

// gateReferencesFrom 过读数取决于的租户、班次与段：段可缺，空串读作没有声明，给了就得立得起来。movementFactSpecFrom 也过
// 这一处——日后给班次或段加判据，出发登记、出发读数与问询三处一起变。
func gateReferencesFrom(
	tenant domain.TenantID,
	schedule, segment string,
) (domain.ScheduleReference, domain.FulfillmentSegmentReference, bool) {
	none := domain.FulfillmentSegmentReference{}
	if strings.TrimSpace(tenant.String()) == "" {
		return domain.ScheduleReference{}, none, false
	}
	scheduleRef, err := domain.NewScheduleReference(schedule)
	if err != nil {
		return domain.ScheduleReference{}, none, false
	}
	if strings.TrimSpace(segment) == "" {
		return scheduleRef, none, true
	}
	segmentRef, err := domain.NewFulfillmentSegmentReference(segment)
	if err != nil {
		return domain.ScheduleReference{}, none, false
	}
	return scheduleRef, segmentRef, true
}

// gateFocus 是补问把一次读数收窄到的范围。
type gateFocus struct {
	inControl domain.CarriedObjectReference
	member    *domain.CarriedObjectReference
}

// readIntent 先在本上下文这一侧找齐问关务要的东西：段里出发那一刻在控的对象、班次的方向，再核这一班与这一段（entryBinding）。
// 缺哪样就停在哪样、不问关务——没有对象就没有可问的，没有方向就说不出「自哪到哪」，班次对不上这一段就是在替别的一车问。核不上
// 但也对不出错的（未绑定）照问，读数标上那一位，回给执行方时一件不列。找齐了才逐对象问（集运单元按成员展开，见
// gateExpansion）；某一件读不动不停下，其余照问，每件各记一格。error 只留给读数自己拼不出来（实现坏了）。
//
// focus 非空时是补问（ADR-0305、ADR-0331）：段里在控的对象只留 focus.inControl 这一件，核班次与段也只核它进段的那次交接；
// focus.member 非空时关务只问这一件成员，在控的 focus.inControl 是随袋带着它的那件单元，不展开、不问关务。段册或班次册那一行装不回
// 与连不上分记两个停点（ports 的两个 RecordUnreadable 哨兵）：同属读不动，救法不同，补问只为后者再问。
func (reader *DepartureGateReader) readIntent(
	ctx context.Context,
	intent departureGateIntent,
	focus *gateFocus,
) (domain.DepartureGateReading, error) {
	var stops []domain.DepartureGateStop
	var inControl []domain.FulfillmentParticipation
	if intent.segment == (domain.FulfillmentSegmentReference{}) {
		stops = append(stops, domain.DepartureSegmentNotDeclared)
	} else {
		record, found, err := reader.deps.Segments.FindByKey(ctx, ports.FulfillmentSegmentKey{TenantID: intent.tenant, Segment: intent.segment})
		switch {
		case errors.Is(err, ports.ErrFulfillmentSegmentRecordUnreadable):
			stops = append(stops, domain.DepartureSegmentRecordUnreadable)
		case err != nil:
			stops = append(stops, domain.DepartureSegmentRegistryUnavailable)
		case !found:
			stops = append(stops, domain.DepartureSegmentNotRegistered)
		default:
			inControl = record.Segment.ParticipationsUnderControlAt(intent.at)
			if focus != nil {
				inControl = slices.DeleteFunc(inControl, func(participation domain.FulfillmentParticipation) bool {
					return participation.Object() != focus.inControl
				})
			}
			if len(inControl) == 0 {
				stops = append(stops, domain.DepartureNoObjectUnderControl)
			}
		}
	}

	var direction domain.ScheduleDirection
	directed := false
	schedule, found, err := reader.deps.Schedules.FindByKey(ctx, ports.ScheduleKey{TenantID: intent.tenant, Schedule: intent.schedule})
	switch {
	case errors.Is(err, ports.ErrTransportScheduleRecordUnreadable):
		stops = append(stops, domain.DepartureScheduleRecordUnreadable)
	case err != nil:
		stops = append(stops, domain.DepartureScheduleRegistryUnavailable)
	case !found:
		stops = append(stops, domain.DepartureScheduleNotRegistered)
	default:
		direction, directed = schedule.Schedule.Direction(), true
	}

	reading := domain.DepartureGateReadingSpec{Stops: stops}
	if directed {
		reading.From, reading.To = direction.From(), direction.To()
	}
	if len(stops) > 0 {
		return domain.FormDepartureGateReading(reading)
	}
	binding, readable, err := reader.entryBinding(ctx, intent.tenant, direction, inControl)
	if err != nil {
		return domain.DepartureGateReading{}, err
	}
	if !readable {
		reading.Stops = []domain.DepartureGateStop{domain.DepartureHandoverRegistryUnavailable}
		return domain.FormDepartureGateReading(reading)
	}
	switch binding {
	case domain.DepartureEntryMismatched:
		reading.Stops = []domain.DepartureGateStop{domain.DepartureScheduleNotServingSegment}
		return domain.FormDepartureGateReading(reading)
	case domain.DepartureEntryUnbound:
		reading.EntryUnbound = true
	case domain.DepartureEntryBound:
	default:
		return domain.DepartureGateReading{}, fmt.Errorf("%w: %d", errDepartureEntryBindingUnknown, binding)
	}

	expansion := newGateExpansion(reader.deps.Members, intent.tenant, intent.at,
		func(ctx context.Context, object domain.CarriedObjectReference) (domain.GateFinding, error) {
			return reader.askCustoms(ctx, intent, reading.From, reading.To, object)
		})
	if focus != nil && focus.member != nil {
		if _, err := expansion.object(ctx, *focus.member); err != nil {
			return domain.DepartureGateReading{}, err
		}
	} else {
		for _, participation := range inControl {
			if _, err := expansion.object(ctx, participation.Object()); err != nil {
				return domain.DepartureGateReading{}, err
			}
		}
	}
	for _, cell := range expansion.cells {
		reading.Findings = append(reading.Findings, cell)
	}
	return domain.FormDepartureGateReading(reading)
}

// entryBinding 认段里在控各件进段的那次`已交接`，交领域核班次的起讫是不是它们声明的交出、去向节点（domain.BindDepartureEntries）。
// 交接册读不动时 readable 为假：核不了就说不出这一班载的是不是这一段，调用方停在读不动、不问关务。
func (reader *DepartureGateReader) entryBinding(
	ctx context.Context,
	tenant domain.TenantID,
	direction domain.ScheduleDirection,
	inControl []domain.FulfillmentParticipation,
) (binding domain.DepartureEntryBinding, readable bool, err error) {
	entries := make([]domain.TransportHandover, 0, len(inControl))
	unresolved := false
	for _, participation := range inControl {
		entry, recognised := entryHandoverOf(ctx, reader.deps.Handovers, tenant, participation)
		switch recognised {
		case entryHandoverFound:
			entries = append(entries, entry)
		case entryHandoverUnreadable:
			return domain.DepartureEntryBindingInvalid, false, nil
		case entryByPickup, entryHandoverNotOnRegister, entryHandoverAmbiguous:
			unresolved = true
		default:
			return domain.DepartureEntryBindingInvalid, false, fmt.Errorf("%w: %d", errEntryHandoverFindingUnknown, recognised)
		}
	}
	return domain.BindDepartureEntries(direction, entries, unresolved), true, nil
}

// askCustoms 以出发意图问关务一件包裹，只由展开在认出「不是单元」之后调（gateExpansion.object）。关务那一问没形成本上下文认得的
// 答复时那一件记读不动，依据种类按救法分开（本文件头上的常量）。
func (reader *DepartureGateReader) askCustoms(
	ctx context.Context,
	intent departureGateIntent,
	from, to domain.NetworkNodeReference,
	object domain.CarriedObjectReference,
) (domain.GateFinding, error) {
	finding, err := reader.deps.Customs.ReadDepartureGate(ctx, ports.DepartureGateQuery{
		TenantID: intent.tenant,
		Object:   object,
		From:     from,
		To:       to,
		At:       intent.at,
	})
	if err != nil {
		cause := departureGateCustomsUnavailable
		if errors.Is(err, ports.ErrDepartureGateAnswerUntranslatable) {
			cause = departureGateCustomsUntranslatable
		}
		return domain.NewDepartureGateFinding(object, domain.DepartureGateUnreadable, "",
			[]domain.DepartureGateBasis{{Cause: cause}})
	}
	if finding.Object() != object {
		// 端口答的是另一件、或交回零值却不报错：那是实现坏了，不是关务读不动，记成一格只会把它藏起来。
		return domain.GateFinding{}, fmt.Errorf("%w: the customs view answered for %q when asked about %q",
			errDepartureGateViewMisanswered, finding.Object(), object)
	}
	return finding, nil
}
