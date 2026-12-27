package application

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/nodeoperations/domain"
	"go.idp.xyz/idp-parcel/internal/nodeoperations/ports"
)

// ErrUnexpectedConsolidationSave 说明集运库交回了封闭集合以外的写入结果。
var ErrUnexpectedConsolidationSave = errors.New("node operations: unexpected consolidation save outcome")

var errStoredConsolidationDigestNotComparable = errors.New("node operations: stored consolidation fact digest is not comparable")

// ErrNoDirectionalBasisRecord 说明移入的调用方没交方向依据记录。这是装配缺陷，不是业务答案：真缺依据是记录里
// 一格的取值，照样落册；没判就交进来，落下去的只能是一条读作`未记录`的新事实，而那一格留给的是它出现之前的旧事实。
var ErrNoDirectionalBasisRecord = errors.New("node operations: add member needs the directional basis judged before the write")

// ConsolidationOutcome 是集运作业请求的应用处理结果。
type ConsolidationOutcome uint8

const (
	ConsolidationOutcomeInvalid ConsolidationOutcome = iota
	UnitOpened
	UnitExisting
	MemberAdded
	MemberAlreadyContained
	MemberElsewhereContained
	ContainmentCycle
	MemberRemoved
	UnitSealedRecorded
	UnitUnsealed
	UnitClosedRecorded
	UnitNotFound
	ConsolidationNotAccepted
	ConsolidationExistingResult
	ConsolidationSourceConflict
	ConsolidationEarlierThanPreceding
)

func (outcome ConsolidationOutcome) String() string {
	switch outcome {
	case UnitOpened:
		return "OPENED"
	case UnitExisting:
		return "EXISTING"
	case MemberAdded:
		return "MEMBER_ADDED"
	case MemberAlreadyContained:
		return "MEMBER_ALREADY_CONTAINED"
	case MemberElsewhereContained:
		return "MEMBER_ELSEWHERE_CONTAINED"
	case ContainmentCycle:
		return "CONTAINMENT_CYCLE"
	case MemberRemoved:
		return "MEMBER_REMOVED"
	case UnitSealedRecorded:
		return "SEALED"
	case UnitUnsealed:
		return "UNSEALED"
	case UnitClosedRecorded:
		return "CLOSED"
	case UnitNotFound:
		return "UNIT_NOT_FOUND"
	case ConsolidationNotAccepted:
		return "NOT_ACCEPTED"
	case ConsolidationExistingResult:
		return "EXISTING_RESULT"
	case ConsolidationSourceConflict:
		return "SOURCE_CONFLICT"
	case ConsolidationEarlierThanPreceding:
		return "EARLIER_THAN_PRECEDING_STEP"
	default:
		return ""
	}
}

// 六个集运口的输入。每口各一个命令类型而不是共用一个带可选字段的大结构：载具只在开启
// 格有意义、成员只在移入/移出两格有意义，压进一个类型后「这一格该不该填」就只剩注释在
// 说，而注释拦不住调用方。
//
// 四个来源格由 domain.WorkFactSource 一次带入，六口共用同一个词——来源身份兼幂等键，
// 缺它即不受理（AT-NO-043 在集运口上无从判定），执行方、证据与业务发生时间是 UC-NO-003
// 结果契约「作业事实已形成」要求保存的那几项。

type OpenUnitCommand struct {
	TenantID domain.TenantID
	Unit     domain.ConsolidationUnitID
	Asset    domain.CarrierAssetReference
	Source   domain.WorkFactSource
	Entry    domain.ManualWorkEntry
}

type AddMemberCommand struct {
	TenantID domain.TenantID
	Unit     domain.ConsolidationUnitID
	Member   domain.HandlingUnitID
	Source   domain.WorkFactSource
	Entry    domain.ManualWorkEntry
}

type RemoveMemberCommand struct {
	TenantID domain.TenantID
	Unit     domain.ConsolidationUnitID
	Member   domain.HandlingUnitID
	Source   domain.WorkFactSource
	Entry    domain.ManualWorkEntry
}

type SealUnitCommand struct {
	TenantID domain.TenantID
	Unit     domain.ConsolidationUnitID
	Seal     domain.SealReference
	Basis    domain.WorkBasisReference
	Source   domain.WorkFactSource
	Entry    domain.ManualWorkEntry
}

