package domain

import (
	"math/big"

	"go.idp.xyz/idp-parcel/internal/platform/refdata"
)

// 本文件是判定条件的跨单位比较。拒收、条件最低重量、附加费的条件拿包裹特征比卡上的阈值，阈值的单位由写卡的人定：
// 包裹在深圳按千克称、承运商的卡按磅写「超 70 磅不收」，是美国线的常态。特征与阈值单位相同时比较一步不多走，评价与
// 此前逐字相同；不同时按产品内置单位目录的精确系数把特征换到阈值的单位，用精确有理数比——比较只问大小，不经截断，
// 落在边界上的包裹判得与手算一致。
//
// 系数照 ADR-0346 的纪律记成换算记录（条件实重、条件三边两种量），重放与同标识重复请求只认记录里这两种量的系数、
// 不查目录：此前在条件上答单位不一致的评价没有这种记录，重放仍答单位不一致。

type conditionUnits struct {
	frozen   bool
	recorded []UnitConversionStep
	steps    []UnitConversionStep
}

func newConditionUnits(frozen bool, recorded []UnitConversionStep) *conditionUnits {
	return &conditionUnits{frozen: frozen, recorded: recorded}
}

func (units *conditionUnits) recordedFor(quantity ConvertedQuantity, from, to string) (UnitConversionStep, bool) {
	for _, step := range units.recorded {
		if step.quantity == quantity && step.from == from && step.to == to {
			return step, true
		}
	}
	return UnitConversionStep{}, false
}

func (units *conditionUnits) factorFor(quantity ConvertedQuantity, from, to string) (*big.Rat, string, bool) {
	if units.frozen {
		step, found := units.recordedFor(quantity, from, to)
		if !found {
			return nil, "", false
		}
		factor, ok := parseCanonicalFactor(step.factor)
		return factor, step.factor, ok
	}
	factor, err := refdata.Convert(big.NewRat(1, 1), from, to)
	if err != nil || factor.Sign() <= 0 {
		return nil, "", false
	}
	return factor, factorText(factor), true
}

// weight 交回重量特征换到 to 之后的精确值。
func (units *conditionUnits) weight(value Weight, to WeightUnit) (*big.Rat, error) {
	factor, text, ok := units.factorFor(ConvertedConditionWeight, value.unit.String(), to.String())
	if !ok {
		return nil, ErrWeightUnitMismatch
	}
	exact := new(big.Rat).Mul(decimalRat(value.value), factor)
	if !units.record(ConvertedConditionWeight, value.unit.String(), to.String(), text, []Decimal{value.value}, []*big.Rat{exact}) {
		return nil, ErrWeightUnitMismatch
	}
	return exact, nil
}

// sides 交回三边（最长、次长、最短）换到 to 之后的精确值。边长、长加周长与体积都由它们派生，所以一对单位只记一条。
func (units *conditionUnits) sides(dimensions Dimensions, to LengthUnit) ([3]*big.Rat, error) {
	factor, text, ok := units.factorFor(ConvertedConditionDimensions, dimensions.unit.String(), to.String())
	if !ok {
		return [3]*big.Rat{}, ErrLengthUnitMismatch
	}
	original := []Decimal{dimensions.longest, dimensions.second, dimensions.shortest}
	var exact [3]*big.Rat
	for index, side := range original {
		exact[index] = new(big.Rat).Mul(decimalRat(side), factor)
	}
	if !units.record(ConvertedConditionDimensions, dimensions.unit.String(), to.String(), text, original, exact[:]) {
		return [3]*big.Rat{}, ErrLengthUnitMismatch
	}
	return exact, nil
}

// record 记下一次换算；同一个量、同一对单位、同样原值的已经记过就不再记。记录里的换算值只供人读：是有限小数就写
// 精确值，否则截到 dimensionsDisplayPlaces 位并如实标出，比较用的始终是精确值。冻结时展示位数也取记下的那一条，
// 重放出来的记录才与原记录逐字相同。
func (units *conditionUnits) record(quantity ConvertedQuantity, from, to, factor string, original []Decimal, exact []*big.Rat) bool {
	for _, step := range units.steps {
		if step.quantity == quantity && step.from == from && step.to == to && sameDecimals(step.original, original) {
			return true
		}
	}
	step := UnitConversionStep{quantity: quantity, from: from, to: to, factor: factor, original: original, exact: true}
	shown := make([]Decimal, 0, len(exact))
	for _, value := range exact {
		decimal, finite := ratToDecimalExact(value)
		if !finite {
			step.exact = false
			break
		}
		shown = append(shown, decimal)
	}
	if !step.exact {
		step.places = dimensionsDisplayPlaces
		if recorded, found := units.recordedFor(quantity, from, to); units.frozen && found && !recorded.exact {
			step.places = recorded.places
		}
		shown = shown[:0]
		for _, value := range exact {
			truncated, ok := ratTruncate(value, step.places)
			if !ok {
				return false
			}
			shown = append(shown, truncated)
		}
	}
	step.converted = shown
	units.steps = append(units.steps, step)
	return true
}

func sameDecimals(left, right []Decimal) bool {
	if len(left) != len(right) {
		return false
	}
	for index := range left {
		if !left[index].Equal(right[index]) {
			return false
		}
	}
	return true
}

// recordedSteps 交回条件这一路记下的换算，按发生的先后。
func (units *conditionUnits) recordedSteps() []UnitConversionStep {
	if units == nil {
		return nil
	}
	return append([]UnitConversionStep(nil), units.steps...)
}

// conditionLength 是条件读的边长量换到 to 之后的精确值，派生公式与 Dimensions 上的同名量相同。
func conditionLength(sides [3]*big.Rat, source FeatureSource) (*big.Rat, error) {
	switch source {
	case FeatureLongestSide:
		return sides[0], nil
	case FeatureSecondLongestSide:
		return sides[1], nil
	case FeatureLengthAndGirth:
		girth := new(big.Rat).Add(sides[1], sides[2])
		girth.Mul(girth, big.NewRat(2, 1))
		return girth.Add(girth, sides[0]), nil
	default:
		return nil, ErrInvalidFeatureCondition
	}
}

func conditionVolume(sides [3]*big.Rat) *big.Rat {
	volume := new(big.Rat).Mul(sides[0], sides[1])
	return volume.Mul(volume, sides[2])
}
