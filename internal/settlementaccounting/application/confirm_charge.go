// confirm_charge.go 编排普通客户费用的确认半步：条件核对、定格与对账单纳入信号。
// 确认与截单并发时归属由确认条件与截单快照决定（AT-SA-055 前半）——这里只负责把
// 确认本身做对，归属在 UC-SA-003 的截单上。
package application

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// ErrUnexpectedChargeSave 说明费用库交回了封闭集合以外的写入结果。
var ErrUnexpectedChargeSave = errors.New("settlement accounting: unexpected charge save outcome")

// ConfirmChargeOutcome 是一次费用确认提交的应用处理结果。`条件未满足`是专格——答案
// 已知（恢复动作是等条件满足再来），不是拒绝也不是未决（ADR-0029 按恢复动作分格）。
type ConfirmChargeOutcome uint8

const (
	ConfirmChargeOutcomeInvalid ConfirmChargeOutcome = iota
	ChargeConfirmedOutcome
	ChargeAlreadyConfirmedOutcome
	// ChargeSuperseded：这笔预估已经被后一代替代，不再确认——后一代形成了新预估，或后一代评价合计为零而没有新预估。
	ChargeSuperseded
	ConfirmationConditionNotMet
	ConfirmNotAccepted
	ConfirmUndecided
)

func (outcome ConfirmChargeOutcome) String() string {
	switch outcome {
	case ChargeConfirmedOutcome:
		return "CHARGE_CONFIRMED"
	case ChargeAlreadyConfirmedOutcome:
		return "ALREADY_CONFIRMED"
	case ChargeSuperseded:
		return "CHARGE_SUPERSEDED"
	case ConfirmationConditionNotMet:
		return "CONDITION_NOT_MET"
	case ConfirmNotAccepted:
		return "SOURCE_NOT_ACCEPTED"
	case ConfirmUndecided:
		return "CONFIRM_UNDECIDED"
	default:
		return ""
	}
}

// ConfirmUndecidedReason 指名提交停在哪一步等谁。确认条件目录未配置是实例半边的一格
// ——不默认转正。
type ConfirmUndecidedReason uint8

const (
	ConfirmUndecidedReasonNone ConfirmUndecidedReason = iota
	ChargeStoreUnavailable
	ConditionViewUnavailable
	ConditionUnconfigured
	FactsViewUnavailable
	ConfirmationFactsUnconfigured
	ConfirmAttributionViewUnavailable
)

func (reason ConfirmUndecidedReason) String() string {
	switch reason {
	case ChargeStoreUnavailable:
		return "CHARGE_STORE_UNAVAILABLE"
	case ConditionViewUnavailable:
		return "CONDITION_VIEW_UNAVAILABLE"
	case ConditionUnconfigured:
		return "CONDITION_UNCONFIGURED"
	case FactsViewUnavailable:
		return "FACTS_VIEW_UNAVAILABLE"
	case ConfirmationFactsUnconfigured:
		return "CONFIRMATION_FACTS_UNCONFIGURED"
	case ConfirmAttributionViewUnavailable:
		return "ATTRIBUTION_VIEW_UNAVAILABLE"
	default:
		return ""
	}
}

// ConfirmChargeCommand 只指名要确认哪笔费用。刻意没有金额与依据字段——确认不改金额
// （金额变化走调整），确认依据由条件核对给出，不由调用方口头声称。确认时要固定的七项
// 事实同理由结算事实读口给出：命令带得了它们，CONTEXT 禁的「临时推断」就只是换了个人做
// （ADR-0087 决定一）。
type ConfirmChargeCommand struct {
	TenantID domain.TenantID
	ChargeID string
}

type ConfirmChargeResult struct {
	outcome      ConfirmChargeOutcome
	reason       ConfirmUndecidedReason
	charge       domain.CustomerCharge
	hasCharge    bool
	continuation string
	handoff      string
	// cause 与 field 只随`未受理`：哪一格不成立、为什么，给提交的人改单用。管理台原样示出，不据此分支。
	cause string
	field string
}

func (result ConfirmChargeResult) Outcome() ConfirmChargeOutcome {
	return result.outcome
}

// Cause 与 Field 只随`未受理`在场：前者一句中文原因，后者是请求里不成立的那一格（输入层面的拒绝才有）。
func (result ConfirmChargeResult) Cause() string { return result.cause }
func (result ConfirmChargeResult) Field() string { return result.field }

func confirmNotAccepted(cause, field string) ConfirmChargeResult {
	return ConfirmChargeResult{outcome: ConfirmNotAccepted, cause: cause, field: field}
}

// UndecidedReason 只在`未决`时非零。
func (result ConfirmChargeResult) UndecidedReason() ConfirmUndecidedReason {
	return result.reason
}

