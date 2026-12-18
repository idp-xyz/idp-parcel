package application

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// 本文件是人工登记的预期成本（domain.SupplierCostAdjustment）的登记与撤下，以及把它接进账单逐行匹配的那一处。
//
// 登记不发起评价、不动账单：它只把「有一笔要付给这家供应商的钱」记成一份可以被账单行点名的预期成本。
// 账单接收编排经 MatchableExpectedCosts 取预期成本——评价形成的与人登的在那里并成一问，之后的匹配、审核、应付都不知道
// 它是哪一种来源。
//
// 本编排不持 Transactor：登记与撤下各一笔，事务由组合根的壳开。

// SupplierCostAdjustmentOutcome 是登记与撤下的结果代数，按调用方的恢复动作分格。
type SupplierCostAdjustmentOutcome uint8

const (
	SupplierCostAdjustmentOutcomeInvalid SupplierCostAdjustmentOutcome = iota
	// SupplierCostAdjustmentRegistered：登下了。
	SupplierCostAdjustmentRegistered
	// SupplierCostAdjustmentAlreadyRegistered：同一标识同一份内容已经登过，原样读回。
	SupplierCostAdjustmentAlreadyRegistered
	// SupplierCostAdjustmentConflict：同一标识已经登过另一份内容。不覆盖：改内容要先撤下、另起标识再登。
	SupplierCostAdjustmentConflict
	// SupplierCostAdjustmentNotAccepted：输入立不起来，Refusal() 说哪一格。
	SupplierCostAdjustmentNotAccepted
	// SupplierCostAdjustmentWithdrawnNow：撤下了。
	SupplierCostAdjustmentWithdrawnNow
	// SupplierCostAdjustmentAlreadyWithdrawn：已经撤过，原样读回。
	SupplierCostAdjustmentAlreadyWithdrawn
	// SupplierCostAdjustmentNotFound：没有这笔调整成本。
	SupplierCostAdjustmentNotFound
	// SupplierCostAdjustmentPayableFormed：已经有审核应付依着它，撤不了——要减这笔钱走供应商费用贷项。
	SupplierCostAdjustmentPayableFormed
)

func (outcome SupplierCostAdjustmentOutcome) String() string {
	switch outcome {
	case SupplierCostAdjustmentRegistered:
		return "ADJUSTMENT_REGISTERED"
	case SupplierCostAdjustmentAlreadyRegistered:
		return "ALREADY_REGISTERED"
	case SupplierCostAdjustmentConflict:
		return "CONTENT_CONFLICT"
	case SupplierCostAdjustmentNotAccepted:
		return "INPUT_NOT_ACCEPTED"
	case SupplierCostAdjustmentWithdrawnNow:
		return "ADJUSTMENT_WITHDRAWN"
	case SupplierCostAdjustmentAlreadyWithdrawn:
		return "ALREADY_WITHDRAWN"
	case SupplierCostAdjustmentNotFound:
		return "ADJUSTMENT_NOT_FOUND"
	case SupplierCostAdjustmentPayableFormed:
		return "PAYABLE_ALREADY_FORMED"
	default:
		return ""
	}
}

// SupplierCostAdjustmentResult 交回落在哪一格、那笔调整成本此刻的样子（在场时）与未受理的原因。
type SupplierCostAdjustmentResult struct {
	outcome    SupplierCostAdjustmentOutcome
	adjustment domain.SupplierCostAdjustment
	present    bool
	refusal    string
}

func (result SupplierCostAdjustmentResult) Outcome() SupplierCostAdjustmentOutcome {
	return result.outcome
}

// Adjustment 在`未受理`与`没有这笔调整成本`缺席。
func (result SupplierCostAdjustmentResult) Adjustment() (domain.SupplierCostAdjustment, bool) {
	return result.adjustment, result.present
}

// Refusal 只在`未受理`时非空。
func (result SupplierCostAdjustmentResult) Refusal() string { return result.refusal }