type UnsealUnitCommand struct {
	TenantID domain.TenantID
	Unit     domain.ConsolidationUnitID
	Basis    domain.WorkBasisReference
	Source   domain.WorkFactSource
	Entry    domain.ManualWorkEntry
}

type CloseUnitCommand struct {
	TenantID    domain.TenantID
	Unit        domain.ConsolidationUnitID
	Disposition domain.WorkBasisReference
	Source      domain.WorkFactSource
	Entry       domain.ManualWorkEntry
}

type ConsolidationResult struct {
	outcome    ConsolidationOutcome
	unit       *domain.ConsolidationUnit
	elsewhere  domain.ConsolidationUnitID
	lineage    domain.ContainmentLineage
	handoffRef string
	basis      domain.DirectionalBasisRecord
	notBefore  time.Time
}

func (result ConsolidationResult) Outcome() ConsolidationOutcome {
	return result.outcome
}

func (result ConsolidationResult) Unit() (*domain.ConsolidationUnit, bool) {
	return result.unit, result.unit != nil
}

// Elsewhere 只在成员已被别的单元包含时给出——违反单父级的恢复动作是先从那里移出。
func (result ConsolidationResult) Elsewhere() domain.ConsolidationUnitID {
	return result.elsewhere
}

// Lineage 只在答`包含循环`时给出：从目标单元起、逐级直接父级、到成员那一级为止的那一段链路（只有目标自身即成员就是
// 目标本身）。恢复动作是核对是不是装反了，或先把这一段上的某一级从它的直接父级里移出，不是重试——与 Elsewhere 同一条
// 道理：拒绝要带着能据以行动的那件东西（ADR-0029）。
func (result ConsolidationResult) Lineage() domain.ContainmentLineage {
	return result.lineage
}

// NotBefore 只在答`早于前一步`时给出：这一步最早能登成的时刻，即排在它前面那一步的业务发生时间。
func (result ConsolidationResult) NotBefore() time.Time {
	return result.notBefore
}

// HandoffReference 非空说明封装快照已入册但意图还没交出去，重放会重发同一份。
func (result ConsolidationResult) HandoffReference() string {
	return result.handoffRef
}

// DirectionalBasis 交回移入事实所带的方向依据记录：新形成时是与事实同一笔落册的那一份，`已有结果`时是册上
// 原样的那一份，判断时刻也是当时的——本次调用方交进来的那一份不落册、不交回。`已有结果`交回零值时，说的是那条
// 移入事实落册时还不记方向依据（`未记录`），不是依据齐全；其余结果恒为零值。
func (result ConsolidationResult) DirectionalBasis() domain.DirectionalBasisRecord {
	return result.basis
}

// ConsolidateParcelsDeps 是集运编排的全部依赖，缺任一个构造即拒。
type ConsolidateParcelsDeps struct {
	Store       ports.ConsolidationStore
	Facts       ports.ConsolidationFactStore
	Containment ports.ContainmentIndex
	Downstream  ports.SealedSnapshotHandoff
	Clock       ports.Clock
}

// ConsolidateParcelsHandler 是集运各口的编排。调用约定：一笔事务只调一口。要一笔做多步，先经
// ContainmentIndex.LineageForUpdate 取租户锁再推进，或拆成多笔。
//
// 理由是锁序：移入先取租户锁、后取目标单元的行锁，别的口只取那一只单元的行锁（AddMember 头注）。一笔只调一口时，
// 持着行锁的事务不再等第二把锁，不会互等。一笔做多步有两种互等：别的口之后再移入（先从一袋移出、再移入另一袋），
// 成了先持行锁、后取租户锁，与另一笔移入互等；两笔都不含移入、按相反次序推进同两只单元（一笔先封装 U1 再封装 U2，
// 另一笔先封装 U2 再封装 U1），在两只单元的行锁上互等。先取租户锁只有每一笔多步事务都先取时才同时救这两种：多步
// 事务之间由租户锁串成一队，不在行锁上交叉。互等时 PG 判死锁让一方出错回滚，不坏册，但那一笔没形成答案。
type ConsolidateParcelsHandler struct {
	deps ConsolidateParcelsDeps
}