func (result ConfirmChargeResult) Charge() (domain.CustomerCharge, bool) {
	return result.charge, result.hasCharge
}

func (result ConfirmChargeResult) ContinuationReference() string {
	return result.continuation
}

// ConfirmationHandoffReference 非空说明确认已提交但意图还没交出去，重放会重发同一份。
func (result ConfirmChargeResult) ConfirmationHandoffReference() string {
	return result.handoff
}

// OccupationConversion 是确认编排在费用定格之后要同笔做的占用收口（ADR-0343）：这笔费用对应的接受前冻结与信用暴露转为
// 正式扣费，该作用域的入账余额与已确认未结按账重算。返回错误即调用方事务整笔回滚——费用确认与占用收口同生同灭。
// 实现是 ConvertOccupationOnChargeConfirmationHandler。
type OccupationConversion interface {
	ConvertOnConfirmation(ctx context.Context, tenant domain.TenantID, charge domain.CustomerCharge) error
}

// ConvertOnConfirmation 让占用收口编排满足 OccupationConversion：确认编排只关心收口成没成，转出多少留给测试与留痕读 Handle。
func (handler *ConvertOccupationOnChargeConfirmationHandler) ConvertOnConfirmation(
	ctx context.Context,
	tenant domain.TenantID,
	charge domain.CustomerCharge,
) error {
	_, err := handler.Handle(ctx, tenant, charge)
	return err
}

// ConfirmChargeDeps 是确认编排的依赖。Attributions 是归属日判定本体：确认同笔判归属日，判法与截单时当场判
// 的是同一份（ADR-0269 决定三）。Occupation 在费用定格（含重放读回已确认）之后收口接受前占用。
type ConfirmChargeDeps struct {
	Charges      ports.CustomerChargeStore
	Conditions   ports.ConfirmationConditionView
	Facts        ports.ConfirmedChargeFactsView
	Attributions *JudgeChargeAttributionHandler
	Downstream   ports.ChargeConfirmationHandoff
	Occupation   OccupationConversion
	Clock        ports.Clock
	// Supersessions 必装：被替代的预估不再确认，这条规则靠它守，所以构造时核齐，缺了就拒。
	Supersessions ports.ChargeSupersessionStore
	// ChargeLock 让这笔费用上的确认与复磅形成那一头的记替代排成一列，必装，见 ports.ChargeStageLock。
	ChargeLock ports.ChargeStageLock
}

// FinalOutcomeSettlement 把一笔已确认费用调到它当前终局该收的数，由 RecordChargeAdjustmentHandler 满足（调整册只有它写）。
type FinalOutcomeSettlement interface {
	SettleFinalOutcome(ctx context.Context, tenant domain.TenantID, charge domain.CustomerChargeID) error
}

type ConfirmChargeHandler struct {
	deps   ConfirmChargeDeps
	direct DirectOperatingNotifier
	finals FinalOutcomeSettlement
}

// SettleFinalOutcomes 装上确认同笔按终局计收。生产装配必须装上：不装，退运与丢失的费用会按全额确认。
func (handler *ConfirmChargeHandler) SettleFinalOutcomes(finals FinalOutcomeSettlement) {
	handler.finals = finals
}

// NewConfirmChargeHandler 在装配时核齐依赖：缺件在这里报，不等到确认那一刻才撞空指针。
func NewConfirmChargeHandler(deps ConfirmChargeDeps) (*ConfirmChargeHandler, error) {
	if deps.Charges == nil || deps.Conditions == nil || deps.Facts == nil || deps.Attributions == nil ||
		deps.Downstream == nil || deps.Occupation == nil || deps.Clock == nil || deps.Supersessions == nil ||
		deps.ChargeLock == nil {
		return nil, fmt.Errorf("%w: confirm charge", ErrNilDependency)
	}
	return &ConfirmChargeHandler{deps: deps}, nil
}

