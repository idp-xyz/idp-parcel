package application

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"math/big"
	"sort"
	"strings"

	"go.idp.xyz/idp-parcel/internal/settlementaccounting/domain"
	"go.idp.xyz/idp-parcel/internal/settlementaccounting/ports"
)

// 共享金额分不到这一件时的原因，都答成本不全：少了这一份，毛利会算高。
const (
	DirectReasonSharedCostUnconfigured      DirectOperatingReason = "SHARED_COST_UNCONFIGURED"
	DirectReasonSharedCostNotAllocated      DirectOperatingReason = "SHARED_COST_NOT_ALLOCATED"
	DirectReasonAllocationBasisMissing      DirectOperatingReason = "ALLOCATION_BASIS_MISSING"
	DirectReasonAllocationMembersUnresolved DirectOperatingReason = "ALLOCATION_MEMBERS_UNRESOLVED"
)

// WithSharedAllocation 装上共享金额的分摊：按本公司费用项目找规则与分法的读口，与按重时取计价重量的读口。生产装配必须装上；
// 不装，有共享金额的包裹一律答「共享成本没登分摊规则」，不出毛利。
func (handler *DeriveDirectOperatingResultsHandler) WithSharedAllocation(
	rules ports.SharedAllocationRuleView,
	weights ports.ParcelWeightView,
) *DeriveDirectOperatingResultsHandler {
	handler.sharedRules, handler.weights = rules, weights
	return handler
}

// sharedOutcome 是一笔共享金额在某一口径下分出来的结果：各件的份额与留痕，或分不出的原因。同一次派生里同一笔只算一遍，
// 各件都读这一份，不各自再取一遍全体的重量。
type sharedOutcome struct {
	reason   DirectOperatingReason
	portions map[string]ports.DirectAmount
}

type sharedCache map[string]sharedOutcome

func sidesSharedOf(basis domain.OperatingBasis, shared []ports.SharedAmount) []ports.SharedAmount {
	picked := []ports.SharedAmount{}
	for _, amount := range shared {
		switch {
		case basis == domain.EstimatedBasis && (amount.Side == ports.SharedEstimate || amount.Side == ports.SharedExpectedCost),
			basis == domain.ConfirmedBasis && (amount.Side == ports.SharedReceivable || amount.Side == ports.SharedPayable || amount.Side == ports.SharedCredit):
			picked = append(picked, amount)
		}
	}
	return picked
}

// sharedPortions 把这一件在这一口径下的共享金额逐笔分到它，按侧交回它的份额。哪一笔分不出，整件答那一笔的原因，不只减分得出的
// 那几笔。
func (handler *DeriveDirectOperatingResultsHandler) sharedPortions(
	ctx context.Context,
	tenant domain.TenantID,
	parcel domain.ParcelReference,
	basis domain.OperatingBasis,
	shared []ports.SharedAmount,
	plan conversionPlan,
	cache sharedCache,
) (customer, supplier, credits []ports.DirectAmount, reason DirectOperatingReason, err error) {
	for _, amount := range shared {
		key := basis.String() + "\x1f" + string(amount.Side) + "\x1f" + amount.Source
		outcome, done := cache[key]
		if !done {
			outcome, err = handler.apportionShared(ctx, tenant, basis, amount, plan)
			if err != nil {
				return nil, nil, nil, "", err
			}
			cache[key] = outcome
		}
		if outcome.reason != "" {
			return nil, nil, nil, outcome.reason, nil
		}
		portion, has := outcome.portions[parcel.String()]
		if !has {
			// 份额取整落成零：这一件这一笔不承担，组成里不列。
			continue
		}
		switch amount.Side {
		case ports.SharedEstimate, ports.SharedReceivable:
			customer = append(customer, portion)
		case ports.SharedCredit:
			credits = append(credits, portion)
		default:
			supplier = append(supplier, portion)
		}
	}
	return customer, supplier, credits, "", nil
}