// NewConsolidateParcelsHandler 在构造期拒缺依赖的装配：留到运行期，缺件要到第一次集运作业时才露出来（ADR-0186）。
func NewConsolidateParcelsHandler(deps ConsolidateParcelsDeps) (*ConsolidateParcelsHandler, error) {
	switch {
	case deps.Store == nil:
		return nil, errors.New("node operations: consolidation needs a unit store")
	case deps.Facts == nil:
		return nil, errors.New("node operations: consolidation needs a fact store")
	case deps.Containment == nil:
		return nil, errors.New("node operations: consolidation needs a containment index")
	case deps.Downstream == nil:
		return nil, errors.New("node operations: consolidation needs a sealed snapshot handoff")
	case deps.Clock == nil:
		return nil, errors.New("node operations: consolidation needs a clock")
	}
	return &ConsolidateParcelsHandler{deps: deps}, nil
}

// Open 开启集运单元实例：同 ID 重复开启返原实例（载具复用创建新实例是新 ID 的事）。
func (handler *ConsolidateParcelsHandler) Open(
	ctx context.Context,
	command OpenUnitCommand,
) (ConsolidationResult, error) {
	_, digest, err := domain.CanonicalizeOpenUnitPayload(command.Source, command.Unit, command.Asset)
	if err != nil {
		return ConsolidationResult{}, err
	}
	gate, proceed, err := handler.admit(ctx, command.TenantID, command.Unit, command.Source, command.Entry, digest,
		unversionedConsolidationDigest(domain.OpenUnitAction, command.Source, command.Unit.String(), command.Asset.String()))
	if err != nil {
		return ConsolidationResult{}, err
	}
	if !proceed {
		return gate.result, nil
	}

	unit, err := domain.OpenConsolidationUnit(command.Unit, command.Asset, command.Source)
	if err != nil {
		return handler.rejected(ctx, gate)
	}
	saved, err := handler.deps.Store.Save(ctx, command.TenantID, unit)
	if err != nil {
		return ConsolidationResult{}, fmt.Errorf("record consolidation unit: %w", err)
	}
	switch saved {
	case ports.ConsolidationSaved:
		return handler.recorded(ctx, gate, ports.ConsolidationFactRecord{
			Action: domain.OpenUnitAction,
			Unit:   command.Unit,
		}, ConsolidationResult{outcome: UnitOpened, unit: unit})
	case ports.ConsolidationAlreadyRecorded:
		// 别的来源先开了同一个实例：这不是来源冲突（两次报的不是同一件事），本次没有
		// 作业发生，因此不留来源事实——重放照样读到同一个已有实例。
		existing, found, err := handler.deps.Store.FindByID(ctx, command.TenantID, command.Unit)
		if err != nil {
			return ConsolidationResult{}, fmt.Errorf("read back consolidation unit: %w", err)
		}
		if !found {
			return ConsolidationResult{}, errors.New("node operations: consolidation unit already recorded but not readable")
		}
		return ConsolidationResult{outcome: UnitExisting, unit: existing}, nil
	default:
		return ConsolidationResult{}, fmt.Errorf("%w: %d", ErrUnexpectedConsolidationSave, saved)
	}
}

