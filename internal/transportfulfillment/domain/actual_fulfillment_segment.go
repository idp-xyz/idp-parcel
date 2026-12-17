package domain

import (
	"errors"
	"fmt"
	"time"
)

var (
	ErrInvalidFulfillmentSegment = errors.New("transport fulfillment: invalid fulfillment segment")
	// ErrCorrectedStartAfterInheritedEnd：替代版本继承原参与的终点，更正后的起点却晚于它——先结束再进入
	// （ADR-0112 决定三）。它包着 ErrInvalidFulfillmentSegment 因为它就是一种无效的段形状；单独具名是因为
	// 编排要把这一格答给调用方——来源更正已落，段那一半为什么没动，不能与别的无效输入混成一声不吭。
	ErrCorrectedStartAfterInheritedEnd = fmt.Errorf("%w: the corrected start falls after the inherited end of the participation", ErrInvalidFulfillmentSegment)
	// ErrSegmentNeedsAControlFact：段与参与只由有效收寄或`已交接`的权威交接成立/结束。
	// 拒收、待确认、计划、委托、订舱、分配或尝试都不是控制事实——没有该事实时它们各自
	// 存在，但立不起段（CONTEXT 生命周期节）。
	ErrSegmentNeedsAControlFact   = errors.New("transport fulfillment: a segment needs a control fact")
	ErrObjectAlreadyParticipating = errors.New("transport fulfillment: object already participates in the segment")
	ErrObjectNotParticipating     = errors.New("transport fulfillment: object has no active participation in the segment")
	// ErrSegmentStillActive：仍有有效参与关系时段结束不了——车辆故障、中断、失联或异常
	// 案件都不是控制结束事实，控制责任不因停止移动而消失（CONTEXT）。
	ErrSegmentStillActive = errors.New("transport fulfillment: the segment still has active participations")
	ErrSegmentClosed      = errors.New("transport fulfillment: the segment no longer accepts objects")
	// ErrNoParticipationToRederive：来源更正只能替代该对象在段内的**当前**参与，且被更正的版本
	// 必须恰是当前参与的入场依据（ADR-0112 决定二）。不是更正、更正的是前前版、或对象根本不在
	// 段内，都没有可替代的东西。
	ErrNoParticipationToRederive = errors.New("transport fulfillment: no current participation matches the corrected source version")
)

// FulfillmentSegmentReference 指名一个实际履约段。
type FulfillmentSegmentReference struct{ requiredValue }

func NewFulfillmentSegmentReference(value string) (FulfillmentSegmentReference, error) {
	required, err := newRequiredValue("fulfillment segment reference", value)
	return FulfillmentSegmentReference{required}, err
}

// PlannedSegmentReference 指名对象自己关联的计划履约段。它可缺席——明确允许待路由的
// 产品在没有可行候选时照样实际揽收，计划段此刻不存在；任何关联都不得用实际事实覆盖
// 原计划（CONTEXT）。
type PlannedSegmentReference struct{ requiredValue }

func NewPlannedSegmentReference(value string) (PlannedSegmentReference, error) {
	required, err := newRequiredValue("planned segment reference", value)
	return PlannedSegmentReference{required}, err
}

// ParticipationBasisReference 指名参与起点或终点所依据的控制事实。
type ParticipationBasisReference struct{ requiredValue }

func NewParticipationBasisReference(value string) (ParticipationBasisReference, error) {
	required, err := newRequiredValue("participation basis reference", value)
	return ParticipationBasisReference{required}, err
}

// ParticipationEntryKind 是参与起点的封闭三来源：场外揽收、`已交接`的权威交接、**已形成的**实际承运商
// 首次有效收寄（ADR-0135 决定五）。第三格不是扫描——扫描、装载、订舱确认仍立不起参与（CONTEXT「载运对象
// 通过有效收寄或权威交接进入运输方控制时……才成立」那句的反面）；它是本上下文判过「取得运输控制」的控制
// 事实，正是那句硬话许可的那种进入。
type ParticipationEntryKind uint8

const (
	ParticipationEntryKindInvalid ParticipationEntryKind = iota
	EnteredByOffsitePickup
	EnteredByTransportHandover
	EnteredByCarrierFirstEffectivePickup
)

func (kind ParticipationEntryKind) String() string {
	switch kind {
	case EnteredByOffsitePickup:
		return "OFFSITE_PICKUP"
	case EnteredByTransportHandover:
		return "TRANSPORT_HANDOVER"
	case EnteredByCarrierFirstEffectivePickup:
		return "CARRIER_FIRST_EFFECTIVE_PICKUP"
	default:
		return ""
	}
}

