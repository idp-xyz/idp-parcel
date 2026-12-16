package application

import (
	"context"
	"errors"
	"fmt"

	"go.idp.xyz/idp-parcel/internal/parcelshipment/domain"
	"go.idp.xyz/idp-parcel/internal/parcelshipment/ports"
)

// 本文件把渠道择优的三段串起来（票 `label-channel/12` 接线那一步）：装配出候选、逐候选取
// 成本、按成本单维择优。
//
// 三段的规则各归各家——收窄归 `party-commercial`、评价归 `parcel-pricing`、出局与并列归本
// 上下文的比较器。本编排一条业务规则都不加，它只负责**不在段与段之间掉东西**。

// ErrChannelCostsIncomplete 说取成本口没有为每一个装配出的候选逐格作答。
//
// 停下而不是拿手上这些接着比：比较器从一个被削过的集合里照样选得出「最便宜的」并且一路绿，
// 而少掉的那个可能恰好最便宜。集合被削这件事在结果上留不下任何痕迹，所以只能在这里挡。
var ErrChannelCostsIncomplete = errors.New("parcel shipment: channel costs do not cover every assembled candidate")

// ErrChannelSelectionRecordingMisconfigured 说留痕三件（登记口、标识签发口、时钟）只装了一半。
//
// 响亮失败而不是静默不记：静默不记与「没配登记」在结果上同形，而装配缺件是要修的。
var ErrChannelSelectionRecordingMisconfigured = errors.New("parcel shipment: channel selection decision recording is half configured")

// SelectChannelCandidateDeps 收拢两个出向口，以及留痕那一组（票 `label-channel/14`）。
//
// 留痕三件**一起可缺席**：Decisions 为 nil 时编排行为与此前一字不变，既有装配点不必知道这一格
// 存在；只到一半则是装配缺件（ErrChannelSelectionRecordingMisconfigured）。
type SelectChannelCandidateDeps struct {
	Assembly ports.ChannelCandidateAssembly
	Costs    ports.ChannelCandidateCostSource
	// Usability 答哪几个候选此刻本就不能用，它们不进比价。为 nil 时全部候选都去取成本；生产装配必装。
	Usability ports.ChannelCandidateUsability

	// Decisions 是「渠道择优决定」的只追加登记册。择优落定后在**同一事务**里写一条：三种
	// 非错误出口（选出、并列冲突、无人参选）各成一条；没有比较发生的停下（成本表对不上、
	// 币种不齐）不成记录。
	Decisions   ports.ChannelSelectionDecisionRegistry
	DecisionIDs ports.ChannelSelectionDecisionIdentity
	Clock       ports.Clock

	// Rulings 是并列裁决册。只有带裁决的那一形（SelectWithRuling）用它；没装时带裁决的择优答装配缺件，不带的不受影响。
	Rulings ports.ChannelTieRulingRegistry
}

type SelectChannelCandidateHandler struct {
	deps SelectChannelCandidateDeps
}

func NewSelectChannelCandidateHandler(deps SelectChannelCandidateDeps) *SelectChannelCandidateHandler {
	return &SelectChannelCandidateHandler{deps: deps}
}

// ChannelSelectionOutcome 是择优编排的结果代数，按调用方的恢复动作分格（ADR-0029；票 `label-channel/35` 做法二）。
// 三格都是**比较发生过、决定已记**的业务答案——票 14 把并列与无人参选叫「非错误出口」，票 01 裁决把并列定为
// 「交人裁」的正当结果；它们此前长在 `error` 上，每个调用方都得从真错误里把这两个挑出来，分类在三处各写一遍。
// 没比出来的停下（成本表不全、币种不齐、留痕半配、依赖故障）不在这张表上，仍是 error，成因由各口具名。
type ChannelSelectionOutcome uint8

const (
	ChannelSelectionOutcomeInvalid ChannelSelectionOutcome = iota
	// ChannelSelectionSelected：选出唯一一条，Selected() 在场；决定记 SELECTED。
	ChannelSelectionSelected
	// ChannelSelectionCostTied：最低价并列、选不出唯一一条，等人裁（票 01 / `PAR-NET-16`）；决定记 TIED。
	ChannelSelectionCostTied
	// ChannelSelectionNoQualifiedCandidate：无人参选；决定已记。续办是补价卡或放宽约束，不是重试。
	ChannelSelectionNoQualifiedCandidate
	// ChannelSelectionRuled：最低价并列，授权的人点名了并列中的一条；Selected() 是点名的那一条。决定照实记 TIED，裁决
	// 另记一条挂在它上面。
	ChannelSelectionRuled
	// ChannelSelectionRulingWithoutTie：带着裁决来，这一次却没有并列（选出了唯一一条，或无人参选）。不按裁决办，也不
	// 顺手用自动选出的那一条——点名的人要的不是它；不带裁决重新提交。
	ChannelSelectionRulingWithoutTie
	// ChannelSelectionRulingCandidateNotTied：这一次确实并列，点名的却不在并列的几家之中。
	ChannelSelectionRulingCandidateNotTied
)