// AddMember 把实物移入单元：先跨单元核对两条包含不变量——「全部包含链无循环」：成员是目标自身或目标的某一级祖先
// 即答`包含循环`带那一段链路（恢复动作是核对是否装反、或先把链上某一级移出）；「同一时点最多一个直接物理父级」：
// 已在本单元是幂等重放、在别的未关闭单元里是业务负向带对方标识（恢复动作是先从那里移出，不是重试）。环先于单父级：
// 一只已在别的袋里的袋被装进自己或装进它装着的袋，答「先从那里移出」会把人引去做一件做完仍成环的事，而恢复动作
// 正是结果格要分的东西（ADR-0029）。两条都是跨单元的结构事实，排在单元三相之前；封装/关闭态由领域拦。
//
// 两把锁，次序固定：先 LineageForUpdate 取租户锁读祖先链，再 FindByIDForUpdate 取目标单元的行锁读单元。租户锁让读链
// 与落成员之间插不进另一笔移入：两袋互装各自看到对方还是根时双双放行，提交后就是一个环。行锁让单元那一读与 Update
// 之间插不进别的口对这只单元的推进：Update 按读到的单元整行改写，旧读数会盖掉别人的推进、把别人删掉的边写回。
// 租户锁在前，是为了在租户队里排着的移入不占着单元行：移出、封装、开封、关闭只取单元行锁，不陪着这一队等。
//
// 集运各口的锁序只有这一条：别的口只取单元行锁、从不取租户锁，所以没有互等。一笔移入也只锁一只单元的行——
// 成员本身是单元（袋套袋）时它的单元行不读不写，它那一侧的边在容纳索引里按成员键记。调用方一笔事务只调一口，
// 约定与理由在 ConsolidateParcelsHandler 头注。
//
// basis 是调用方在写事务之前判好的方向依据记录（DirectionalBasisJudge），只在形成新的移入事实时与事实同一笔
// 落册。它不挡事实：缺依据、读不动都照常 MEMBER_ADDED——UC-NO-003「已经发生的错误分拣保留为事实并形成偏离，
// 不回写为未发生」，偏离的判断归 network-routing，异常归 visibility-exception。
func (handler *ConsolidateParcelsHandler) AddMember(
	ctx context.Context,
	command AddMemberCommand,
	basis domain.DirectionalBasisRecord,
) (ConsolidationResult, error) {
	if !basis.Recorded() {
		return ConsolidationResult{}, ErrNoDirectionalBasisRecord
	}
	_, digest, err := domain.CanonicalizeAddMemberPayload(command.Source, command.Unit, command.Member)
	if err != nil {
		return ConsolidationResult{}, err
	}
	gate, proceed, err := handler.admit(ctx, command.TenantID, command.Unit, command.Source, command.Entry, digest,
		unversionedConsolidationDigest(domain.AddMemberAction, command.Source, command.Unit.String(), command.Member.String()))
	if err != nil {
		return ConsolidationResult{}, err
	}
	if !proceed {
		return gate.result, nil
	}

	lineage, err := handler.deps.Containment.LineageForUpdate(ctx, command.TenantID, command.Unit)
	if err != nil {
		return ConsolidationResult{}, fmt.Errorf("look up containment lineage: %w", err)
	}

	unit, found, err := handler.deps.Store.FindByIDForUpdate(ctx, command.TenantID, command.Unit)
	if err != nil {
		return ConsolidationResult{}, fmt.Errorf("look up consolidation unit: %w", err)
	}
	if !found {
		return ConsolidationResult{outcome: UnitNotFound}, nil
	}

	if segment, closes := lineage.ClosesCycle(command.Member); closes {
		return ConsolidationResult{outcome: ContainmentCycle, unit: unit, lineage: segment}, nil
	}
	parent, contained, err := handler.deps.Containment.CurrentParent(ctx, command.TenantID, command.Member)
	if err != nil {
		return ConsolidationResult{}, fmt.Errorf("look up current parent: %w", err)
	}
	if contained {
		if parent == command.Unit {
			return ConsolidationResult{outcome: MemberAlreadyContained, unit: unit}, nil
		}
		return ConsolidationResult{outcome: MemberElsewhereContained, elsewhere: parent}, nil
	}

	if err := unit.AddMember(command.Member); err != nil {
		return handler.rejected(ctx, gate)
	}
	if result, early, err := handler.earlierThanPreceding(ctx, gate, command.Unit, command.Member); err != nil || early {
		return result, err
	}
	if err := handler.deps.Store.Update(ctx, command.TenantID, unit); err != nil {
		return ConsolidationResult{}, fmt.Errorf("update consolidation unit: %w", err)
	}
	return handler.recorded(ctx, gate, ports.ConsolidationFactRecord{
		Action:           domain.AddMemberAction,
		Unit:             command.Unit,
		Member:           command.Member,
		DirectionalBasis: basis,
	}, ConsolidationResult{outcome: MemberAdded, unit: unit, basis: basis})
}