// ParticipationEndKind 是参与终点的封闭三来源：有效交付、下一次权威交接或明确控制
// 终止（CONTEXT 生命周期「实际履约段与履约参与关系」一节「载运对象形成有效交付、下一次权威交接或明确控制终止结果 → 该对象的履约参与关系结束」）。中断、折返、异常案件不在其中——它们不结束控制。
type ParticipationEndKind uint8

const (
	ParticipationEndKindInvalid ParticipationEndKind = iota
	EndedByEffectiveDelivery
	EndedByNextHandover
	EndedByControlTermination
)

func (kind ParticipationEndKind) String() string {
	switch kind {
	case EndedByEffectiveDelivery:
		return "EFFECTIVE_DELIVERY"
	case EndedByNextHandover:
		return "NEXT_HANDOVER"
	case EndedByControlTermination:
		return "CONTROL_TERMINATED"
	default:
		return ""
	}
}

// FulfillmentParticipation 是一个载运对象参与某实际履约段的对象级关系：保存关联的
// 计划履约段、实际控制起止、结果及依据（CONTEXT「履约参与关系」）。逐对象成立与结束，
// 整段结果覆盖不了成员差异——本类型就是那个「分别」。
//
// 来源更正引起的重派生在同段内形成替代参与版本（ADR-0112 决定一）：新版本以 supersedes
// 回指被替代参与的入场依据，原参与一字不动；同一对象在一段内的参与由此成一条链。superseded
// 是派生态不落列——聚合在重派生与重建时按回指关系标出，被回指的版本不再表达当前控制。
//
// 撤回控制转移的更正（`已交接`改判拒收/待确认）在同一条链上长的是**失效版本**（ADR-0112 决定四）：
// 同样回指前版，但 voided 为是——它记的是「凭前版入场的那条参与失去了依据」，不是一个新的控制起点。
// 链尾失效即该对象在本段当前无有效参与；不回退到前一仍转出控制的版本，那一版已被回指，回到它就是把
// 已被更正的判断重新当成当前（CONTEXT「不能简单回填为早期原控制方」）。
type FulfillmentParticipation struct {
	object     CarriedObjectReference
	planned    PlannedSegmentReference
	entryKind  ParticipationEntryKind
	entryBasis ParticipationBasisReference
	enteredAt  time.Time
	endKind    ParticipationEndKind
	endBasis   ParticipationBasisReference
	endedAt    time.Time
	// terminatedBy 是作出明确终止的那位操作者（ADR-0303）：终点的操作证据，只在以明确终止结束、且经运营决定口提交时
	// 带值。它跟着终点走——替代版本承继终点时一并承继，因为那仍是同一次终止决定。
	terminatedBy RegistrantReference
	supersedes   ParticipationBasisReference
	superseded   bool
	voided       bool
}

// Supersedes 只在替代参与版本上给出：被替代参与的入场依据。首次入场答 false。
func (participation FulfillmentParticipation) Supersedes() (ParticipationBasisReference, bool) {
	return participation.supersedes, participation.supersedes.valid()
}

// Superseded 报告本版本是否已被后一版替代——它保留在历史里，但不再是该对象在段内的当前参与。
func (participation FulfillmentParticipation) Superseded() bool {
	return participation.superseded
}

// Voided 报告本版本是否是失效版本：凭前版入场的控制事实被更正撤回，本版本回指它并宣告该对象在本段
// 当前无有效参与。它与 End() 各说各的——原参与若已离场，失效版本照样继承终点，Voided 只说入场被撤回。
func (participation FulfillmentParticipation) Voided() bool {
	return participation.voided
}

func (participation FulfillmentParticipation) Object() CarriedObjectReference {
	return participation.object
}

// PlannedSegment 交回对象自己关联的计划段（若有）。
func (participation FulfillmentParticipation) PlannedSegment() (PlannedSegmentReference, bool) {
	if !participation.planned.valid() {
		return PlannedSegmentReference{}, false
	}
	return participation.planned, true
}

func (participation FulfillmentParticipation) EntryKind() ParticipationEntryKind {
	return participation.entryKind
}

func (participation FulfillmentParticipation) EntryBasis() ParticipationBasisReference {
	return participation.entryBasis
}

func (participation FulfillmentParticipation) EnteredAt() time.Time {
	return participation.enteredAt
}

// Active 报告本参与是否仍表达当前控制：没有离场、没有被后一版替代、也不是失效版本。三条与登记册
// 「在场」谓词是同一条判据（票 tf-segment-lifecycle-closure/11 裁决 4）。
func (participation FulfillmentParticipation) Active() bool {
	return participation.endedAt.IsZero() && !participation.superseded && !participation.voided
}

