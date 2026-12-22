package domain

import "math/big"

// SellChargeLine 是评价上的一行费用：计价费用代码与带符号的精确十进制金额（折扣为负），照评价原样。同一份评价的各行是同一种币。
type SellChargeLine struct {
	Code   PricingChargeCode
	Amount string
}

// FeeItemPortion 是一份评价里归到一个费用项目的那一份：原币与结算币各一格，最小币单位。
type FeeItemPortion struct {
	FeeItem         FeeItemReference
	OriginalMinor   int64
	SettlementMinor int64
}

// SplitByFeeItem 把一份评价的合计按费用项目拆开，一个项目一份，次序是各项目在费用行上头一次出现的先后。itemOf 按计价费用代码
// 给出归入的项目。
//
// 合计已经取整、可能还换过币种，逐行另算会与合计差出尾数，所以按各项目的行金额占比去分合计，尾差给余数最大的那几份，两格分完
// 各自与合计分毫不差。只有一个项目时整额归它，不看行金额。行金额合起来为零的项目不成一份；分完有一格不足一个最小单位的，并进
// 行金额最大的那个项目——费用的两格都不能为零。
//
// 任一代码没有归入、一行费用都没有，或某个项目的行金额合起来是负的（折扣单独归了一个项目，费用不能为负），第二个返回值为假。
// 合计为零交回头一个项目的零额一份，成不成行由形成门判。
func SplitByFeeItem(
	lines []SellChargeLine, itemOf map[string]FeeItemReference, originalMinor, settlementMinor int64,
) ([]FeeItemPortion, bool) {
	var items []FeeItemReference
	weights := map[string]*big.Rat{}
	readable := true
	for _, line := range lines {
		item, mapped := itemOf[line.Code.String()]
		if !mapped || !item.valid() {
			return nil, false
		}
		if weights[item.String()] == nil {
			weights[item.String()] = new(big.Rat)
			items = append(items, item)
		}
		amount, ok := new(big.Rat).SetString(line.Amount)
		if !ok {
			readable = false
			continue
		}
		weights[item.String()].Add(weights[item.String()], amount)
	}
	if len(items) == 0 {
		return nil, false
	}
	whole := func(item FeeItemReference) []FeeItemPortion {
		return []FeeItemPortion{{FeeItem: item, OriginalMinor: originalMinor, SettlementMinor: settlementMinor}}
	}
	if len(items) == 1 || settlementMinor == 0 {
		return whole(items[0]), true
	}
	if !readable {
		return nil, false
	}
	var charged []FeeItemReference
	var shares []*big.Rat
	largest := 0
	for _, item := range items {
		weight := weights[item.String()]
		switch weight.Sign() {
		case -1:
			return nil, false
		case 0:
			continue
		}
		if len(shares) > 0 && weight.Cmp(shares[largest]) > 0 {
			largest = len(shares)
		}
		charged, shares = append(charged, item), append(shares, weight)
	}
	originals, ok := apportion(originalMinor, shares)
	if !ok {
		return nil, false
	}
	settlements, ok := apportion(settlementMinor, shares)
	if !ok {
		return nil, false
	}
	for index := range charged {
		if index != largest && (originals[index] == 0 || settlements[index] == 0) {
			originals[largest] += originals[index]
			settlements[largest] += settlements[index]
			originals[index], settlements[index] = 0, 0
		}
	}
	portions := make([]FeeItemPortion, 0, len(charged))
	for index, item := range charged {
		if index == largest || settlements[index] != 0 {
			portions = append(portions, FeeItemPortion{FeeItem: item, OriginalMinor: originals[index], SettlementMinor: settlements[index]})
		}
	}
	return portions, true
}