// RegisterSupplierCostAdjustmentCommand 是登记的输入，词都是登记的人给的原样。Adjustment 是他给这笔调整起的标识（不带
// 前缀），同一标识同内容再投交回原来那一笔；EnteredBy 是认证出的操作者。指了 Declaration 就不给 Parcels：落在哪几件由那一批的
// 成员定，两处各说一遍会说岔。
type RegisterSupplierCostAdjustmentCommand struct {
	TenantID    domain.TenantID
	Adjustment  string
	Supplier    string
	Parcels     []string
	Declaration string
	IncurredAt  time.Time
	FeeItem     string
	Kind        string
	Basis       string
	Currency    string
	AmountMinor int64
	Original    string
	EnteredBy   string
}

// WithdrawSupplierCostAdjustmentCommand 指名一笔调整成本并说为什么撤。
type WithdrawSupplierCostAdjustmentCommand struct {
	TenantID    domain.TenantID
	Adjustment  string
	Reason      string
	WithdrawnBy string
}

type SupplierCostAdjustmentDeps struct {
	Adjustments ports.SupplierCostAdjustmentStore
	// FeeItems 是费用项目目录：一笔调整记在哪个费用项目上，那个编码要在目录里。
	FeeItems ports.FeeItemCatalogue
	Clock    ports.Clock
}

type SupplierCostAdjustmentHandler struct {
	deps         SupplierCostAdjustmentDeps
	direct       DirectOperatingNotifier
	declarations ports.DeclaredParcelsView
}

func NewSupplierCostAdjustmentHandler(deps SupplierCostAdjustmentDeps) (*SupplierCostAdjustmentHandler, error) {
	if deps.Adjustments == nil || deps.FeeItems == nil || deps.Clock == nil {
		return nil, errors.New("settlement accounting: supplier cost adjustments need a store, the fee item catalogue and a clock")
	}
	return &SupplierCostAdjustmentHandler{deps: deps}, nil
}

// WithDeclarations 装上按报关批次取成员的读口。不装就登不了指着报关批次的那两种，答未受理。
func (handler *SupplierCostAdjustmentHandler) WithDeclarations(declarations ports.DeclaredParcelsView) {
	handler.declarations = declarations
}

// NoticeDirectOperating 装上按件直接成本的通知：登下或撤下之后，它落在的那几件要重选一次料。
func (handler *SupplierCostAdjustmentHandler) NoticeDirectOperating(notifier DirectOperatingNotifier) {
	handler.direct = notifier
}