// End 报告终点三件（种类、依据、时刻），只在已结束的参与上给出。被替代而未离场的版本不算
// 已结束——它没有终点，只是不再是当前。
func (participation FulfillmentParticipation) End() (ParticipationEndKind, ParticipationBasisReference, time.Time, bool) {
	if participation.endedAt.IsZero() {
		return ParticipationEndKindInvalid, ParticipationBasisReference{}, time.Time{}, false
	}
	return participation.endKind, participation.endBasis, participation.endedAt, true
}

// TerminatedBy 交回作出明确终止的操作者（ADR-0303），只在以明确终止结束且记下了操作者时给出。它是操作证据，不是终点
// 的内容：终点三件照旧由 End 交出，任何门都不读这一格。
func (participation FulfillmentParticipation) TerminatedBy() (RegistrantReference, bool) {
	if participation.endedAt.IsZero() || !participation.terminatedBy.Present() {
		return RegistrantReference{}, false
	}
	return participation.terminatedBy, true
}

// ActualFulfillmentSegment 是由有效收寄或权威交接事实形成的共同运输执行与控制责任
// 范围（CONTEXT「实际履约段」）。值类型：每次转换返回新值——已成立的段不存在「取消回
// 未开始」，类型上也没有任何取消或回退方法。
type ActualFulfillmentSegment struct {
	tenantID TenantID
	segment  FulfillmentSegmentReference
	closed   bool
	closedAt time.Time
	// closedBy 是作出关段决定的那位操作者（ADR-0303）：关段的操作证据，可缺。
	closedBy RegistrantReference
	// closedByRule 是按第几版自动关段规则关的，0 即不是按规则关的。与 closedBy 不同在：决定是租户登记规则时作出的，没有一位
	// 操作者对这一段作过决定。
	closedByRule   int
	participations []FulfillmentParticipation
	// serviceAction 是登记方在段成立时声明的段服务动作（ADR-0114 决定一）；零值即未声明——那是
	// 一种答案不是缺陷，所以这里没有默认值。声明门与读法在 segment_service_action.go。
	serviceAction SegmentServiceAction
}

// EstablishSegmentWithPickup 由首个对象的有效收寄成立段（CONTEXT 生命周期「实际履约段与履约参与关系」一节「有效收寄或权威交接确认首个载运对象进入共同运输控制范围 → 实际履约段成立」）。
func EstablishSegmentWithPickup(
	segment FulfillmentSegmentReference,
	pickup OffsitePickup,
	planned PlannedSegmentReference,
) (ActualFulfillmentSegment, error) {
	established := ActualFulfillmentSegment{tenantID: pickup.TenantID(), segment: segment}
	if !segment.valid() || !pickup.TenantID().valid() {
		return ActualFulfillmentSegment{}, ErrInvalidFulfillmentSegment
	}
	return established.JoinWithPickup(pickup, planned)
}

// EstablishSegmentWithHandover 由首个对象的`已交接`权威交接成立段。
func EstablishSegmentWithHandover(
	segment FulfillmentSegmentReference,
	handover TransportHandover,
	planned PlannedSegmentReference,
) (ActualFulfillmentSegment, error) {
	established := ActualFulfillmentSegment{tenantID: handover.TenantID(), segment: segment}
	if !segment.valid() || !handover.TenantID().valid() {
		return ActualFulfillmentSegment{}, ErrInvalidFulfillmentSegment
	}
	return established.JoinWithHandover(handover, planned)
}

// EstablishSegmentWithCarrierPickup 由首个对象的实际承运商首次有效收寄成立段（ADR-0135 决定五）：承运商
// 揽走面单渠道包裹那一刻，对象在本上下文里没有任何参与关系，承运商的段就从这条控制事实立起来。
func EstablishSegmentWithCarrierPickup(
	segment FulfillmentSegmentReference,
	pickup CarrierFirstEffectivePickup,
	planned PlannedSegmentReference,
) (ActualFulfillmentSegment, error) {
	established := ActualFulfillmentSegment{tenantID: pickup.TenantID(), segment: segment}
	if !segment.valid() || !pickup.TenantID().valid() {
		return ActualFulfillmentSegment{}, ErrInvalidFulfillmentSegment
	}
	return established.JoinWithCarrierPickup(pickup, planned)
}

func (segment ActualFulfillmentSegment) TenantID() TenantID {
	return segment.tenantID
}

func (segment ActualFulfillmentSegment) Segment() FulfillmentSegmentReference {
	return segment.segment
}

func (segment ActualFulfillmentSegment) Established() bool {
	return len(segment.participations) > 0
}

func (segment ActualFulfillmentSegment) Closed() bool {
	return segment.closed
}

func (segment ActualFulfillmentSegment) ClosedAt() (time.Time, bool) {
	if segment.closedAt.IsZero() {
		return time.Time{}, false
	}
	return segment.closedAt, true
}