func (outcome ChannelSelectionOutcome) String() string {
	switch outcome {
	case ChannelSelectionSelected:
		return "SELECTED"
	case ChannelSelectionCostTied:
		return "COST_TIED"
	case ChannelSelectionNoQualifiedCandidate:
		return "NO_QUALIFIED_CANDIDATE"
	case ChannelSelectionRuled:
		return "RULED"
	case ChannelSelectionRulingWithoutTie:
		return "RULING_WITHOUT_TIE"
	case ChannelSelectionRulingCandidateNotTied:
		return "RULED_CANDIDATE_NOT_TIED"
	default:
		return ""
	}
}

// ChannelTieRulingRequest 是授权的人对并列的裁决：点名哪一个候选、凭什么、谁裁的。
type ChannelTieRulingRequest struct {
	Candidate domain.ChannelCandidateID
	Basis     string
	RuledBy   string
}

// ChannelSelectionResult 交回择优停在哪一格，连同选中的候选（只在 ChannelSelectionSelected 与 ChannelSelectionRuled 两格在场）
// 与这一次落下的那条决定（留痕装了才在场）。
type ChannelSelectionResult struct {
	outcome     ChannelSelectionOutcome
	selected    domain.SelectedChannelCandidate
	hasSelected bool
	decision    domain.ChannelSelectionDecision
	hasDecision bool
}

func (result ChannelSelectionResult) Outcome() ChannelSelectionOutcome {
	return result.outcome
}

// Selected 交回选中的候选（自动选出的，或裁决点名的），连同它按之出价的评价痕迹与费率引用；其余各格缺席。
func (result ChannelSelectionResult) Selected() (domain.SelectedChannelCandidate, bool) {
	return result.selected, result.hasSelected
}

// Decision 交回这一次比出来、落了库的那条决定：没选出时调用方据它说出每个候选为什么出局、指人去哪条决定接着办。留痕三件
// 都没装时缺席。
func (result ChannelSelectionResult) Decision() (domain.ChannelSelectionDecision, bool) {
	return result.decision, result.hasDecision
}

func (result ChannelSelectionResult) withDecision(decision domain.ChannelSelectionDecision, recorded bool) ChannelSelectionResult {
	result.decision, result.hasDecision = decision, recorded
	return result
}

// Select 选出这一票该走的渠道，连同赢家按之出价的评价痕迹与费率引用（票 `label-channel/29`：建立面单
// 交易时 Rate 那一格由择优步带出，翻译适配器不再问 `parcel-pricing`）。两格从 Costs 口交回的那一份
// 取值上取，不另取——另取一遍就有了第二份「按哪张卡出的价」。
//
// 比较器的两个非选中出口（并列、无人参选）在这里译成结果格，`error` 只留真错误（票 35 做法二）：领域比较器
// `SelectChannelCandidateByCost` 的这两个出口与决定册的结论三格一一对应，它们在领域里已经是「结果」，只是此前
// 在编排的交回值上长成了「错误」。这是那两个领域哨兵**唯一**的翻译点——调用方与组合根不再认它们。
func (handler *SelectChannelCandidateHandler) Select(
	ctx context.Context,
	query ports.ChannelSelectionQuery,
) (ChannelSelectionResult, error) {
	return handler.run(ctx, query, nil)
}

// SelectWithRuling 照 Select 重新装配、取成本、比一遍，再把裁决落在这一次比出来的并列上。重比而不是照搬此前那条并列
// 决定：决定只记谁并列、不拷费率，建立交易要的评价痕迹与费率只在这一次的成本表上；并列若已不在（价卡换了版、约束
// 变了），裁决也就没有可裁的东西。裁决与这一次的决定同笔落库。
func (handler *SelectChannelCandidateHandler) SelectWithRuling(
	ctx context.Context,
	query ports.ChannelSelectionQuery,
	ruling ChannelTieRulingRequest,
) (ChannelSelectionResult, error) {
	return handler.run(ctx, query, &ruling)
}