// Register 登一笔：指了报关批次的先取成员 → 受理（领域构造门）→ 按标识分重放与冲突 → 落库 → 通知那几件重选料。
func (handler *SupplierCostAdjustmentHandler) Register(ctx context.Context, command RegisterSupplierCostAdjustmentCommand) (SupplierCostAdjustmentResult, error) {
	refusal, err := handler.parcelsOfDeclaration(ctx, &command)
	if err != nil {
		return SupplierCostAdjustmentResult{}, fmt.Errorf("register supplier cost adjustment: %w", err)
	}
	if refusal != "" {
		return SupplierCostAdjustmentResult{outcome: SupplierCostAdjustmentNotAccepted, refusal: refusal}, nil
	}
	adjustment, err := supplierCostAdjustmentFrom(command, handler.deps.Clock)
	if err != nil {
		return SupplierCostAdjustmentResult{outcome: SupplierCostAdjustmentNotAccepted, refusal: err.Error()}, nil
	}
	existing, found, err := handler.deps.Adjustments.FindSupplierCostAdjustment(ctx, command.TenantID, adjustment.Version())
	if err != nil {
		return SupplierCostAdjustmentResult{}, fmt.Errorf("register supplier cost adjustment: %w", err)
	}
	if found {
		return replayedAdjustment(existing, adjustment), nil
	}
	if err := requireCatalogued(ctx, handler.deps.FeeItems, command.TenantID, adjustment.FeeItem()); err != nil {
		var missing *FeeItemNotCataloguedError
		if errors.As(err, &missing) {
			return SupplierCostAdjustmentResult{outcome: SupplierCostAdjustmentNotAccepted, refusal: missing.Error()}, nil
		}
		return SupplierCostAdjustmentResult{}, fmt.Errorf("register supplier cost adjustment: %w", err)
	}
	if refusal, err = handler.customsFeeStanding(ctx, command.TenantID, adjustment); err != nil {
		return SupplierCostAdjustmentResult{}, fmt.Errorf("register supplier cost adjustment: %w", err)
	}
	if refusal != "" {
		return SupplierCostAdjustmentResult{outcome: SupplierCostAdjustmentNotAccepted, refusal: refusal}, nil
	}
	inserted, err := handler.deps.Adjustments.InsertSupplierCostAdjustment(ctx, command.TenantID, adjustment)
	if err != nil {
		return SupplierCostAdjustmentResult{}, fmt.Errorf("register supplier cost adjustment: %w", err)
	}
	if !inserted {
		// 并发的另一笔先落了：读回赢家按内容分重放与冲突。
		winner, found, err := handler.deps.Adjustments.FindSupplierCostAdjustment(ctx, command.TenantID, adjustment.Version())
		if err != nil || !found {
			return SupplierCostAdjustmentResult{}, fmt.Errorf("register supplier cost adjustment: the winning registration could not be read back: %v", err)
		}
		return replayedAdjustment(winner, adjustment), nil
	}
	if err := handler.notice(ctx, command.TenantID, adjustment.Parcels()); err != nil {
		return SupplierCostAdjustmentResult{}, err
	}
	return SupplierCostAdjustmentResult{outcome: SupplierCostAdjustmentRegistered, adjustment: adjustment, present: true}, nil
}

// Withdraw 撤下一笔调整成本。已经有审核应付依着它的不撤：那笔应付就没有成本撑着了。先锁住这一笔再查应付，正在凭它
// 通过审核的那一笔事务也拿同一把锁，所以这里查的时候它要么已经提交、要么还没开始。
func (handler *SupplierCostAdjustmentHandler) Withdraw(ctx context.Context, command WithdrawSupplierCostAdjustmentCommand) (SupplierCostAdjustmentResult, error) {
	version, err := adjustmentVersionOf(command.Adjustment)
	if err != nil {
		return SupplierCostAdjustmentResult{outcome: SupplierCostAdjustmentNotAccepted, refusal: err.Error()}, nil
	}
	current, found, err := handler.deps.Adjustments.LockSupplierCostAdjustment(ctx, command.TenantID, version)
	if err != nil {
		return SupplierCostAdjustmentResult{}, fmt.Errorf("withdraw supplier cost adjustment: %w", err)
	}
	if !found {
		return SupplierCostAdjustmentResult{outcome: SupplierCostAdjustmentNotFound}, nil
	}
	withdrawn, err := current.Withdraw(command.Reason, command.WithdrawnBy, handler.deps.Clock.Now())
	if errors.Is(err, domain.ErrSupplierCostAdjustmentWithdrawn) {
		return SupplierCostAdjustmentResult{outcome: SupplierCostAdjustmentAlreadyWithdrawn, adjustment: current, present: true}, nil
	}
	if err != nil {
		return SupplierCostAdjustmentResult{outcome: SupplierCostAdjustmentNotAccepted, refusal: err.Error()}, nil
	}
	relied, err := handler.deps.Adjustments.HasPayableOnSupplierCostAdjustment(ctx, command.TenantID, version)
	if err != nil {
		return SupplierCostAdjustmentResult{}, fmt.Errorf("withdraw supplier cost adjustment: %w", err)
	}
	if relied {
		return SupplierCostAdjustmentResult{outcome: SupplierCostAdjustmentPayableFormed, adjustment: current, present: true}, nil
	}
	saved, err := handler.deps.Adjustments.WithdrawSupplierCostAdjustment(ctx, command.TenantID, withdrawn)
	if err != nil {
		return SupplierCostAdjustmentResult{}, fmt.Errorf("withdraw supplier cost adjustment: %w", err)
	}
	if saved != ports.SupplierCostAdjustmentWithdrawn {
		// 读回之后别人先撤了，或应付恰在这中间形成：按库里此刻的样子再答一次。
		latest, found, err := handler.deps.Adjustments.FindSupplierCostAdjustment(ctx, command.TenantID, version)
		if err != nil || !found {
			return SupplierCostAdjustmentResult{}, fmt.Errorf("withdraw supplier cost adjustment: the adjustment could not be read back: %v", err)
		}
		if _, already := latest.Withdrawal(); already {
			return SupplierCostAdjustmentResult{outcome: SupplierCostAdjustmentAlreadyWithdrawn, adjustment: latest, present: true}, nil
		}
		return SupplierCostAdjustmentResult{outcome: SupplierCostAdjustmentPayableFormed, adjustment: latest, present: true}, nil
	}
	if err := handler.notice(ctx, command.TenantID, withdrawn.Parcels()); err != nil {
		return SupplierCostAdjustmentResult{}, err
	}
	return SupplierCostAdjustmentResult{outcome: SupplierCostAdjustmentWithdrawnNow, adjustment: withdrawn, present: true}, nil
}