// RemoveMember 把实物移出单元（开放态，领域拦）。
func (handler *ConsolidateParcelsHandler) RemoveMember(
	ctx context.Context,
	command RemoveMemberCommand,
) (ConsolidationResult, error) {
	_, digest, err := domain.CanonicalizeRemoveMemberPayload(command.Source, command.Unit, command.Member)
	if err != nil {
		return ConsolidationResult{}, err
	}
	gate, proceed, err := handler.admit(ctx, command.TenantID, command.Unit, command.Source, command.Entry, digest,
		unversionedConsolidationDigest(domain.RemoveMemberAction, command.Source, command.Unit.String(), command.Member.String()))
	if err != nil {
		return ConsolidationResult{}, err
	}
	if !proceed {
		return gate.result, nil
	}

	unit, found, err := handler.deps.Store.FindByIDForUpdate(ctx, command.TenantID, command.Unit)
	if err != nil {
		return ConsolidationResult{}, fmt.Errorf("look up consolidation unit: %w", err)
	}
	if !found {
		return ConsolidationResult{outcome: UnitNotFound}, nil
	}
	if err := unit.RemoveMember(command.Member); err != nil {
		return handler.rejected(ctx, gate)
	}
	if result, early, err := handler.earlierThanPreceding(ctx, gate, command.Unit, command.Member); err != nil || early {
		return result, err
	}
	if err := handler.deps.Store.Update(ctx, command.TenantID, unit); err != nil {
		return ConsolidationResult{}, fmt.Errorf("update consolidation unit: %w", err)
	}
	return handler.recorded(ctx, gate, ports.ConsolidationFactRecord{
		Action: domain.RemoveMemberAction,
		Unit:   command.Unit,
		Member: command.Member,
	}, ConsolidationResult{outcome: MemberRemoved, unit: unit})
}

// Seal 封装并交快照意图：冻结当时成员、封签与依据（领域把门空单元与重复封装）；
// 快照随意图交装载与交接消费，失败不翻封装留续办。封装时刻由来源自带的业务时间
// 决定，不再取处理时的系统时钟。
func (handler *ConsolidateParcelsHandler) Seal(
	ctx context.Context,
	command SealUnitCommand,
) (ConsolidationResult, error) {
	_, digest, err := domain.CanonicalizeSealUnitPayload(command.Source, command.Unit, command.Seal, command.Basis)
	if err != nil {
		return ConsolidationResult{}, err
	}
	gate, proceed, err := handler.admit(ctx, command.TenantID, command.Unit, command.Source, command.Entry, digest,
		unversionedConsolidationDigest(domain.SealUnitAction, command.Source, command.Unit.String(), command.Seal.String(), command.Basis.String()))
	if err != nil {
		return ConsolidationResult{}, err
	}
	if !proceed {
		return gate.result, nil
	}

	unit, found, err := handler.deps.Store.FindByIDForUpdate(ctx, command.TenantID, command.Unit)
	if err != nil {
		return ConsolidationResult{}, fmt.Errorf("look up consolidation unit: %w", err)
	}
	if !found {
		return ConsolidationResult{outcome: UnitNotFound}, nil
	}
	if err := unit.Seal(command.Seal, command.Basis, command.Source); err != nil {
		return handler.rejected(ctx, gate)
	}
	if result, early, err := handler.earlierThanPreceding(ctx, gate, command.Unit, domain.HandlingUnitID{}); err != nil || early {
		return result, err
	}
	if err := handler.deps.Store.Update(ctx, command.TenantID, unit); err != nil {
		return ConsolidationResult{}, fmt.Errorf("update consolidation unit: %w", err)
	}
	result := ConsolidationResult{outcome: UnitSealedRecorded, unit: unit}
	snapshots := unit.Snapshots()
	result.handoffRef = handler.handOffSnapshot(ctx, command.TenantID, command.Unit, snapshots[len(snapshots)-1])
	return handler.recorded(ctx, gate, ports.ConsolidationFactRecord{
		Action: domain.SealUnitAction,
		Unit:   command.Unit,
		Seal:   command.Seal,
	}, result)
}