// ClosedBy 交回作出关段决定的操作者（ADR-0303），只在段已关闭且记下了操作者时给出。关段的业务答案（早已关闭、仍有
// 在场参与）都不读它。
func (segment ActualFulfillmentSegment) ClosedBy() (RegistrantReference, bool) {
	if !segment.closed || !segment.closedBy.Present() {
		return RegistrantReference{}, false
	}
	return segment.closedBy, true
}

// ClosedByRule 交回按第几版自动关段规则关的；人关的与没关的段答 false。
func (segment ActualFulfillmentSegment) ClosedByRule() (int, bool) {
	return segment.closedByRule, segment.closedByRule > 0
}

func (segment ActualFulfillmentSegment) Participations() []FulfillmentParticipation {
	return append([]FulfillmentParticipation(nil), segment.participations...)
}

// ParticipationFor 答该对象在段内的**当前**参与：替代链的链尾（没有被后一版替代的那一条）。
// 历史各版由 ParticipationHistory 给。
func (segment ActualFulfillmentSegment) ParticipationFor(object CarriedObjectReference) (FulfillmentParticipation, bool) {
	for _, participation := range segment.participations {
		if participation.object == object && !participation.superseded {
			return participation, true
		}
	}
	return FulfillmentParticipation{}, false
}

// ParticipationHistory 交回该对象在段内的全部参与版本，按入场依据的替代顺序从首次入场到当前。
func (segment ActualFulfillmentSegment) ParticipationHistory(object CarriedObjectReference) []FulfillmentParticipation {
	byBasis := make(map[ParticipationBasisReference]FulfillmentParticipation)
	var root *FulfillmentParticipation
	for index := range segment.participations {
		participation := segment.participations[index]
		if participation.object != object {
			continue
		}
		byBasis[participation.entryBasis] = participation
		if !participation.supersedes.valid() {
			root = &segment.participations[index]
		}
	}
	if root == nil {
		return nil
	}
	successorOf := make(map[ParticipationBasisReference]FulfillmentParticipation, len(byBasis))
	for _, participation := range byBasis {
		if participation.supersedes.valid() {
			successorOf[participation.supersedes] = participation
		}
	}
	history := []FulfillmentParticipation{*root}
	for current := *root; ; {
		next, chained := successorOf[current.entryBasis]
		if !chained {
			return history
		}
		history = append(history, next)
		current = next
	}
}

func (segment ActualFulfillmentSegment) ActiveParticipations() int {
	active := 0
	for _, participation := range segment.participations {
		if participation.Active() {
			active++
		}
	}
	return active
}

// JoinWithPickup 让对象凭有效收寄加入段并形成自己的参与起点，不修改其他对象的起点
// （CONTEXT 生命周期「实际履约段与履约参与关系」一节「后续兼容载运对象取得同一运输控制 → 分别加入实际履约段」）。
func (segment ActualFulfillmentSegment) JoinWithPickup(
	pickup OffsitePickup,
	planned PlannedSegmentReference,
) (ActualFulfillmentSegment, error) {
	basis, err := pickupParticipationBasis(pickup.Version())
	if err != nil {
		return ActualFulfillmentSegment{}, ErrInvalidFulfillmentSegment
	}
	return segment.join(FulfillmentParticipation{
		object:     pickup.Object(),
		planned:    planned,
		entryKind:  EnteredByOffsitePickup,
		entryBasis: basis,
		enteredAt:  pickup.OccurredAt(),
	}, pickup.TenantID())
}

// pickupParticipationBasis 由有效收寄的版本铸参与依据。进段、重派生与认（EnteredByPickup）都经这一处：拼写散在几处时，改了
// 一处的那一天，认的那一侧就认不出进段那一侧铸的串。
func pickupParticipationBasis(version PickupResultVersion) (ParticipationBasisReference, error) {
	return NewParticipationBasisReference("OFFSITE-PICKUP/" + version.String())
}

// EnteredByPickup 说这条参与是不是凭这一版有效收寄进的段：入场种类是场外揽收、同一件对象、入场依据正是这一版铸出的那一串。
// 依据只带版本也认得唯一——收寄版本由本上下文的序列签发、不复用（NextPickupResultVersion），不像交接版本只在（对象，范围）
// 之内唯一（ADR-0221）。
func (participation FulfillmentParticipation) EnteredByPickup(pickup OffsitePickup) bool {
	basis, err := pickupParticipationBasis(pickup.Version())
	return err == nil && participation.entryKind == EnteredByOffsitePickup &&
		participation.object == pickup.Object() && participation.entryBasis == basis
}