// Handle 把一笔预估/暂估费用推进到确认：锁费用行 → 找回费用 → 已确认即重放返原确认不二确 →
// 条件核对（未配置→未决不默认转正；未满足→专格带缺口）→ CustomerCharge.Confirm
// （金额不改，领域已钉，本编排连金额输入都没有）→ 提交 → 发布意图。
//
// 先锁费用行、再读阶段与替代关系：复磅形成那一头在这笔费用上记替代也取同一把锁，两头排成一列，后到的读到先到者已提交的
// 样子——替代先提交，这里答`被替代`、不落确认；确认先提交，那一头读到已确认、只记差额。各条确认入口都汇到这里，锁就取在
// 这里而不是各入口自己取；管理台手工确认手里没有包裹，也只能锁这一行（取锁先后见 ports.ChargeStageLock）。
func (handler *ConfirmChargeHandler) Handle(
	ctx context.Context,
	command ConfirmChargeCommand,
) (ConfirmChargeResult, error) {
	if strings.TrimSpace(command.TenantID.String()) == "" {
		return confirmNotAccepted("请求没带租户", ""), nil
	}
	chargeID, err := domain.NewCustomerChargeID(command.ChargeID)
	if err != nil {
		return confirmNotAccepted("费用标识不成立", "charge"), nil
	}

	if err := handler.deps.ChargeLock.LockChargeStage(ctx, command.TenantID, chargeID); err != nil {
		return chargeStoreUndecided(command.ChargeID), nil
	}
	charge, found, err := handler.deps.Charges.FindByID(ctx, command.TenantID, chargeID)
	if err != nil {
		return chargeStoreUndecided(command.ChargeID), nil
	}
	if !found {
		// 指名了不存在的费用：提交矛盾，改单重来。
		return confirmNotAccepted("册上没有这笔费用："+command.ChargeID, "charge"), nil
	}
	if charge.Stage() != domain.ChargeConfirmed {
		superseded, err := handler.deps.Supersessions.Superseded(ctx, command.TenantID, chargeID)
		if err != nil {
			return chargeStoreUndecided(command.ChargeID), nil
		}
		if superseded {
			return ConfirmChargeResult{outcome: ChargeSuperseded}, nil
		}
	}
	if charge.Stage() == domain.ChargeConfirmed {
		// 已确认费用重复提交：返回原确认，不二确、不换依据（幂等）。占用收口也重走一遍：它以包裹为单位幂等，已转出的
		// 不再转，只让确认当时尚未收口的存量费用在重放里补上。
		if err := handler.deps.Occupation.ConvertOnConfirmation(ctx, command.TenantID, charge); err != nil {
			return ConfirmChargeResult{}, fmt.Errorf("convert occupation on replayed confirmation: %w", err)
		}
		return handler.finishConfirm(ctx, command.TenantID, handler.alreadyConfirmed(ctx, command.TenantID, charge))
	}

	condition, configured, err := handler.deps.Conditions.LoadConfirmationCondition(
		ctx, command.TenantID, chargeID, charge.FeeItem())
	if err != nil {
		return ConfirmChargeResult{outcome: ConfirmUndecided, reason: ConditionViewUnavailable,
			continuation: confirmContinuation("CONDITION_VIEW_UNAVAILABLE", command.ChargeID)}, nil
	}
	if !configured {
		// 确认条件目录是实例半边：未配置停在未决，不默认转正。
		return ConfirmChargeResult{outcome: ConfirmUndecided, reason: ConditionUnconfigured,
			continuation: confirmContinuation("CONDITION_UNCONFIGURED", command.ChargeID)}, nil
	}
	if !condition.Met {
		// 条件未满足是已知答案：带缺口的专格，等条件满足再来——不是拒绝这笔费用。
		return ConfirmChargeResult{outcome: ConfirmationConditionNotMet,
			continuation: confirmContinuation("CONDITION_NOT_MET", command.ChargeID, condition.Gap)}, nil
	}

	facts, registered, err := handler.deps.Facts.LoadConfirmedChargeFacts(ctx, command.TenantID, chargeID)
	if err != nil {
		return ConfirmChargeResult{outcome: ConfirmUndecided, reason: FactsViewUnavailable,
			continuation: confirmContinuation("FACTS_VIEW_UNAVAILABLE", command.ChargeID)}, nil
	}
	if !registered {
		// 七项事实是实例半边：无处可取停在未决，不用空值凑出一次确认——那正是 CONTEXT
		// 禁的「临时推断」，只不过推断的人换成了这段代码。
		return ConfirmChargeResult{outcome: ConfirmUndecided, reason: ConfirmationFactsUnconfigured,
			continuation: confirmContinuation("CONFIRMATION_FACTS_UNCONFIGURED", command.ChargeID)}, nil
	}

	// 缺项由领域的确认门拒：册上交出一份不全的，是册与本用例之间的提交矛盾，改单重来。
	confirmed, err := charge.Confirm(facts, condition.Basis, handler.deps.Clock.Now())
	if err != nil {
		return confirmNotAccepted("确认门没过：这笔费用已不在可确认的阶段，或确认事实册上它的几项不全", ""), nil
	}

	// 归属日随确认同笔形成。判不出（对账安排或归属日形态没登，或形态要的时点费用上没有）不挡确认：确认
	// 条件与归属日是两件事，归属日留空，截单时当场再判（ADR-0269 决定三）。读不出册是另一回事——判得出
	// 判不出此刻不知道，留空会让截单改用那时在册的一版，所以等重投。
	attribution := handler.deps.Attributions.JudgeConfirmedCharge(ctx, command.TenantID, confirmed)
	switch attribution.Outcome() {
	case ChargeAttributionJudged:
		date, _ := attribution.Date()
		if confirmed, err = confirmed.WithAttributionDate(date); err != nil {
			return confirmNotAccepted("判出的归属日落不到这笔费用上；核对对账安排的归属日形态", ""), nil
		}
	case ChargeAttributionViewUnavailable:
		return ConfirmChargeResult{outcome: ConfirmUndecided, reason: ConfirmAttributionViewUnavailable,
			continuation: confirmContinuation("ATTRIBUTION_VIEW_UNAVAILABLE", command.ChargeID)}, nil
	}

	saved, err := handler.deps.Charges.SaveConfirmed(ctx, command.TenantID, confirmed)
	if err != nil {
		return chargeStoreUndecided(command.ChargeID), nil
	}
	switch saved {
	case ports.ChargeSaved:
		// 占用收口与费用定格同一笔：失败不翻成未决（费用已写下，翻了就提交出「确认了、占用还挂着」），而是错误交回让事务回滚。
		if err := handler.deps.Occupation.ConvertOnConfirmation(ctx, command.TenantID, confirmed); err != nil {
			return ConfirmChargeResult{}, fmt.Errorf("convert occupation on confirmation: %w", err)
		}
		result := ConfirmChargeResult{outcome: ChargeConfirmedOutcome, charge: confirmed, hasCharge: true}
		result.handoff = handler.handOff(ctx, command.TenantID, confirmed)
		return handler.finishConfirm(ctx, command.TenantID, result)
	case ports.ChargeAlreadyConfirmed:
		// 并发二确落败：读回赢家的确认作答，不覆盖。
		winner, found, err := handler.deps.Charges.FindByID(ctx, command.TenantID, chargeID)
		if err != nil || !found {
			return chargeStoreUndecided(command.ChargeID), nil
		}
		if err := handler.deps.Occupation.ConvertOnConfirmation(ctx, command.TenantID, winner); err != nil {
			return ConfirmChargeResult{}, fmt.Errorf("convert occupation on replayed confirmation: %w", err)
		}
		return handler.finishConfirm(ctx, command.TenantID, handler.alreadyConfirmed(ctx, command.TenantID, winner))
	default:
		return ConfirmChargeResult{}, fmt.Errorf("%w: %d", ErrUnexpectedChargeSave, saved)
	}
}