// Unseal 受控开封（历史快照原样保留，领域拦未封装）。CONTEXT 要求节点保存开封的授权
// 来源、执行人与时间——它们落在来源事实登记上，不改写任何历史快照。
func (handler *ConsolidateParcelsHandler) Unseal(
	ctx context.Context,
	command UnsealUnitCommand,
) (ConsolidationResult, error) {
	_, digest, err := domain.CanonicalizeUnsealUnitPayload(command.Source, command.Unit, command.Basis)
	if err != nil {
		return ConsolidationResult{}, err
	}
	gate, proceed, err := handler.admit(ctx, command.TenantID, command.Unit, command.Source, command.Entry, digest,
		unversionedConsolidationDigest(domain.UnsealUnitAction, command.Source, command.Unit.String(), command.Basis.String()))
	if err != nil {
		return ConsolidationResult{}, err
	}
	if !proceed {
		return gate.result, nil
	}

	unit, found, err := handler.deps.Store.FindByIDForUpdate(ctx, command.TenantID, command.Unit)
	if err != nil {
		return ConsolidationResult{}, fmt.Errorf("look up consolidation unit: %w", err)
	}
	if !found {
		return ConsolidationResult{outcome: UnitNotFound}, nil
	}
	if err := unit.Unseal(command.Basis, command.Source.OccurredAt()); err != nil {
		return handler.rejected(ctx, gate)
	}
	if result, early, err := handler.earlierThanPreceding(ctx, gate, command.Unit, domain.HandlingUnitID{}); err != nil || early {
		return result, err
	}
	if err := handler.deps.Store.Update(ctx, command.TenantID, unit); err != nil {
		return ConsolidationResult{}, fmt.Errorf("update consolidation unit: %w", err)
	}
	return handler.recorded(ctx, gate, ports.ConsolidationFactRecord{
		Action: domain.UnsealUnitAction,
		Unit:   command.Unit,
	}, ConsolidationResult{outcome: UnitUnsealed, unit: unit})
}

// Close 永久终局关闭（成员未清空且无处置转移依据由领域拦；已关闭重复关闭按领域
// 错误未受理——终局不重演）。
func (handler *ConsolidateParcelsHandler) Close(
	ctx context.Context,
	command CloseUnitCommand,
) (ConsolidationResult, error) {
	_, digest, err := domain.CanonicalizeCloseUnitPayload(command.Source, command.Unit, command.Disposition)
	if err != nil {
		return ConsolidationResult{}, err
	}
	gate, proceed, err := handler.admit(ctx, command.TenantID, command.Unit, command.Source, command.Entry, digest,
		unversionedConsolidationDigest(domain.CloseUnitAction, command.Source, command.Unit.String(), command.Disposition.String()))
	if err != nil {
		return ConsolidationResult{}, err
	}
	if !proceed {
		return gate.result, nil
	}

	unit, found, err := handler.deps.Store.FindByIDForUpdate(ctx, command.TenantID, command.Unit)
	if err != nil {
		return ConsolidationResult{}, fmt.Errorf("look up consolidation unit: %w", err)
	}
	if !found {
		return ConsolidationResult{outcome: UnitNotFound}, nil
	}
	if err := unit.Close(command.Disposition, command.Source.OccurredAt()); err != nil {
		return handler.rejected(ctx, gate)
	}
	if result, early, err := handler.earlierThanPreceding(ctx, gate, command.Unit, domain.HandlingUnitID{}); err != nil || early {
		return result, err
	}
	if err := handler.deps.Store.Update(ctx, command.TenantID, unit); err != nil {
		return ConsolidationResult{}, fmt.Errorf("update consolidation unit: %w", err)
	}
	return handler.recorded(ctx, gate, ports.ConsolidationFactRecord{
		Action: domain.CloseUnitAction,
		Unit:   command.Unit,
	}, ConsolidationResult{outcome: UnitClosedRecorded, unit: unit})
}

// admissionGate 带着一次受理判断的全部上下文，好让四条出口（放行、已有结果、冲突、
// 未受理复查）共用同一份来源身份与内容指纹，不各自重算一遍。
type admissionGate struct {
	tenant      domain.TenantID
	key         ports.ConsolidationFactKey
	digest      string
	unversioned string
	source      domain.WorkFactSource
	entry       domain.ManualWorkEntry
	result      ConsolidationResult
}