// parcelsOfDeclaration 把指着报关批次的那一笔落到那一批的成员上，答不受理的原因；没指批次就什么也不做。
func (handler *SupplierCostAdjustmentHandler) parcelsOfDeclaration(ctx context.Context, command *RegisterSupplierCostAdjustmentCommand) (string, error) {
	command.Declaration = strings.TrimSpace(command.Declaration)
	if command.Declaration == "" {
		return "", nil
	}
	if len(command.Parcels) > 0 {
		return "指了报关批次就不再列包裹：落在那一批的每一件上。", nil
	}
	if handler.declarations == nil {
		return "这里还取不到报关批次的包裹，登不了指着报关批次的费用。", nil
	}
	declared, found, err := handler.declarations.DeclaredParcels(ctx, command.TenantID, command.Declaration)
	if err != nil {
		return "", err
	}
	if !found {
		return "没有这个报关批次。", nil
	}
	command.Parcels = declared
	return "", nil
}

// customsFeeStanding 一个报关批次只有一笔报关费：已经按协议算出，或已经登过一笔，都不再登。反过来先登了一笔、协议补上之后系统又算出
// 来的，按件毛利认人登的那一笔（选料那一处办），这里不管。
func (handler *SupplierCostAdjustmentHandler) customsFeeStanding(
	ctx context.Context, tenant domain.TenantID, adjustment domain.SupplierCostAdjustment,
) (string, error) {
	if adjustment.Kind() != domain.CustomsFeeCost {
		return "", nil
	}
	standing, err := handler.deps.Adjustments.StandingCustomsFee(ctx, tenant, adjustment.Declaration())
	if err != nil {
		return "", err
	}
	if standing.Evaluated {
		return "这一批的报关费已按报关行的协议自动算出，不用再登。另外的查验、仓储费按「服务费」登。", nil
	}
	if standing.Manual != "" {
		return "这一批已经登过报关费（" + standing.Manual + "）。登错了先撤下那一笔；另外的查验、仓储费按「服务费」登。", nil
	}
	return "", nil
}

func (handler *SupplierCostAdjustmentHandler) notice(ctx context.Context, tenant domain.TenantID, parcels []domain.ParcelReference) error {
	if handler.direct == nil || len(parcels) == 0 {
		return nil
	}
	// 同一笔上的几件一次点齐，不必再各自带出兄弟件：多一笔成本不改谁的重量与收入，别的共享金额怎么分不受它影响。
	if err := handler.direct.RederiveParcels(ctx, tenant, parcels); err != nil {
		return fmt.Errorf("supplier cost adjustment: direct operating results: %w", err)
	}
	return nil
}

