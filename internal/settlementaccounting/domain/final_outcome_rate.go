package domain

import (
	"errors"
	"fmt"
	"math/big"
	"strings"
	"time"
)

var (
	// ErrInvalidFinalOutcomeRate 说明计收比例登记不成立：比例越界，或没写依据。
	ErrInvalidFinalOutcomeRate = errors.New("settlement accounting: invalid final outcome charge rate")
	// ErrFinalOutcomeAmountOutOfRange 说明按比例折出来的金额放不进金额格。
	ErrFinalOutcomeAmountOutOfRange = errors.New("settlement accounting: final outcome amount is out of range")
)

// FullChargeRateBps 是全额计收；MaxFinalOutcomeRateBps 是登记能填的上限（十倍），挡把百分数当万分比又多打几个零的错。
const (
	FullChargeRateBps      = 10000
	MaxFinalOutcomeRateBps = 100000
)

// undeliveredFinalKinds 是不经签收的终局，词与小包托运的责任结果种类同一个。面单渠道服务的两种不在内：它们没有「货没送到」这回事。
var undeliveredFinalKinds = []string{"RETURN_COMPLETED", "SERVICE_TERMINATED", "PARCEL_LOST", "REGULATORY_DISPOSITION_EXECUTED"}

// UndeliveredFinalBasis 把没有签收的终局种类译成确认依据种类；不在封闭集合里答 ErrUnknownConfirmationBasisKind。它不能登作确认条件
// （ConfirmationBasisKindFromName 不收）：要等签收的费用项目，靠登计收比例说「没签收也收、收多少」。
func UndeliveredFinalBasis(name string) (ConfirmationBasisKind, error) {
	for _, kind := range undeliveredFinalKinds {
		if name == kind {
			return ConfirmationBasisKind{requiredValue{value: kind}}, nil
		}
	}
	return ConfirmationBasisKind{}, fmt.Errorf("%w: %q", ErrUnknownConfirmationBasisKind, name)
}

// FinalBasisKinds 是由包裹终局形成的全部依据种类，头一个是有效交付。一件包裹至多一份当前终局，这几种在一笔费用上也至多一份在用。
func FinalBasisKinds() []string {
	return append([]string{EffectiveDeliveryFinalizedBasis().String()}, undeliveredFinalKinds...)
}

// FinalOutcomeBasis 是由包裹终局形成的一份确认依据：种类在 FinalBasisKinds 里，引用指回那份终局。
type FinalOutcomeBasis struct {
	Kind      ConfirmationBasisKind
	Reference ConfirmationBasisReference
}

// FinalOutcomeChargeRate 是租户登的一版计收比例：这个费用项目在这种终局上按原费用的万分之几收。
type FinalOutcomeChargeRate struct {
	feeItem FeeItemReference
	outcome ConfirmationBasisKind
	rateBps int
	basis   string
}

func NewFinalOutcomeChargeRate(feeItem FeeItemReference, outcome ConfirmationBasisKind, rateBps int, basis string) (FinalOutcomeChargeRate, error) {
	if !feeItem.valid() || rateBps < 0 || rateBps > MaxFinalOutcomeRateBps || strings.TrimSpace(basis) == "" {
		return FinalOutcomeChargeRate{}, ErrInvalidFinalOutcomeRate
	}
	if _, err := UndeliveredFinalBasis(outcome.String()); err != nil {
		return FinalOutcomeChargeRate{}, err
	}
	return FinalOutcomeChargeRate{feeItem: feeItem, outcome: outcome, rateBps: rateBps, basis: strings.TrimSpace(basis)}, nil
}

func (rate FinalOutcomeChargeRate) FeeItem() FeeItemReference      { return rate.feeItem }
func (rate FinalOutcomeChargeRate) Outcome() ConfirmationBasisKind { return rate.outcome }
func (rate FinalOutcomeChargeRate) RateBps() int                   { return rate.rateBps }
func (rate FinalOutcomeChargeRate) Basis() string                  { return rate.basis }

// FinalOutcomeStanding 是一笔费用此刻该按哪份终局、按几成收。签收是全额；终局失效而还没有下一份时是零，依据仍指那份失效的。
type FinalOutcomeStanding struct {
	Basis   ConfirmationBasisReference
	RateBps int
}

// SettleFinalOutcome 算这笔费用按终局计收还差多少，交回带方向的差额（正为补收、负为退减），零即不用记。
//
// 计收基数是原费用加计价纠错：改的是「这票该收多少」，比例打在它上面。商业让利是另给的优惠，不随比例缩放；让利大于按比例收下来的
// 那点钱时收到零为止，不倒贴。已记过的按终局计收算在内，所以终局换了、失效了、纠错又来了，都重新算一遍、只补差额。
func SettleFinalOutcome(charge CustomerCharge, adjustments []ChargeAdjustment, rateBps int) (int64, error) {
	_, base := charge.SettlementAmount()
	var concessions, settled int64
	for _, adjustment := range adjustments {
		_, minor := adjustment.SettlementAmount()
		signed := adjustment.Direction().Signed(minor)
		switch adjustment.Kind() {
		case PricingCorrection:
			base += signed
		case FinalOutcomeRateAdjustment:
			settled += signed
		default:
			concessions += signed
		}
	}
	// 四舍五入到最小货币单位；基数不为负由调整的形成门守着。
	scaled := new(big.Int).Mul(big.NewInt(base), big.NewInt(int64(rateBps)))
	scaled.Add(scaled, big.NewInt(FullChargeRateBps/2))
	scaled.Div(scaled, big.NewInt(FullChargeRateBps))
	if !scaled.IsInt64() {
		return 0, ErrFinalOutcomeAmountOutOfRange
	}
	return max(scaled.Int64()+concessions, 0) - (base + concessions + settled), nil
}

// FormFinalOutcomeAdjustment 照差额形成一笔按终局计收的调整。差额按结算币算，原币那一格同额同币种，不另造换算。
func FormFinalOutcomeAdjustment(
	id ChargeAdjustmentID,
	charge CustomerCharge,
	standing FinalOutcomeStanding,
	difference int64,
	at time.Time,
) (ChargeAdjustment, error) {
	direction, minor := AdjustmentDebit, difference
	if difference < 0 {
		direction, minor = AdjustmentCredit, -difference
	}
	currency, _ := charge.SettlementAmount()
	return FormChargeAdjustment(ChargeAdjustmentSpec{
		ID: id, Charge: charge.ID(), Kind: FinalOutcomeRateAdjustment, Direction: direction, FinalOutcome: standing,
		OriginalCurrency: currency, OriginalMinor: minor, SettlementCurrency: currency, SettlementMinor: minor, FormedAt: at,
	})
}
