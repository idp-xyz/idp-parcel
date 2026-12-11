package parcelpricing

import (
	"context"
	"errors"
	"fmt"

	ppdomain "go.idp.xyz/idp-parcel/internal/parcelpricing/domain"
	psdomain "go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	psports "go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// 本文件把渠道择优编排接到 `parcel-pricing` 的批量评价口上（票 `label-channel/12` 接线）。
//
// 它必须落在适配器包：架构门禁只许适配器同时导入两个上下文，而编排住在应用层。也就是说
// 「一份输入对多份 `BUY` 价卡逐份评价」这件事，编排看不见也不该看见——它只经
// `ports.ChannelCandidateCostSource` 拿逐候选的成本。

// ErrPricingInputNotConfigured 说这一票折不出计价输入。
//
// 停下而不是拿一份空输入去评价：计价输入的取数路径（尺寸重量从哪来、区域怎么定）是消费方
// 自己的实例半边，今天没有租户就没有它。一份编出来的输入会让每个候选都算出一个看着合法的
// 价格，而那些价格背后没有任何真实包裹。
var ErrPricingInputNotConfigured = errors.New("parcel shipment: pricing input source not configured")

// PricingInputSource 把一次择优折成计价输入快照。
//
// 第二个返回值为 false 即「未配置」，与 CommercialBasisAdapter 的 keys 同一手法：缺席如实
// 交出来，不代拟一份。
type PricingInputSource interface {
	PricingInputFor(
		ctx context.Context,
		query psports.ChannelSelectionQuery,
	) (ppdomain.PricingInputSnapshot, bool, error)
}

// BuyPlanStanding 是一个候选在择优那一刻有没有一张可评的采购价卡。两种「没有」分开：续办不同，择优的分级也不同。
type BuyPlanStanding int

const (
	BuyPlanStandingInvalid BuyPlanStanding = iota
	// BuyPlanFound：恰有一版选得中，评价目标随答案交回。
	BuyPlanFound
	// BuyPlanUnsourced：这个候选没有登记过报价表——范围或候选没登取数、那一刻一版都选不中（锁定的那一版已收尾、不在册）。
	// 不是错误：`ADR-0088` 要求每家渠道产品的报价表逐份登记，没登记的候选按提供方 CONTEXT 属`待判断`，补一张卡就能出价。
	BuyPlanUnsourced
	// BuyPlanApplicabilityConflict：同一方案两版同时选得中（旧版没收尾、新版就生效了）。按提供方的`冲突`分级：补事实
	// 推不动它，要人到价卡页把旧版收尾，这里也不挑新的那一版。
	BuyPlanApplicabilityConflict
)

// BuyPlanAnswer 是一个候选的采购价卡答案。Target 只在 BuyPlanFound 时有值。
type BuyPlanAnswer struct {
	Standing BuyPlanStanding
	Target   ppdomain.PlanEvaluationTarget
}

// ChannelBuyPlanSource 给出某个渠道候选的 `BUY` 价卡版本与本次评价的标识，或说清为什么没有。
type ChannelBuyPlanSource interface {
	BuyPlanFor(
		ctx context.Context,
		query psports.ChannelSelectionQuery,
		candidate psdomain.ChannelCandidateID,
	) (BuyPlanAnswer, error)
}

// ErrChannelCostReadingsUnavailable 说评价要的目录读数或序列取值此刻读不回。它不落在某个候选头上：读不回时哪张卡
// 评得出、哪张评不出都不知道，拿剩下的接着比等于让一次读取失败决定谁赢。
var ErrChannelCostReadingsUnavailable = errors.New("parcel shipment: reference readings for channel cost evaluation are unavailable")

// CompletedPlanEvaluator 用一份输入评一张价卡，评之前按那张卡的绑定补齐目录读数与序列取值（parcel-pricing 的
// FormPlanGivenEstimateEvaluationsHandler.EvaluateShipment 就是它）。择优的输入只带两端邮编、不带分区：分区由卡绑的
// 分区目录按邮编读出，这一步纯函数评价做不了——不经它，绑了目录的卡与没绑的卡都只会答分区未解。补齐读数与正式评价
// 是同一份实现，择优用的成本与事后的供应商预期成本因此不会在选哪一版目录上分叉。第二个返回值为真即读数读不回。
type CompletedPlanEvaluator interface {
	EvaluateShipment(
		ctx context.Context,
		id ppdomain.EvaluationID,
		plan ppdomain.PricingPlanVersion,
		input ppdomain.PricingInputSnapshot,
		evidence ppdomain.EvidenceKind,
	) (ppdomain.PricingEvaluation, bool, error)
}

// ChannelCandidateCostDeps 收拢两个取数口与评价口。两个取数口是消费方的租户取值；Evaluator 为 nil 时退到不补读数的
// 纯函数评价，只有输入自己带着分区、卡不读目录与序列时才评得出——生产装配必装它。
type ChannelCandidateCostDeps struct {
	Input     PricingInputSource
	Plans     ChannelBuyPlanSource
	Evaluator CompletedPlanEvaluator
}

// ChannelCandidateCostAdapter 为一批渠道候选逐个取回成本单维取值。
type ChannelCandidateCostAdapter struct {
	input     PricingInputSource
	plans     ChannelBuyPlanSource
	evaluator CompletedPlanEvaluator
}

func NewChannelCandidateCostAdapter(deps ChannelCandidateCostDeps) *ChannelCandidateCostAdapter {
	return &ChannelCandidateCostAdapter{input: deps.Input, plans: deps.Plans, evaluator: deps.Evaluator}
}

var _ psports.ChannelCandidateCostSource = (*ChannelCandidateCostAdapter)(nil)

// ChannelCandidateCosts 逐格作答：交回的条数与入参候选一一对应、次序相同。
//
// 没有登记价卡的候选带着`待判断`回来、价卡两版同时选得中的带着`冲突`回来，而不是从结果里消失——消失与「参选了没赢」
// 在下游完全同形，而它其实一分钱的价都没算过。
func (adapter *ChannelCandidateCostAdapter) ChannelCandidateCosts(
	ctx context.Context,
	query psports.ChannelSelectionQuery,
	candidates []psdomain.ChannelCandidateID,
) ([]psdomain.ChannelCandidateCost, error) {
	input, configured, err := adapter.input.PricingInputFor(ctx, query)
	if err != nil {
		return nil, fmt.Errorf("form pricing input: %w", err)
	}
	if !configured {
		return nil, ErrPricingInputNotConfigured
	}

	// 先把有卡的候选收成一批交给批量口，「逐候选各算各的计费重」由它保证；没卡的候选不进
	// 这一批，它们不是算不出而是压根没有可算之物。
	carded := make([]ppdomain.PlanEvaluationTarget, 0, len(candidates))
	cardedOf := make(map[string]int, len(candidates))
	uncarded := make(map[string]psdomain.ChannelCostUnavailability, len(candidates))
	for _, candidate := range candidates {
		answer, err := adapter.plans.BuyPlanFor(ctx, query, candidate)
		if err != nil {
			return nil, fmt.Errorf("load buy plan for %s: %w", candidate.String(), err)
		}
		switch answer.Standing {
		case BuyPlanFound:
			cardedOf[candidate.String()] = len(carded)
			carded = append(carded, answer.Target)
		case BuyPlanUnsourced:
			uncarded[candidate.String()] = psdomain.ChannelCostPendingEvidence
		case BuyPlanApplicabilityConflict:
			uncarded[candidate.String()] = psdomain.ChannelCostConflict
		default:
			return nil, fmt.Errorf("%w: buy plan standing %d for %s", ErrUntranslatableEvaluation, answer.Standing, candidate.String())
		}
	}

	evaluations, err := adapter.evaluate(ctx, input, carded)
	if err != nil {
		return nil, err
	}
	if len(evaluations) != len(carded) {
		// 批量口的契约是等长对位。它不成立时手上这批评价接不回候选，只能上抛。
		return nil, fmt.Errorf("%w: %d evaluations for %d targets",
			ErrUntranslatableEvaluation, len(evaluations), len(carded))
	}

	costs := make([]psdomain.ChannelCandidateCost, 0, len(candidates))
	for _, candidate := range candidates {
		index, carded := cardedOf[candidate.String()]
		if !carded {
			cost, err := unpriceable(candidate, uncarded[candidate.String()])
			if err != nil {
				return nil, err
			}
			costs = append(costs, cost)
			continue
		}
		cost, err := ChannelCandidateCostOf(candidate, evaluations[index])
		if err != nil {
			return nil, err
		}
		costs = append(costs, cost)
	}
	return costs, nil
}

// evaluate 用同一份输入逐张评价有卡的候选，按入参次序交回等长的结果。装了评价口的逐张经它补齐读数再评；一张卡的请求
// 立不起来（评价标识或卡本身不合法）只坏它自己那一格，交给纯函数评价落到它的「请求不合法」上；读数读不回则整批停下。
func (adapter *ChannelCandidateCostAdapter) evaluate(
	ctx context.Context,
	input ppdomain.PricingInputSnapshot,
	carded []ppdomain.PlanEvaluationTarget,
) ([]ppdomain.PricingEvaluation, error) {
	if adapter.evaluator == nil {
		return ppdomain.EvaluatePricingAcrossPlans(input, ppdomain.EvidenceSynthetic, carded), nil
	}
	evaluations := make([]ppdomain.PricingEvaluation, 0, len(carded))
	for _, target := range carded {
		evaluation, undecided, err := adapter.evaluator.EvaluateShipment(ctx, target.ID(), target.Plan(), input, ppdomain.EvidenceSynthetic)
		if undecided {
			return nil, fmt.Errorf("%w: plan %s", ErrChannelCostReadingsUnavailable, target.Plan().Reference().ID())
		}
		if err != nil {
			evaluation = ppdomain.EvaluatePricingAcrossPlans(input, ppdomain.EvidenceSynthetic, []ppdomain.PlanEvaluationTarget{target})[0]
		}
		evaluations = append(evaluations, evaluation)
	}
	return evaluations, nil
}