func (handler *SelectChannelCandidateHandler) run(
	ctx context.Context,
	query ports.ChannelSelectionQuery,
	ruling *ChannelTieRulingRequest,
) (ChannelSelectionResult, error) {
	none := ChannelSelectionResult{}
	if ruling != nil && (handler.deps.Rulings == nil || handler.deps.Decisions == nil) {
		// 裁决要挂在一条落了库的决定上；留痕没装或裁决册没装，裁决无处可记。
		return none, ErrChannelSelectionRecordingMisconfigured
	}
	candidates, err := handler.deps.Assembly.AssembleChannelCandidates(ctx, query)
	if err != nil {
		return none, fmt.Errorf("assemble channel candidates: %w", err)
	}

	costs, err := handler.costsOf(ctx, query, candidates)
	if err != nil {
		return none, err
	}

	winner, err := domain.SelectChannelCandidateByCost(costs)
	var outcome ChannelSelectionOutcome
	switch {
	case err == nil:
		outcome = ChannelSelectionSelected
	case errors.Is(err, domain.ErrChannelCandidateCostTied):
		outcome = ChannelSelectionCostTied
	case errors.Is(err, domain.ErrNoQualifiedChannelCandidate):
		outcome = ChannelSelectionNoQualifiedCandidate
	default:
		// 币种不齐（或日后其它「没比出来」的出口）：那一次没有比较发生，没有决定可记。
		return none, err
	}
	decision, recorded, recordErr := handler.recordDecision(ctx, query, costs)
	if recordErr != nil {
		return none, recordErr
	}
	if ruling != nil {
		if outcome != ChannelSelectionCostTied {
			return ChannelSelectionResult{outcome: ChannelSelectionRulingWithoutTie}.withDecision(decision, recorded), nil
		}
		ruled, err := domain.RuleChannelTie(decision, ruling.Candidate, ruling.Basis, ruling.RuledBy, handler.deps.Clock.Now())
		switch {
		case errors.Is(err, domain.ErrChannelTieRulingCandidateNotTied):
			return ChannelSelectionResult{outcome: ChannelSelectionRulingCandidateNotTied}.withDecision(decision, recorded), nil
		case err != nil:
			return none, fmt.Errorf("rule channel tie: %w", err)
		}
		if err := handler.deps.Rulings.Append(ctx, ruled); err != nil {
			return none, fmt.Errorf("record channel tie ruling: %w", err)
		}
		selected, err := selectedCandidateOf(ruling.Candidate, costs)
		if err != nil {
			return none, err
		}
		return ChannelSelectionResult{outcome: ChannelSelectionRuled, selected: selected, hasSelected: true}.withDecision(decision, recorded), nil
	}
	if outcome != ChannelSelectionSelected {
		return ChannelSelectionResult{outcome: outcome}.withDecision(decision, recorded), nil
	}
	selected, err := selectedCandidateOf(winner, costs)
	if err != nil {
		return none, err
	}
	return ChannelSelectionResult{outcome: ChannelSelectionSelected, selected: selected, hasSelected: true}.withDecision(decision, recorded), nil
}

// costsOf 交回每个候选的取值，次序与装配出的一致。此刻不能用的候选不去取成本，直接带着因由出局；一个能用的都没有时不问成本口
// ——那一口先要一份计价输入，包裹申报不全会让整次择优停在「没有计价输入」上，而真正的原因是渠道一个都用不了。
func (handler *SelectChannelCandidateHandler) costsOf(
	ctx context.Context,
	query ports.ChannelSelectionQuery,
	candidates []domain.ChannelCandidateID,
) ([]domain.ChannelCandidateCost, error) {
	unusable := map[domain.ChannelCandidateID]domain.ChannelCostUnavailability{}
	if handler.deps.Usability != nil {
		answered, err := handler.deps.Usability.UnusableChannelCandidates(ctx, query, candidates)
		if err != nil {
			return nil, fmt.Errorf("read channel candidate usability: %w", err)
		}
		unusable = answered
	}
	usable := make([]domain.ChannelCandidateID, 0, len(candidates))
	for _, candidate := range candidates {
		if _, out := unusable[candidate]; !out {
			usable = append(usable, candidate)
		}
	}
	var priced []domain.ChannelCandidateCost
	if len(usable) > 0 || len(candidates) == 0 {
		var err error
		if priced, err = handler.deps.Costs.ChannelCandidateCosts(ctx, query, usable); err != nil {
			return nil, fmt.Errorf("read channel candidate costs: %w", err)
		}
	}
	if err := coversEveryCandidate(usable, priced); err != nil {
		return nil, err
	}
	if len(usable) == len(candidates) {
		return priced, nil
	}

	pricedOf := make(map[domain.ChannelCandidateID]domain.ChannelCandidateCost, len(priced))
	for _, cost := range priced {
		pricedOf[cost.Candidate()] = cost
	}
	costs := make([]domain.ChannelCandidateCost, 0, len(candidates))
	for _, candidate := range candidates {
		grade, out := unusable[candidate]
		if !out {
			costs = append(costs, pricedOf[candidate])
			continue
		}
		cost, err := domain.UnpriceableChannelCandidate(candidate, grade)
		if err != nil {
			return nil, fmt.Errorf("exclude unusable channel candidate %s: %w", candidate.String(), err)
		}
		costs = append(costs, cost)
	}
	return costs, nil
}