// apportionShared 按费用项目登的分法把一笔共享金额分给它落到的全部包裹，同笔把分摊结果落册（份额变了换版本），交回各件份额。
func (handler *DeriveDirectOperatingResultsHandler) apportionShared(
	ctx context.Context,
	tenant domain.TenantID,
	basis domain.OperatingBasis,
	amount ports.SharedAmount,
	plan conversionPlan,
) (sharedOutcome, error) {
	if amount.UnresolvedMembers {
		return sharedOutcome{reason: DirectReasonAllocationMembersUnresolved}, nil
	}
	if handler.sharedRules == nil {
		return sharedOutcome{reason: DirectReasonSharedCostUnconfigured}, nil
	}
	if amount.AmountMinor == 0 {
		return sharedOutcome{portions: map[string]ports.DirectAmount{}}, nil
	}
	if amount.AmountMinor < 0 {
		return sharedOutcome{reason: DirectReasonSharedCostNotAllocated}, nil
	}
	rule, found, err := handler.sharedRules.SharedAllocationRule(ctx, tenant, amount.FeeItem)
	if err != nil {
		return sharedOutcome{}, fmt.Errorf("direct operating results: allocation rule %s: %w", amount.FeeItem, err)
	}
	if !found {
		return sharedOutcome{reason: DirectReasonSharedCostUnconfigured}, nil
	}
	if rule.Form == domain.AllocationNotApplicable {
		return sharedOutcome{reason: DirectReasonSharedCostNotAllocated}, nil
	}
	weights, unit, ok, err := handler.allocationWeights(ctx, tenant, basis, rule.Form, amount.Members, plan)
	if err != nil {
		return sharedOutcome{}, err
	}
	if !ok {
		return sharedOutcome{reason: DirectReasonAllocationBasisMissing}, nil
	}
	bases := make([]domain.AllocationBasis, 0, len(amount.Members))
	for _, member := range amount.Members {
		target, err := domain.NewAllocationTargetReference(member)
		if err != nil {
			return sharedOutcome{}, fmt.Errorf("direct operating results: allocation target %q: %w", member, err)
		}
		bases = append(bases, domain.AllocationBasis{Target: target, Basis: weights.minor[member]})
	}
	apportionment, err := domain.Apportion(rule.Form, amount.AmountMinor, bases)
	if err != nil {
		return sharedOutcome{}, fmt.Errorf("direct operating results: apportion %s: %w", amount.Source, err)
	}
	allocationID, version, err := handler.recordAllocation(ctx, tenant, amount, rule, apportionment)
	if err != nil {
		return sharedOutcome{}, err
	}
	total := decimalOf(weights.total, weights.scale)
	portions := map[string]ports.DirectAmount{}
	for _, share := range apportionment.Shares() {
		if share.ActualMinor <= 0 {
			continue
		}
		member := share.Target.String()
		portions[member] = ports.DirectAmount{
			Source: amount.Source, Currency: amount.Currency, AmountMinor: share.ActualMinor, At: amount.At,
			Allocation: &domain.ComponentAllocation{
				Allocation: allocationID, AllocationVersion: version, SourceMinor: amount.AmountMinor, Currency: amount.Currency,
				Rule: rule.Rule.String(), Form: rule.Form.String(),
				Weight: decimalOf(big.NewInt(weights.minor[member]), weights.scale), TotalWeight: total, Unit: unit,
			},
		}
	}
	return sharedOutcome{portions: portions}, nil
}

// memberWeights 是全体成员的整数权重：十进制权重统一放大到同一个小数位数之后的计数，scale 是放大的位数。
type memberWeights struct {
	minor map[string]int64
	total *big.Int
	scale int
}

// allocationWeights 取各件这一次的权重：按件各 1；按重取各件客户计费评价上的计价重量，单位要一致；按收入取各件直接记在它
// 上面的客户费用之和（同口径，有本位币换算时折成本位币，否则要同币种）。任何一件取不到或不是正数，整笔分不出，不把它当零
// ——当零就是让别的件替它承担。
func (handler *DeriveDirectOperatingResultsHandler) allocationWeights(
	ctx context.Context,
	tenant domain.TenantID,
	basis domain.OperatingBasis,
	form domain.AllocationForm,
	members []string,
	plan conversionPlan,
) (memberWeights, string, bool, error) {
	weights := memberWeights{minor: map[string]int64{}, total: new(big.Int)}
	confirmed := basis == domain.ConfirmedBasis
	switch form {
	case domain.AllocationByPiece:
		for _, member := range members {
			weights.minor[member] = 1
		}
		weights.total.SetInt64(int64(len(members)))
		return weights, "", true, nil
	case domain.AllocationByWeight:
		if handler.weights == nil {
			return weights, "", false, nil
		}
		priced, err := handler.weights.PricedWeights(ctx, tenant, members, confirmed)
		if err != nil {
			return weights, "", false, fmt.Errorf("direct operating results: priced weights: %w", err)
		}
		texts := map[string]string{}
		unit := ""
		for _, member := range members {
			weight, has := priced[member]
			if !has || weight.Value == "" || (unit != "" && weight.Unit != unit) {
				return weights, "", false, nil
			}
			unit = weight.Unit
			texts[member] = weight.Value
		}
		ok := weights.fill(members, texts)
		return weights, unit, ok, nil
	case domain.AllocationByRevenue:
		texts := map[string]string{}
		currency := ""
		for _, member := range members {
			parcel, err := domain.NewParcelReference(member)
			if err != nil {
				return weights, "", false, nil
			}
			amounts, err := handler.facts.CustomerAmounts(ctx, tenant, parcel, confirmed)
			if err != nil {
				return weights, "", false, fmt.Errorf("direct operating results: revenue of %s: %w", member, err)
			}
			if len(amounts) == 0 {
				return weights, "", false, nil
			}
			if plan.reporting != "" {
				var reason DirectOperatingReason
				if amounts, _, _, reason, err = handler.toReporting(ctx, tenant, plan, amounts, nil, nil); err != nil {
					return weights, "", false, err
				}
				if reason != "" {
					return weights, "", false, nil
				}
			}
			sum := int64(0)
			for _, amount := range amounts {
				if currency != "" && amount.Currency != currency {
					return weights, "", false, nil
				}
				currency = amount.Currency
				sum += amount.AmountMinor
			}
			texts[member] = fmt.Sprint(sum)
		}
		ok := weights.fill(members, texts)
		return weights, currency, ok, nil
	default:
		return weights, "", false, nil
	}
}