// JoinWithHandover 让对象凭`已交接`的权威交接加入段。拒收与待确认不转出控制，自然也
// 立不起参与——那正是 ParticipationBasis 只在已交接给出的原因。
func (segment ActualFulfillmentSegment) JoinWithHandover(
	handover TransportHandover,
	planned PlannedSegmentReference,
) (ActualFulfillmentSegment, error) {
	if !handover.TransfersControl() {
		return ActualFulfillmentSegment{}, ErrSegmentNeedsAControlFact
	}
	basis, formed := handover.ParticipationBasis()
	if !formed {
		return ActualFulfillmentSegment{}, ErrInvalidFulfillmentSegment
	}
	return segment.join(FulfillmentParticipation{
		object:     handover.Object(),
		planned:    planned,
		entryKind:  EnteredByTransportHandover,
		entryBasis: basis,
		enteredAt:  handover.JudgedAt(),
	}, handover.TenantID())
}

// JoinWithCarrierPickup 让对象凭**已形成的**实际承运商首次有效收寄加入段。待确认与失效版本不构成收寄、
// 不进段（CONTEXT 词条），自然也立不起参与——与 JoinWithHandover 对拒收 / 待确认同一格 ErrSegmentNeedsAControlFact。
// 起点取收寄的业务发生时间（ADR-0135 决定三）。
func (segment ActualFulfillmentSegment) JoinWithCarrierPickup(
	pickup CarrierFirstEffectivePickup,
	planned PlannedSegmentReference,
) (ActualFulfillmentSegment, error) {
	occurredAt, formed := pickup.OccurredAt()
	if !pickup.Formed() || !formed {
		return ActualFulfillmentSegment{}, ErrSegmentNeedsAControlFact
	}
	basis, err := carrierPickupBasisReference(pickup.Version())
	if err != nil {
		return ActualFulfillmentSegment{}, ErrInvalidFulfillmentSegment
	}
	return segment.join(FulfillmentParticipation{
		object:     pickup.Object(),
		planned:    planned,
		entryKind:  EnteredByCarrierFirstEffectivePickup,
		entryBasis: basis,
		enteredAt:  occurredAt,
	}, pickup.TenantID())
}

func (segment ActualFulfillmentSegment) join(
	participation FulfillmentParticipation,
	tenant TenantID,
) (ActualFulfillmentSegment, error) {
	if !segment.segment.valid() || !segment.tenantID.valid() {
		return ActualFulfillmentSegment{}, ErrInvalidFulfillmentSegment
	}
	if segment.closed {
		return ActualFulfillmentSegment{}, ErrSegmentClosed
	}
	if tenant != segment.tenantID {
		return ActualFulfillmentSegment{}, ErrInvalidFulfillmentSegment
	}
	if AtRegistryPrecision(participation.enteredAt).IsZero() || !participation.object.valid() {
		return ActualFulfillmentSegment{}, ErrInvalidFulfillmentSegment
	}
	// 同一实际控制范围不能因伙伴重投、任务重建或批量重试重复建立履约参与（UC-TF-002
	// 一致性）。已结束的参与也不重开：再次进入是新的段。
	if _, exists := segment.ParticipationFor(participation.object); exists {
		return ActualFulfillmentSegment{}, ErrObjectAlreadyParticipating
	}
	joined := segment
	joined.participations = append(append([]FulfillmentParticipation(nil), segment.participations...), participation)
	return joined, nil
}

// RederiveParticipationWithPickup 以更正后的揽收在同段内形成替代参与版本（ADR-0112 决定一、三）：
// 新版本回指被替代参与的入场依据，起点随更正后的发生时刻，计划段沿用；原参与一字不动但不再是
// 当前。段已关闭照样长版本——CONTEXT 封存例外格「除来源事实更正引起的重新派生」——段不重开。
func (segment ActualFulfillmentSegment) RederiveParticipationWithPickup(pickup OffsitePickup) (ActualFulfillmentSegment, error) {
	corrects, corrected := pickup.Corrects()
	if !corrected {
		return ActualFulfillmentSegment{}, ErrNoParticipationToRederive
	}
	replaced, err := pickupParticipationBasis(corrects)
	if err != nil {
		return ActualFulfillmentSegment{}, ErrInvalidFulfillmentSegment
	}
	basis, err := pickupParticipationBasis(pickup.Version())
	if err != nil {
		return ActualFulfillmentSegment{}, ErrInvalidFulfillmentSegment
	}
	return segment.rederive(pickup.TenantID(), pickup.Object(), EnteredByOffsitePickup, replaced, basis, pickup.OccurredAt(), false)
}