func chargeStoreUndecided(chargeID string) ConfirmChargeResult {
	return ConfirmChargeResult{
		outcome:      ConfirmUndecided,
		reason:       ChargeStoreUnavailable,
		continuation: confirmContinuation("CHARGE_STORE_UNAVAILABLE", chargeID),
	}
}

func (handler *ConfirmChargeHandler) finishConfirm(
	ctx context.Context,
	tenant domain.TenantID,
	result ConfirmChargeResult,
) (ConfirmChargeResult, error) {
	charge, ok := result.Charge()
	if !ok || (result.outcome != ChargeConfirmedOutcome && result.outcome != ChargeAlreadyConfirmedOutcome) {
		return result, nil
	}
	if handler.finals != nil {
		if err := handler.finals.SettleFinalOutcome(ctx, tenant, charge.ID()); err != nil {
			return ConfirmChargeResult{}, err
		}
	}
	if handler.direct == nil {
		return result, nil
	}
	if err := handler.direct.AfterCharge(ctx, tenant, charge.ID()); err != nil {
		return ConfirmChargeResult{}, err
	}
	return result, nil
}

// alreadyConfirmed 按已有确认作答并重发同一份意图。
func (handler *ConfirmChargeHandler) alreadyConfirmed(
	ctx context.Context,
	tenant domain.TenantID,
	charge domain.CustomerCharge,
) ConfirmChargeResult {
	return ConfirmChargeResult{
		outcome:   ChargeAlreadyConfirmedOutcome,
		charge:    charge,
		hasCharge: true,
		handoff:   handler.handOff(ctx, tenant, charge),
	}
}

// handOff 把已确认费用交给对账单纳入消费。投递失败不翻结果，留续办引用重放时重发
// 同一份（ADR-0043 同款纪律）。
func (handler *ConfirmChargeHandler) handOff(
	ctx context.Context,
	tenant domain.TenantID,
	charge domain.CustomerCharge,
) string {
	if err := handler.deps.Downstream.HandOffChargeConfirmation(ctx, ports.ChargeConfirmationHandoffIntent{
		TenantID: tenant,
		Charge:   charge,
	}); err == nil {
		return ""
	}
	return confirmContinuation("CHARGE_CONFIRMATION_HANDOFF", tenant.String(), charge.ID().String())
}

func confirmContinuation(parts ...string) string {
	digest := sha256.Sum256([]byte(strings.Join(parts, "\x00")))
	return "CONT-" + hex.EncodeToString(digest[:8])
}
