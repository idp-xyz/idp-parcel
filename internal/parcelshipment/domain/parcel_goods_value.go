package domain

import (
	"math/big"
	"slices"
)

// ParcelGoodsValueOutcome 说一件包裹的申报货值读不读得出来，读不出来是为什么。
type ParcelGoodsValueOutcome uint8

const (
	ParcelGoodsValueOutcomeInvalid ParcelGoodsValueOutcome = iota
	ParcelGoodsValueKnown
	// ParcelGoodsValueNotDeclared：没报货物明细，或这件装的货有一行缺金额、币种、数量里的一样。缺一行就不交合计：少算的合计
	// 看起来和真的一样。
	ParcelGoodsValueNotDeclared
	// ParcelGoodsValueNotAllocated：一票多件没报哪件装了什么，分不出这一件的。
	ParcelGoodsValueNotAllocated
	// ParcelGoodsValueMixedCurrencies：这一件里的货报了几种币，本上下文不换汇，不合成一个数。
	ParcelGoodsValueMixedCurrencies
)

// ParcelGoodsValue 是一件包裹下单时报的货值：接受基线那一版货物明细里、装在这一件里的各行之和。
type ParcelGoodsValue struct {
	outcome  ParcelGoodsValueOutcome
	currency string
	amount   *big.Rat
}

func (value ParcelGoodsValue) Outcome() ParcelGoodsValueOutcome { return value.outcome }

// Amount 只在读得出来时有值；金额是主单位的精确值，不取整。
func (value ParcelGoodsValue) Amount() (currency string, amount *big.Rat, known bool) {
	if value.outcome != ParcelGoodsValueKnown {
		return "", nil, false
	}
	return value.currency, new(big.Rat).Set(value.amount), true
}

// AcceptedGoodsValueOf 答一件包裹接受委托时报的货值，不看接受之后的资料修订：它是赔付的上限，件丢了以后再把货值改高不能抬高赔付。
// 第二个返回值为假：委托还没接受，或这一件不在接受基线里。
func (request ShipmentRequest) AcceptedGoodsValueOf(parcel DeclaredParcelID) (ParcelGoodsValue, bool) {
	resolution, found := request.GoodsDetailsResolutionAt(NewAcceptanceBaselineAnchor())
	if !found || !slices.Contains(resolution.Members(), parcel) {
		return ParcelGoodsValue{}, false
	}
	return resolution.declaredValueOf(parcel), true
}

// declaredValueOf 算这一版货物明细里一件包裹的货值。报了装箱分配的按分到这件的数量算；没报而整票只有这一件的，全部货物行都算它的。
func (resolution GoodsDetailsResolution) declaredValueOf(parcel DeclaredParcelID) ParcelGoodsValue {
	lines := resolution.Goods().Lines()
	if len(lines) == 0 {
		return ParcelGoodsValue{outcome: ParcelGoodsValueNotDeclared}
	}
	quantities := map[int]*big.Rat{}
	packing := resolution.Goods().Packing()
	switch {
	case len(packing) > 0:
		for _, allocation := range packing {
			if allocation.Parcel() != parcel {
				continue
			}
			quantity, ok := new(big.Rat).SetString(allocation.Quantity())
			if !ok {
				return ParcelGoodsValue{outcome: ParcelGoodsValueNotDeclared}
			}
			if packed, repeated := quantities[allocation.Line()]; repeated {
				quantity.Add(quantity, packed)
			}
			quantities[allocation.Line()] = quantity
		}
		if len(quantities) == 0 {
			return ParcelGoodsValue{outcome: ParcelGoodsValueNotAllocated}
		}
	case len(resolution.Members()) != 1:
		return ParcelGoodsValue{outcome: ParcelGoodsValueNotAllocated}
	}

	total, currency := new(big.Rat), ""
	for _, line := range lines {
		packed, inParcel := quantities[line.Number()]
		if len(packing) > 0 && !inParcel {
			continue
		}
		amount, ok := line.valueOf(packed)
		declared, present := line.Currency()
		if !ok || !present {
			return ParcelGoodsValue{outcome: ParcelGoodsValueNotDeclared}
		}
		if currency != "" && currency != declared.Value() {
			return ParcelGoodsValue{outcome: ParcelGoodsValueMixedCurrencies}
		}
		currency = declared.Value()
		total.Add(total, amount)
	}
	return ParcelGoodsValue{outcome: ParcelGoodsValueKnown, currency: currency, amount: total}
}

// valueOf 算这一行里 packed 个的申报金额；packed 为空就是整行。报了行金额的按它折，没报的用单价乘数量。
func (line GoodsLine) valueOf(packed *big.Rat) (*big.Rat, bool) {
	quantity, counted := cellNumber(line.Quantity())
	if lineValue, declared := cellNumber(line.LineValue()); declared {
		if packed == nil {
			return lineValue, true
		}
		if !counted || quantity.Sign() <= 0 {
			return nil, false
		}
		return lineValue.Quo(lineValue.Mul(lineValue, packed), quantity), true
	}
	unitValue, declared := cellNumber(line.UnitValue())
	if !declared {
		return nil, false
	}
	if packed != nil {
		return unitValue.Mul(unitValue, packed), true
	}
	if !counted {
		return nil, false
	}
	return unitValue.Mul(unitValue, quantity), true
}

func cellNumber(cell GoodsCell, present bool) (*big.Rat, bool) {
	if !present {
		return nil, false
	}
	return new(big.Rat).SetString(cell.Value())
}
