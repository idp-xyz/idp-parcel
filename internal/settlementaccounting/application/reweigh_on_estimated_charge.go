package application

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// reweighWired 答处理代次链上已有费用的那几件依赖装了没有。它们要么全装要么全不装，构造时已核过。
func (handler *FormEstimatedCustomerChargeHandler) reweighWired() bool {
	return handler.deps.PriorCharges != nil
}

// earlierCharges 交回这条代次链上最近一代形成的各笔费用，每个费用项目一笔，次序照那一代记下的。链上一笔都没有就为空，这一代
// 照旧形成首笔预估。settled 为真时这一代已有结论，调用方照答。
//
// 先取包裹确认锁：同一件包裹的各代形成与终局那一头的确认排成一列，之后读到的链是别人提交之后的样子。这一代已被更晚的一代
// 越过，就不再动钱。否则锁住找到的每一笔费用的行、锁到手才判阶段。锁不能省，也不能挪到判阶段之后——管理台手工确认不经包裹，
// 若只靠包裹锁，它可以夹在「读到仍是预估」与「记替代」之间把这笔费用确认掉，同一件包裹两笔都算数。
//
// 有已确认的而结算账户没采用实测差异自动调整，这一代整个停下，什么都不写：只办未确认的那几笔，同一次复核就一半生效一半没有。
func (handler *FormEstimatedCustomerChargeHandler) earlierCharges(
	ctx context.Context,
	command FormEstimatedCustomerChargeCommand,
	record ports.SellEvaluationRequestRecord,
) ([]domain.CustomerCharge, bool, EstimatedCustomerChargeResult, error) {
	if !handler.reweighWired() {
		return nil, false, EstimatedCustomerChargeResult{}, nil
	}
	key := ports.SellEvaluationRequestKey{TenantID: command.TenantID, Request: command.Evaluation.Request}
	if err := handler.deps.Serializer.SerializeParcelConfirmation(ctx, command.TenantID, record.Request.Parcel()); err != nil {
		return nil, true, undecidedEstimatedCharge(SellEvaluationRequestViewUnavailable, err), nil
	}
	later, overtaken, err := handler.overtakenBy(ctx, key)
	if err != nil {
		return nil, true, undecidedEstimatedCharge(SellEvaluationRequestViewUnavailable, err), nil
	}
	if overtaken {
		result, err := handler.concludeAsOvertaken(ctx, key, later)
		return nil, true, result, err
	}
	earlier, err := handler.latestChargesBefore(ctx, command.TenantID, record)
	if errors.Is(err, ErrSellEvaluationRequestMissing) {
		return nil, true, EstimatedCustomerChargeResult{}, err
	}
	if err != nil {
		return nil, true, undecidedEstimatedCharge(SellEvaluationRequestViewUnavailable, err), nil
	}
	// 判阶段之前先锁行：手工确认入口不经包裹锁，只有这把锁能让它与这里排成一列。锁到事务结束，下面记替代时仍握着。几笔按标识
	// 升序取，别处若也一次锁几笔，按同一个次序就不会互等。
	ordered := slices.Clone(earlier)
	slices.SortFunc(ordered, func(left, right domain.CustomerChargeID) int { return strings.Compare(left.String(), right.String()) })
	for _, id := range ordered {
		if err := handler.deps.ChargeLock.LockChargeStage(ctx, command.TenantID, id); err != nil {
			return nil, true, undecidedEstimatedCharge(SellChargeFormationUndecided, err), nil
		}
	}
	charges := make([]domain.CustomerCharge, 0, len(earlier))
	for _, id := range earlier {
		charge, found, err := handler.deps.PriorCharges.FindByID(ctx, command.TenantID, id)
		if err != nil {
			return nil, true, undecidedEstimatedCharge(SellChargeFormationUndecided, err), nil
		}
		if !found {
			// 请求册上的费用标识对客户费用有外键。读不到是两侧说法矛盾：当成没有费用往下走，会给这件包裹再建一笔全额。
			return nil, true, EstimatedCustomerChargeResult{}, fmt.Errorf(
				"settlement accounting: request %s follows charge %s, which is absent from the charge store", key.Request, id)
		}
		charges = append(charges, charge)
	}
	if !slices.ContainsFunc(charges, confirmedCharge) {
		return charges, false, EstimatedCustomerChargeResult{}, nil
	}
	adopted, err := handler.deps.ReweighAdoptions.ReweighAdjustmentAdopted(ctx, command.TenantID, record.Request.Account())
	if err != nil {
		return nil, true, undecidedEstimatedCharge(SellChargeFormationUndecided, err), nil
	}
	if !adopted {
		result, err := handler.stop(ctx, key, domain.StopReweighAdjustmentNotAdopted, command.Evaluation.SourceTrail)
		return nil, true, result, err
	}
	return charges, false, EstimatedCustomerChargeResult{}, nil
}