// RederiveParticipationWithHandover 以更正后的交接在同段内形成下一版参与。更正仍`已交接`时是替代版本
// （ADR-0112 决定一）；更正撤回了控制转移（改成拒收或待确认）时是**失效版本**（决定四，票
// tf-segment-lifecycle-closure/11 裁决 1）：同一条链、同一道门，回指前版，入场依据取撤回控制那一版按交接键铸的
// 依据——ParticipationBasis 对它不给，但这一版的交接键本身是有的，它是「这一版判断说了什么」的身份；入场种类照
// 前版；起点沿用被失效那一版——失效版本没有控制起点，它记的是「起于 T 的那条参与失效了」，T 是它回指的事实，
// 沿用不引入第二个时刻。
//
// 被替代的那一条按被更正版本的交接键认，旧拼法的存量按版本加起点认（ADR-0221）：回指写的是它在册的入场依据原串，
// 两种拼法各回指各的，存量不改写。
//
// 「有没有可替代的参与」先于「更正撤回了控制」判：失效格说的是**这个段里该对象凭前版入场的那条参与**
// 失去了依据——对象不在本段、或本段的当前参与不是凭被更正的那一版入场，本段就没有东西可失效，答的是
// 无可替代。编排按对象反查到几个段逐个来问，两格若倒过来，每个无关的段都会答成失效。
//
// 失效版本之上再更正（v3 更正 v2）走的仍是这一道门：裁决回到`已交接`就从失效版本长出替代版本，参与重新
// 在场；仍不转出控制就再长一版失效——来源链上每一版在参与链上都有一版对应，后面的更正才找得到它要回指
// 的那一版。
func (segment ActualFulfillmentSegment) RederiveParticipationWithHandover(handover TransportHandover) (ActualFulfillmentSegment, error) {
	corrects, corrected := handover.Corrects()
	if !corrected {
		return ActualFulfillmentSegment{}, ErrNoParticipationToRederive
	}
	current, present := segment.ParticipationFor(handover.Object())
	if !present || current.entryKind != EnteredByTransportHandover ||
		handover.basisNamesHandover(current.entryBasis, current.enteredAt, corrects) == ControlFactUnmatched {
		return ActualFulfillmentSegment{}, ErrNoParticipationToRederive
	}
	replaced := current.entryBasis
	basis, err := handoverKeyBasis(handover.Object(), handover.Scope(), handover.Version())
	if err != nil {
		return ActualFulfillmentSegment{}, ErrInvalidFulfillmentSegment
	}
	if handover.TransfersControl() {
		return segment.rederive(handover.TenantID(), handover.Object(), EnteredByTransportHandover, replaced, basis, handover.JudgedAt(), false)
	}
	return segment.rederive(handover.TenantID(), handover.Object(), EnteredByTransportHandover, replaced, basis, current.enteredAt, true)
}

// RederiveParticipationWithCarrierPickup 以收寄链上的新版本在同段内形成下一版参与（ADR-0135 决定五 / 六，
// 形取 RederiveParticipationWithHandover）：替代版本（更正后仍是收寄）起点随新版本的业务时间；失效版本
// （更正后不再表达收寄）回指前版、标失效、起点沿用被失效那一版。被替代的必须是该对象当前参与，且入场依据恰是
// 被回指的那一版收寄——不是更正、更正的是前前版、对象不在段里，都无可替代。待确认的新版本没有参与可长：它回指
// 的若是待确认前版，前版本就没进过段；若它回指已形成的前版，构造门已经拒了（已形成不回待确认）。
func (segment ActualFulfillmentSegment) RederiveParticipationWithCarrierPickup(pickup CarrierFirstEffectivePickup) (ActualFulfillmentSegment, error) {
	prior, corrected := pickup.Supersedes()
	if !corrected || pickup.Result() == CarrierPickupPending {
		return ActualFulfillmentSegment{}, ErrNoParticipationToRederive
	}
	replaced, err := carrierPickupBasisReference(prior)
	if err != nil {
		return ActualFulfillmentSegment{}, ErrInvalidFulfillmentSegment
	}
	basis, err := carrierPickupBasisReference(pickup.Version())
	if err != nil {
		return ActualFulfillmentSegment{}, ErrInvalidFulfillmentSegment
	}
	current, present := segment.currentParticipationEnteredBy(pickup.Object(), EnteredByCarrierFirstEffectivePickup, replaced)
	if !present {
		return ActualFulfillmentSegment{}, ErrNoParticipationToRederive
	}
	if occurredAt, formed := pickup.OccurredAt(); pickup.Formed() && formed {
		return segment.rederive(pickup.TenantID(), pickup.Object(), EnteredByCarrierFirstEffectivePickup, replaced, basis, occurredAt, false)
	}
	return segment.rederive(pickup.TenantID(), pickup.Object(), EnteredByCarrierFirstEffectivePickup, replaced, basis, current.enteredAt, true)
}