func replayedAdjustment(existing, incoming domain.SupplierCostAdjustment) SupplierCostAdjustmentResult {
	if existing.SameRegistration(incoming) {
		return SupplierCostAdjustmentResult{outcome: SupplierCostAdjustmentAlreadyRegistered, adjustment: existing, present: true}
	}
	return SupplierCostAdjustmentResult{outcome: SupplierCostAdjustmentConflict, adjustment: existing, present: true}
}

// adjustmentVersionOf 给登记的人起的标识加上前缀，成预期成本版本名字空间里的一个版本。
func adjustmentVersionOf(adjustment string) (domain.SupplierCostVersionID, error) {
	name := strings.TrimSpace(adjustment)
	if name == "" {
		return domain.SupplierCostVersionID{}, fmt.Errorf("%w: the adjustment needs an identifier", domain.ErrInvalidSupplierCostAdjustment)
	}
	return domain.NewSupplierCostVersionID(domain.SupplierCostAdjustmentVersionPrefix + name)
}

func supplierCostAdjustmentFrom(command RegisterSupplierCostAdjustmentCommand, clock ports.Clock) (domain.SupplierCostAdjustment, error) {
	none := domain.SupplierCostAdjustment{}
	spec := domain.SupplierCostAdjustmentSpec{
		AmountMinor: command.AmountMinor, Basis: command.Basis, Original: command.Original, EnteredBy: command.EnteredBy,
		Declaration: command.Declaration, IncurredAt: command.IncurredAt, RegisteredAt: clock.Now(),
	}
	var err error
	if spec.Version, err = adjustmentVersionOf(command.Adjustment); err != nil {
		return none, err
	}
	if spec.Supplier, err = domain.NewSupplierPartyReference(strings.TrimSpace(command.Supplier)); err != nil {
		return none, err
	}
	for _, given := range command.Parcels {
		parcel, err := domain.NewParcelReference(strings.TrimSpace(given))
		if err != nil {
			return none, err
		}
		spec.Parcels = append(spec.Parcels, parcel)
	}
	if spec.FeeItem, err = domain.NewFeeItemReference(strings.TrimSpace(command.FeeItem)); err != nil {
		return none, err
	}
	if spec.Kind, err = domain.SupplierCostAdjustmentKindFromName(strings.TrimSpace(command.Kind)); err != nil {
		return none, err
	}
	if spec.Currency, err = domain.NewCurrencyCode(strings.TrimSpace(command.Currency)); err != nil {
		return none, err
	}
	return domain.RegisterSupplierCostAdjustment(spec)
}

// MatchableExpectedCosts 把评价形成的预期成本与人登的调整成本并成账单逐行匹配的那一问（ports.ExpectedCostView）。
// 先问评价形成的；没有，且版本带着调整成本的前缀，再问调整成本册。撤下的调整成本照样交回——它带着失效标记，接收编排
// 据此答「不是当前版本」，比答「没有这一版」说得清楚。
type MatchableExpectedCosts struct {
	Evaluated   ports.ExpectedCostView
	Adjustments ports.SupplierCostAdjustmentStore
}

var _ ports.ExpectedCostView = MatchableExpectedCosts{}

func (costs MatchableExpectedCosts) LoadExpectedCost(ctx context.Context, tenant domain.TenantID, version domain.SupplierCostVersionID) (domain.SupplierExpectedCost, bool, error) {
	cost, found, err := costs.Evaluated.LoadExpectedCost(ctx, tenant, version)
	if err != nil || found {
		return cost, found, err
	}
	if !strings.HasPrefix(version.String(), domain.SupplierCostAdjustmentVersionPrefix) {
		return domain.SupplierExpectedCost{}, false, nil
	}
	adjustment, found, err := costs.Adjustments.FindSupplierCostAdjustment(ctx, tenant, version)
	if err != nil || !found {
		return domain.SupplierExpectedCost{}, false, err
	}
	return adjustment.AsExpectedCost(), true, nil
}