// selectedCandidateOf 把赢家与它在成本表上的那一份取值对上，带出评价痕迹与费率。找不到那一份是编排
// 自己的矛盾（赢家正是从这张表里比出来的），按成本表不全报。
func selectedCandidateOf(
	candidate domain.ChannelCandidateID,
	costs []domain.ChannelCandidateCost,
) (domain.SelectedChannelCandidate, error) {
	selected, err := domain.NewSelectedChannelCandidate(candidate)
	if err != nil {
		return domain.SelectedChannelCandidate{}, fmt.Errorf("form selected channel candidate: %w", err)
	}
	for _, cost := range costs {
		if cost.Candidate() != candidate {
			continue
		}
		if evaluation, present := cost.Evaluation(); present {
			if selected, err = selected.WithEvaluation(evaluation); err != nil {
				return domain.SelectedChannelCandidate{}, fmt.Errorf("attach evaluation to selected candidate: %w", err)
			}
		}
		if rate, present := cost.Rate(); present {
			if selected, err = selected.WithRate(rate); err != nil {
				return domain.SelectedChannelCandidate{}, fmt.Errorf("attach rate to selected candidate: %w", err)
			}
		}
		return selected, nil
	}
	return domain.SelectedChannelCandidate{}, fmt.Errorf("%w: selected %s has no cost entry", ErrChannelCostsIncomplete, candidate.String())
}

// recordDecision 把刚比过的这一批记成一条决定。四格由 FormChannelSelectionDecision 从同一份排序
// 判出，编排不给结论——给了就有第二个口径。登记口写不进去即择优不算落定：同一事务里两者要么
// 一起成立、要么一起消失。交回落下的那条决定；留痕三件都没装时交回零值与 false。
func (handler *SelectChannelCandidateHandler) recordDecision(
	ctx context.Context,
	query ports.ChannelSelectionQuery,
	costs []domain.ChannelCandidateCost,
) (domain.ChannelSelectionDecision, bool, error) {
	none := domain.ChannelSelectionDecision{}
	deps := handler.deps
	if deps.Decisions == nil && deps.DecisionIDs == nil && deps.Clock == nil {
		return none, false, nil
	}
	if deps.Decisions == nil || deps.DecisionIDs == nil || deps.Clock == nil {
		return none, false, ErrChannelSelectionRecordingMisconfigured
	}

	id, err := deps.DecisionIDs.NextChannelSelectionDecisionID(ctx)
	if err != nil {
		return none, false, fmt.Errorf("issue channel selection decision ID: %w", err)
	}
	subject, err := domain.NewChannelSelectionSubject(query.Scope, query.Mapping)
	if err != nil {
		return none, false, fmt.Errorf("form channel selection subject: %w", err)
	}
	decision, err := domain.FormChannelSelectionDecision(domain.ChannelSelectionDecisionSpec{
		ID:            id,
		Tenant:        query.Tenant,
		Subject:       subject,
		Parcel:        query.Parcel,
		AssembledAsOf: query.At,
		DecidedAt:     deps.Clock.Now(),
		Costs:         costs,
	})
	if err != nil {
		return none, false, fmt.Errorf("form channel selection decision: %w", err)
	}
	if _, err := deps.Decisions.Append(ctx, decision); err != nil {
		return none, false, fmt.Errorf("record channel selection decision: %w", err)
	}
	return decision, true, nil
}

// coversEveryCandidate 核对成本表逐格答过每一个候选。
//
// 比身份不比条数：条数相等也可能是「漏了一个、又多出一个从没装配过的」，而那种错法恰好
// 是条数核不出来的那一种。
func coversEveryCandidate(
	candidates []domain.ChannelCandidateID,
	costs []domain.ChannelCandidateCost,
) error {
	answered := make(map[domain.ChannelCandidateID]struct{}, len(costs))
	for _, cost := range costs {
		answered[cost.Candidate()] = struct{}{}
	}
	for _, candidate := range candidates {
		if _, found := answered[candidate]; !found {
			return fmt.Errorf("%w: %s", ErrChannelCostsIncomplete, candidate.String())
		}
	}
	return nil
}