// admit 是六口共用的受理闸：先要求来源表达完整，再按来源身份分流。
//
// 三条出口对应 AT-NO-043 的两向加一条不受理：同一来源身份携带同一内容是重放，答已有
// 结果；同一身份携带不同内容是冲突，两份都保留、什么都不改；来源身份缺席即不受理——
// 不给业务时间兜底填系统时钟，那正是 ADR-0023 禁止的服务端代铸。手工登记的发生时间还不得晚于此刻：照单据录的是已经做完的事。
//
// 登记读不动与已存摘要形状认不出交回 error，不答一格：本方册坏了就是没形成答案（ADR-0022），答 2xx 的格设备会
// 出队，这一次作业在服务端从此没有记录（ADR-0186 决定三的同形）。下面几处本方册读写同此。
func (handler *ConsolidateParcelsHandler) admit(
	ctx context.Context,
	tenant domain.TenantID,
	unit domain.ConsolidationUnitID,
	source domain.WorkFactSource,
	entry domain.ManualWorkEntry,
	digest string,
	unversioned string,
) (admissionGate, bool, error) {
	gate := admissionGate{tenant: tenant, digest: digest, unversioned: unversioned, source: source, entry: entry}
	if strings.TrimSpace(tenant.String()) == "" ||
		strings.TrimSpace(unit.String()) == "" ||
		!isSourceExpressed(source) ||
		entry.Present() && source.OccurredAt().After(handler.deps.Clock.Now()) {
		gate.result = ConsolidationResult{outcome: ConsolidationNotAccepted}
		return gate, false, nil
	}
	gate.key = ports.ConsolidationFactKey{TenantID: tenant, SourceID: source.SourceID()}

	existing, found, err := handler.deps.Facts.FindByKey(ctx, gate.key)
	if err != nil {
		return gate, false, fmt.Errorf("look up consolidation fact: %w", err)
	}
	if !found {
		return gate, true, nil
	}
	switch domain.CompareStoredDigest(existing.ContentDigest, digest, unversioned) {
	case domain.SamePayload:
		gate.result, err = handler.existingResult(ctx, existing)
		return gate, false, err
	case domain.DifferentPayload:
		gate.result = ConsolidationResult{outcome: ConsolidationSourceConflict}
		return gate, false, nil
	default:
		return gate, false, errStoredConsolidationDigestNotComparable
	}
}

// earlierThanPreceding 判手工登记的一步是不是登得比排在它前面的那一步还早。成员在哪只单元里是按业务发生时间读的
// （ports.ConsolidationMembershipAtView）：取出登得比装进早，那件货按时点读就一直留在原来那只单元里，再装进别处便同时在两只里。
// 照单据录的人可以改对时间再登，所以不收；设备上报与批量导入传来的是现场已经发生的事，时钟略有快慢，不据此拒掉。
func (handler *ConsolidateParcelsHandler) earlierThanPreceding(
	ctx context.Context,
	gate admissionGate,
	unit domain.ConsolidationUnitID,
	member domain.HandlingUnitID,
) (ConsolidationResult, bool, error) {
	if !gate.entry.Present() {
		return ConsolidationResult{}, false, nil
	}
	at, found, err := handler.deps.Facts.PrecedingStepAt(ctx, gate.tenant, unit, member)
	if err != nil {
		return ConsolidationResult{}, false, fmt.Errorf("look up the preceding consolidation step: %w", err)
	}
	if !found || !gate.source.OccurredAt().Before(at) {
		return ConsolidationResult{}, false, nil
	}
	return ConsolidationResult{outcome: ConsolidationEarlierThanPreceding, notBefore: at}, true, nil
}