// rederive 是三种来源共用的替代门，失效版本也从这里进（voided 为是）。被替代的必须是该对象**当前**参与
// （链尾）且入场依据恰是被更正的那一版——更正一个已被替代的前版是分叉，更正别的来源种类是另一件事，都拒。
// 新版本继承原参与的离场三件：对象的控制终点是它自己的事实，更正入场不改它；更正后的起点晚于继承的终点
// 即先结束再进入，拒——失效版本的起点沿用前版，这一格在它身上不可能发生。
func (segment ActualFulfillmentSegment) rederive(
	tenant TenantID,
	object CarriedObjectReference,
	kind ParticipationEntryKind,
	replaced ParticipationBasisReference,
	basis ParticipationBasisReference,
	enteredAt time.Time,
	voided bool,
) (ActualFulfillmentSegment, error) {
	if !segment.segment.valid() || !segment.tenantID.valid() || tenant != segment.tenantID || AtRegistryPrecision(enteredAt).IsZero() {
		return ActualFulfillmentSegment{}, ErrInvalidFulfillmentSegment
	}
	current, present := segment.currentParticipationEnteredBy(object, kind, replaced)
	if !present {
		return ActualFulfillmentSegment{}, ErrNoParticipationToRederive
	}
	replacement := FulfillmentParticipation{
		object:     object,
		planned:    current.planned,
		entryKind:  kind,
		entryBasis: basis,
		enteredAt:  enteredAt.UTC(),
		supersedes: current.entryBasis,
		voided:     voided,
	}
	if endKind, endBasis, endedAt, ended := current.End(); ended {
		if enteredAt.After(endedAt) {
			return ActualFulfillmentSegment{}, ErrCorrectedStartAfterInheritedEnd
		}
		replacement.endKind, replacement.endBasis, replacement.endedAt = endKind, endBasis, endedAt
		replacement.terminatedBy = current.terminatedBy
	}
	rederived := segment
	rederived.participations = append([]FulfillmentParticipation(nil), segment.participations...)
	for index := range rederived.participations {
		if rederived.participations[index].object == object && rederived.participations[index].entryBasis == replaced {
			rederived.participations[index].superseded = true
		}
	}
	rederived.participations = append(rederived.participations, replacement)
	return rederived, nil
}

// currentParticipationEnteredBy 答该对象在段内的当前参与，且只在它恰是凭指名的来源种类与入场依据入场时
// 给出——这是「这条更正替代的是哪条参与」的全部判据（ADR-0112 决定一）：更正一个已被替代的前版是分叉，
// 更正别的来源种类是另一件事，对象不在段里则无物可替。
func (segment ActualFulfillmentSegment) currentParticipationEnteredBy(
	object CarriedObjectReference,
	kind ParticipationEntryKind,
	basis ParticipationBasisReference,
) (FulfillmentParticipation, bool) {
	current, present := segment.ParticipationFor(object)
	if !present || current.entryKind != kind || current.entryBasis != basis {
		return FulfillmentParticipation{}, false
	}
	return current, true
}

// EndParticipationWithDelivery 以有效交付结束该对象的参与（CONTEXT 生命周期「实际履约段与履约参与关系」一节「载运对象形成有效交付、下一次权威交接或明确控制终止结果 → 该对象的履约参与关系结束」；有效
// 交付同时形成向收件方的控制转移）。
func (segment ActualFulfillmentSegment) EndParticipationWithDelivery(
	delivery EffectiveDelivery,
) (ActualFulfillmentSegment, error) {
	basis, err := EffectiveDeliveryEndBasis(delivery.Version())
	if err != nil {
		return ActualFulfillmentSegment{}, ErrInvalidFulfillmentSegment
	}
	return segment.end(delivery.Object(), EndedByEffectiveDelivery, basis, delivery.OccurredAt(), RegistrantReference{})
}

// EndParticipationWithNextHandover 以下一次`已交接`的权威交接结束该对象的参与——控制
// 移入下一段，本段对该对象的责任到此为止。
func (segment ActualFulfillmentSegment) EndParticipationWithNextHandover(
	handover TransportHandover,
) (ActualFulfillmentSegment, error) {
	if !handover.TransfersControl() {
		return ActualFulfillmentSegment{}, ErrSegmentNeedsAControlFact
	}
	basis, formed := handover.ParticipationBasis()
	if !formed {
		return ActualFulfillmentSegment{}, ErrInvalidFulfillmentSegment
	}
	return segment.end(handover.Object(), EndedByNextHandover, basis, handover.JudgedAt(), RegistrantReference{})
}