func confirmedCharge(charge domain.CustomerCharge) bool {
	return charge.Stage() == domain.ChargeConfirmed
}

// overtakenBy 沿后继往后找：这一代之后已有一代记下了已形成或零额，这一代的评价就过期了。停下的与还没结论的不算，
// 接着往后看。评价各自成一条队，旧一代的评价可以晚于新一代的到。
func (handler *FormEstimatedCustomerChargeHandler) overtakenBy(
	ctx context.Context,
	key ports.SellEvaluationRequestKey,
) (ports.SellEvaluationRequestRecord, bool, error) {
	for {
		successor, found, err := handler.deps.Successors.FindSuccessor(ctx, key)
		if err != nil {
			return ports.SellEvaluationRequestRecord{}, false, err
		}
		if !found {
			return ports.SellEvaluationRequestRecord{}, false, nil
		}
		if successor.State == domain.SellRequestFormed || successor.State == domain.SellRequestZeroTotal {
			return successor, true, nil
		}
		key = ports.SellEvaluationRequestKey{TenantID: key.TenantID, Request: successor.Request.ID()}
	}
}

// concludeAsOvertaken 给被越过的一代记上越过它的那一代的结论：已形成的指向同样的各笔费用，零额的同记零额。不建费用，
// 不记调整，也不记替代——钱已经照更晚的评价办过了。
func (handler *FormEstimatedCustomerChargeHandler) concludeAsOvertaken(
	ctx context.Context,
	key ports.SellEvaluationRequestKey,
	later ports.SellEvaluationRequestRecord,
) (EstimatedCustomerChargeResult, error) {
	if later.State == domain.SellRequestZeroTotal {
		return handler.conclude(ctx, key, domain.NewZeroTotalSellEvaluationRequestConclusion())
	}
	conclusion, err := domain.NewFormedSellEvaluationRequestConclusion(later.FormedCharge, later.FurtherCharges...)
	if err != nil {
		return EstimatedCustomerChargeResult{}, err
	}
	return handler.conclude(ctx, key, conclusion)
}

// latestChargesBefore 沿前一代往回找最近形成过费用的那一代，交回它的各笔费用。中间停下的各代没有费用，跳过：只看紧挨着的
// 前一代，隔着一代停下的请求就认不出更早的费用，这一代会给同一件包裹再建一份全额。前一代不在册上是两侧说法矛盾，交回
// ErrSellEvaluationRequestMissing。
func (handler *FormEstimatedCustomerChargeHandler) latestChargesBefore(
	ctx context.Context,
	tenant domain.TenantID,
	record ports.SellEvaluationRequestRecord,
) ([]domain.CustomerChargeID, error) {
	for {
		previous, has := record.Request.Previous()
		if !has {
			return nil, nil
		}
		earlier, found, err := handler.deps.Requests.FindByID(ctx, ports.SellEvaluationRequestKey{TenantID: tenant, Request: previous})
		if err != nil {
			return nil, err
		}
		if !found {
			return nil, fmt.Errorf("%w: previous request %s", ErrSellEvaluationRequestMissing, previous)
		}
		if charges := earlier.FormedCharges(); len(charges) > 0 {
			return charges, nil
		}
		record = earlier
	}
}

// chargePlan 是一代评价对着链上已有的费用要办的事。
type chargePlan struct {
	// settle 是已确认的费用与它在新评价里的那一份，逐笔结差额；新评价里没有这个项目的，按零结。
	settle []chargeSettlement
	// form 是要新形成预估的各份。
	form []chargeFormation
	// dropped 是未确认、新评价里又没有这个项目的费用：被替代而没有后继。
	dropped []domain.CustomerChargeID
	// live 是这一代之后算数的各笔费用，头一笔在前。
	live []domain.CustomerChargeID
}