// recorded 在作业真的发生之后留下来源事实。并发下同一来源身份的另一半先提交时，读回它：同一内容按已有结果作答，
// 另一份内容答来源冲突。答来源冲突时本次单元那一步（Store.Update）已在同一事务里写下，要不要撤由开事务的一方定：在线手工登记
// 整笔退回，批量导入照旧提交（票 no-consolidation-fact-provenance/02）——单元行锁让输家那一步落在赢家之后、不盖掉赢家。
func (handler *ConsolidateParcelsHandler) recorded(
	ctx context.Context,
	gate admissionGate,
	record ports.ConsolidationFactRecord,
	result ConsolidationResult,
) (ConsolidationResult, error) {
	record.Key = gate.key
	record.ContentDigest = gate.digest
	record.PerformedBy = gate.source.PerformedBy()
	record.Evidence = gate.source.Evidence()
	record.OccurredAt = gate.source.OccurredAt()
	record.Entry = gate.entry
	record.RecordedAt = handler.deps.Clock.Now()

	saved, err := handler.deps.Facts.Save(ctx, record)
	if err != nil {
		return ConsolidationResult{}, fmt.Errorf("record consolidation fact: %w", err)
	}
	if saved == ports.ConsolidationFactAlreadyRecorded {
		// 交回的方向依据记录得是先到那一份落在册上的，不是本次刚判的：读回赢家再答。赢家是同一来源的另一份内容时，
		// 答来源冲突而不是已有结果——与受理闸同一条代数。
		winner, found, err := handler.deps.Facts.FindByKey(ctx, gate.key)
		if err != nil {
			return ConsolidationResult{}, fmt.Errorf("read back consolidation fact winner: %w", err)
		}
		if !found {
			return ConsolidationResult{}, errors.New("node operations: consolidation fact already recorded but not readable")
		}
		switch domain.CompareStoredDigest(winner.ContentDigest, gate.digest, gate.unversioned) {
		case domain.SamePayload:
			return handler.existingResult(ctx, winner)
		case domain.DifferentPayload:
			return ConsolidationResult{outcome: ConsolidationSourceConflict}, nil
		default:
			return ConsolidationResult{}, errStoredConsolidationDigestNotComparable
		}
	}
	return result, nil
}

// rejected 复查登记再答未受理。领域拒绝有两种来路：这一步在当前三相下本就做不得，
// 或者同一来源身份的前一次已经把它做完了（重放跑赢了 admit 那次读）。后者的真话是
// 「已有结果」——两者都答未受理会让现场按三相去找一处并不存在的状态错。复查读不动时分不出这两种来路，
// 因此交回 error 而不是先答未受理。
func (handler *ConsolidateParcelsHandler) rejected(
	ctx context.Context,
	gate admissionGate,
) (ConsolidationResult, error) {
	existing, found, err := handler.deps.Facts.FindByKey(ctx, gate.key)
	if err != nil {
		return ConsolidationResult{}, fmt.Errorf("recheck consolidation fact: %w", err)
	}
	if found &&
		domain.CompareStoredDigest(existing.ContentDigest, gate.digest, gate.unversioned) == domain.SamePayload {
		return handler.existingResult(ctx, existing)
	}
	return ConsolidationResult{outcome: ConsolidationNotAccepted}, nil
}

// existingResult 按已有来源事实作答：结果格是`已有结果`，单元照当前状态读回，方向依据记录照册上原样交回。
func (handler *ConsolidateParcelsHandler) existingResult(
	ctx context.Context,
	existing ports.ConsolidationFactRecord,
) (ConsolidationResult, error) {
	unit, found, err := handler.deps.Store.FindByID(ctx, existing.Key.TenantID, existing.Unit)
	if err != nil {
		return ConsolidationResult{}, fmt.Errorf("read back consolidation unit: %w", err)
	}
	result := ConsolidationResult{outcome: ConsolidationExistingResult, basis: existing.DirectionalBasis}
	if found {
		result.unit = unit
	}
	return result, nil
}

// isSourceExpressed 判来源四格是否齐备。领域构造器已经守着同一条，这里再判一次是为了
// 让零值 WorkFactSource（调用方压根没填）在触及领域之前就落进`未受理`。
func isSourceExpressed(source domain.WorkFactSource) bool {
	return strings.TrimSpace(source.SourceID()) != "" &&
		strings.TrimSpace(source.PerformedBy().String()) != "" &&
		strings.TrimSpace(source.Evidence().String()) != "" &&
		!source.OccurredAt().IsZero()
}

// handOffSnapshot 交封装快照意图。失败不翻封装，留续办引用重发同一份。
func (handler *ConsolidateParcelsHandler) handOffSnapshot(
	ctx context.Context,
	tenant domain.TenantID,
	id domain.ConsolidationUnitID,
	snapshot domain.SealedSnapshot,
) string {
	if err := handler.deps.Downstream.HandOffSnapshot(ctx, ports.SealedSnapshotHandoffIntent{
		TenantID: tenant,
		Unit:     id,
		Snapshot: snapshot,
	}); err == nil {
		return ""
	}
	return "CONT-SNAPSHOT/" + id.String() + "/" + snapshot.Seal().String()
}