// EndParticipationWithTermination 以明确控制终止结束参与。依据必备：没有有效控制结束
// 事实时，停止移动、异常案件或计划取消均不结束控制（CONTEXT）——不带依据的终止在
// 构造期就进不来。by 是作出这次终止的操作者，可缺（ADR-0303）：它随终点留痕，不参与
// 这道门的任何判断。
func (segment ActualFulfillmentSegment) EndParticipationWithTermination(
	object CarriedObjectReference,
	basis ParticipationBasisReference,
	at time.Time,
	by RegistrantReference,
) (ActualFulfillmentSegment, error) {
	if !basis.valid() {
		return ActualFulfillmentSegment{}, ErrInvalidFulfillmentSegment
	}
	return segment.end(object, EndedByControlTermination, basis, at, by)
}

func (segment ActualFulfillmentSegment) end(
	object CarriedObjectReference,
	kind ParticipationEndKind,
	basis ParticipationBasisReference,
	at time.Time,
	by RegistrantReference,
) (ActualFulfillmentSegment, error) {
	if !object.valid() || AtRegistryPrecision(at).IsZero() {
		return ActualFulfillmentSegment{}, ErrInvalidFulfillmentSegment
	}
	ended := segment
	ended.participations = append([]FulfillmentParticipation(nil), segment.participations...)
	for index := range ended.participations {
		participation := &ended.participations[index]
		// 只有当前参与（链尾）会被结束：被替代的版本留在历史里，它没有终点也不再表达控制。
		if participation.object != object || participation.superseded {
			continue
		}
		if !participation.Active() {
			// 已结束的参与不重复结束也不改写：更正走新的判断版本，不在这里覆盖。
			return ActualFulfillmentSegment{}, ErrObjectNotParticipating
		}
		if at.Before(participation.enteredAt) {
			return ActualFulfillmentSegment{}, ErrInvalidFulfillmentSegment
		}
		participation.endKind = kind
		participation.endBasis = basis
		participation.endedAt = at.UTC()
		participation.terminatedBy = by
		return ended, nil
	}
	return ActualFulfillmentSegment{}, ErrObjectNotParticipating
}

// CloseSegment 声明段不再接受新对象并结束段。只有全部有效参与关系已经结束才关得上
// ——各对象可以带着不同结果收尾（CONTEXT 生命周期「实际履约段与履约参与关系」一节「各对象可以具有不同结果」），但一个仍在控制中的对象足以
// 让段继续存在。
//
// 同一条规则的时序面：关闭时刻不得早于任何参与的终点。早于它就等于说段在那个对象仍受控时
// 已经结束——与上一句矛盾。同刻允许：最后一个对象交出去的那一刻关段是正当的。
//
// by 是作出关段决定的操作者，可缺（ADR-0303）：它随关闭留痕，不参与上面任何一道判断。
func (segment ActualFulfillmentSegment) CloseSegment(at time.Time, by RegistrantReference) (ActualFulfillmentSegment, error) {
	if !segment.Established() || AtRegistryPrecision(at).IsZero() {
		return ActualFulfillmentSegment{}, ErrInvalidFulfillmentSegment
	}
	if segment.closed {
		return ActualFulfillmentSegment{}, ErrSegmentClosed
	}
	if segment.ActiveParticipations() > 0 {
		return ActualFulfillmentSegment{}, ErrSegmentStillActive
	}
	if segment.closesBeforeAParticipationEnded(at) {
		return ActualFulfillmentSegment{}, ErrInvalidFulfillmentSegment
	}
	closed := segment
	closed.closed = true
	closed.closedAt = at.UTC()
	closed.closedBy = by
	return closed, nil
}

// CloseSegmentByRule 按租户登记的自动关段规则关段：前提与 CloseSegment 同一道，留痕记规则的版次而不是操作者。安静满了多久由登记册
// 上的登记时刻判，段自己不知道，所以不在这里核。
func (segment ActualFulfillmentSegment) CloseSegmentByRule(at time.Time, rule SegmentAutoClosureRule) (ActualFulfillmentSegment, error) {
	if !rule.Enabled() || rule.TenantID() != segment.tenantID {
		return ActualFulfillmentSegment{}, ErrInvalidSegmentAutoClosureRule
	}
	closed, err := segment.CloseSegment(at, RegistrantReference{})
	if err != nil {
		return ActualFulfillmentSegment{}, err
	}
	closed.closedByRule = rule.Version()
	return closed, nil
}

// closesBeforeAParticipationEnded 只比对已结束参与的终点；在场的参与由 ActiveParticipations
// 那一道另判，这里不重复。
func (segment ActualFulfillmentSegment) closesBeforeAParticipationEnded(at time.Time) bool {
	for _, participation := range segment.participations {
		if _, _, endedAt, ended := participation.End(); ended && at.Before(endedAt) {
			return true
		}
	}
	return false
}