type chargeSettlement struct {
	charge  domain.CustomerChargeID
	ordinal int
	portion domain.FeeItemPortion
}

type chargeFormation struct {
	charge  domain.CustomerChargeID
	portion domain.FeeItemPortion
	// replaces 是被它替代的那笔未确认费用；没有就是零值。
	replaces domain.CustomerChargeID
}

// planCharges 把新评价的各份与链上已有的费用按费用项目对上。只有一笔也照项目对：换了项目的差额记在旧费用上，收入科目就记错了。
func planCharges(
	earlier []domain.CustomerCharge,
	portions []domain.FeeItemPortion,
	chargeAt func(ordinal int) domain.CustomerChargeID,
) chargePlan {
	var plan chargePlan
	matched := make([]bool, len(earlier))
	for index, portion := range portions {
		formation := chargeFormation{charge: chargeAt(index + 1), portion: portion}
		at := slices.IndexFunc(earlier, func(charge domain.CustomerCharge) bool { return charge.FeeItem() == portion.FeeItem })
		if at >= 0 {
			matched[at] = true
			if confirmedCharge(earlier[at]) {
				plan.settle = append(plan.settle, chargeSettlement{charge: earlier[at].ID(), ordinal: at + 1, portion: portion})
				plan.live = append(plan.live, earlier[at].ID())
				continue
			}
			formation.replaces = earlier[at].ID()
		}
		plan.form = append(plan.form, formation)
		plan.live = append(plan.live, formation.charge)
	}
	for at, charge := range earlier {
		switch {
		case matched[at]:
		case confirmedCharge(charge):
			plan.settle = append(plan.settle, chargeSettlement{
				charge: charge.ID(), ordinal: at + 1, portion: domain.FeeItemPortion{FeeItem: charge.FeeItem()},
			})
			plan.live = append(plan.live, charge.ID())
		default:
			plan.dropped = append(plan.dropped, charge.ID())
		}
	}
	return plan
}

// settleConfirmed 把已确认的各笔费用逐笔结清差额。第二个返回值为真时没有结成，调用方照答：任一笔的贷项会把费用让成负数就整代
// 停下，所以多于一笔时先逐笔问过再写，不留下结了一半的。
func (handler *FormEstimatedCustomerChargeHandler) settleConfirmed(
	ctx context.Context,
	command FormEstimatedCustomerChargeCommand,
	settlements []chargeSettlement,
) (EstimatedCustomerChargeResult, bool, error) {
	key := ports.SellEvaluationRequestKey{TenantID: command.TenantID, Request: command.Evaluation.Request}
	steps := []func(context.Context, ReweighDifferenceCommand) (ReweighDifferenceOutcome, error){handler.deps.Reweigh.SettleReweigh}
	if len(settlements) > 1 {
		steps = slices.Insert(steps, 0, handler.deps.Reweigh.ReweighFits)
	}
	for _, step := range steps {
		for _, settlement := range settlements {
			outcome, err := step(ctx, ReweighDifferenceCommand{
				TenantID:           command.TenantID,
				ChargeID:           settlement.charge.String(),
				Evaluation:         command.Evaluation.Evaluation.String(),
				OriginalCurrency:   command.Evaluation.OriginalCurrency.String(),
				OriginalMinor:      settlement.portion.OriginalMinor,
				SettlementCurrency: command.Evaluation.SettlementCurrency.String(),
				SettlementMinor:    settlement.portion.SettlementMinor,
				Conversion:         command.Evaluation.Conversion.String(),
				Ordinal:            settlement.ordinal,
			})
			if err != nil {
				return EstimatedCustomerChargeResult{}, true, err
			}
			switch outcome {
			case ReweighDifferenceNone, ReweighDifferenceRecorded, ReweighDifferenceReplayed:
			case ReweighDifferenceExceedsCharge:
				result, err := handler.stop(ctx, key, domain.StopReweighAdjustmentExceedsCharge, command.Evaluation.SourceTrail)
				return result, true, err
			case ReweighDifferenceUndecided:
				return undecidedEstimatedCharge(SellChargeFormationUndecided, fmt.Errorf("reweigh adjustment register")), true, nil
			default:
				return EstimatedCustomerChargeResult{}, true, fmt.Errorf("reweigh difference: %s", outcome)
			}
		}
	}
	return EstimatedCustomerChargeResult{}, false, nil
}