// fill 把各件的十进制权重放大成同一位数的整数。读不成数、不是正数、放大后溢出，都答假。
func (weights *memberWeights) fill(members []string, texts map[string]string) bool {
	scale := 0
	for _, member := range members {
		if point := strings.IndexByte(texts[member], '.'); point >= 0 {
			scale = max(scale, len(texts[member])-point-1)
		}
	}
	weights.scale = scale
	shift := new(big.Rat).SetInt(new(big.Int).Exp(big.NewInt(10), big.NewInt(int64(scale)), nil))
	for _, member := range members {
		value, ok := new(big.Rat).SetString(texts[member])
		if !ok || value.Sign() <= 0 {
			return false
		}
		value.Mul(value, shift)
		if !value.IsInt() || !value.Num().IsInt64() {
			return false
		}
		weights.minor[member] = value.Num().Int64()
		weights.total.Add(weights.total, value.Num())
	}
	return true
}

func decimalOf(value *big.Int, scale int) string {
	return new(big.Rat).SetFrac(value, new(big.Int).Exp(big.NewInt(10), big.NewInt(int64(scale)), nil)).FloatString(scale)
}

// recordAllocation 把这次分摊落进分摊结果册：分摊标识随来源金额与它所在的侧——同一笔按票客户费用在预估与已确认两种口径下
// 权重可能不同，共用一个标识会让两种口径轮流改掉对方的份额；版本随规则、分法与各件份额；份额没变是重放，变了换版本重分摊，
// 原分摊留在版本链上。首次形成的分摊时刻取来源金额自己的时刻，同一组份额无论哪一件先派生都得到同一份记录。
func (handler *DeriveDirectOperatingResultsHandler) recordAllocation(
	ctx context.Context,
	tenant domain.TenantID,
	amount ports.SharedAmount,
	rule ports.SharedAllocationRule,
	apportionment domain.AllocationApportionment,
) (string, string, error) {
	allocationID := "SHARED/" + string(amount.Side) + "/" + amount.Source
	portions := []PortionDirective{}
	digest := rule.Rule.String() + "\x1f" + rule.Form.String() + "\x1f" + fmt.Sprint(amount.AmountMinor)
	for _, portion := range apportionment.Portions() {
		portions = append(portions, PortionDirective{Target: portion.Target.String(), AmountMinor: portion.AmountMinor})
	}
	sort.Slice(portions, func(i, j int) bool { return portions[i].Target < portions[j].Target })
	for _, portion := range portions {
		digest += "\x1f" + portion.Target + "=" + fmt.Sprint(portion.AmountMinor)
	}
	sum := sha256.Sum256([]byte(digest))
	version := "alloc-" + hex.EncodeToString(sum[:8])

	existing, found, err := handler.allocate.FindAllocation(ctx, tenant, allocationID)
	if err != nil {
		return "", "", fmt.Errorf("direct operating results: find allocation %s: %w", allocationID, err)
	}
	if found && existing.Allocation.Version().String() == version {
		return allocationID, version, nil
	}
	var result OperatingResult
	if found {
		result, err = handler.allocate.ReallocateWithRule(ctx, ReallocateCommand{
			TenantID: tenant, Allocation: allocationID, Portions: portions, NewVersion: version, AllocatedAt: handler.clock.Now(),
		}, rule.Rule)
	} else {
		result, err = handler.allocate.AllocateWithRule(ctx, AllocateCostCommand{
			TenantID: tenant, Allocation: allocationID, Source: amount.Source, SourceMinor: amount.AmountMinor,
			Currency: amount.Currency, Portions: portions, Version: version, AllocatedAt: amount.At,
		}, rule.Rule)
	}
	if err != nil {
		return "", "", err
	}
	switch result.Outcome() {
	case CostAllocated, AllocationExistingResult, Reallocated:
		return allocationID, version, nil
	default:
		return "", "", fmt.Errorf("direct operating results: allocation %s answered %s", allocationID, result.Outcome())
	}
}
