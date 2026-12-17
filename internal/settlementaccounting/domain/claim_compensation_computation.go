package domain

import (
	"errors"
	"math/big"
)

// ErrInvalidCompensationTerms 说明结算侧拿到的赔付条款自己就不成立。条款由商业规则的构造门把过一遍，走到这里
// 不成立就是翻译坏了，不是业务答案。
var ErrInvalidCompensationTerms = errors.New("settlement accounting: invalid claim compensation terms")

// CompensationBasis 是货值按什么赔。词由商业规则定（客户服务规则的赔付条款），结算只照它选货损金额从哪来。
type CompensationBasis uint8

const (
	CompensationBasisInvalid CompensationBasis = iota
	// CompensateDeclaredValue 以这件包裹下单时报的货值为限：货损金额默认取它，部分受损时可以往下改，不能往上。
	CompensateDeclaredValue
	// CompensateProvenValue 以凭据证明的货值计：货损金额只能由核定的人照凭据填。
	CompensateProvenValue
	// CompensateNoGoods 不赔货值，只可能退运费。
	CompensateNoGoods
)

func (basis CompensationBasis) String() string {
	switch basis {
	case CompensateDeclaredValue:
		return "DECLARED_VALUE"
	case CompensateProvenValue:
		return "PROVEN_VALUE"
	case CompensateNoGoods:
		return "NO_GOODS_VALUE"
	default:
		return ""
	}
}

// CompensationBasisNamed 按词取值；认不出的词答假。
func CompensationBasisNamed(word string) (CompensationBasis, bool) {
	for _, basis := range []CompensationBasis{CompensateDeclaredValue, CompensateProvenValue, CompensateNoGoods} {
		if basis.String() == word {
			return basis, true
		}
	}
	return CompensationBasisInvalid, false
}

// compensationShareWhole 是「全额」：比例一律用万分之一记。
const compensationShareWhole = 10000

// CompensationTerms 是这一项索赔适用的赔付条款：接受委托时固定下来的客户服务规则里的那一行，连同它出自哪一版。
// 免赔额与两道上限为 0 就是没写；写了任何一样，Currency 就是它们的币种。
type CompensationTerms struct {
	RuleVersion              string
	Basis                    CompensationBasis
	RatioBasisPoints         int64
	Currency                 string
	DeductibleMinor          int64
	ParcelCapMinor           int64
	KilogramCapMinor         int64
	FreightRefundBasisPoints int64
}

func (terms CompensationTerms) valid() bool {
	if terms.RuleVersion == "" || terms.Basis.String() == "" ||
		terms.RatioBasisPoints < 0 || terms.RatioBasisPoints > compensationShareWhole ||
		terms.FreightRefundBasisPoints < 0 || terms.FreightRefundBasisPoints > compensationShareWhole ||
		terms.DeductibleMinor < 0 || terms.ParcelCapMinor < 0 || terms.KilogramCapMinor < 0 {
		return false
	}
	amounts := terms.DeductibleMinor > 0 || terms.ParcelCapMinor > 0 || terms.KilogramCapMinor > 0
	if terms.Basis == CompensateNoGoods {
		return !amounts && terms.RatioBasisPoints == 0
	}
	return terms.RatioBasisPoints > 0 && amounts == (terms.Currency != "")
}

// CompensationMoney 是一笔带币种的金额，最小单位计。
type CompensationMoney struct {
	Currency    string
	AmountMinor int64
}

func (money CompensationMoney) present() bool { return money.Currency != "" }

// CompensationRate 是核定那一刻取到的一条汇率：1 单位 Currency 折多少本位币。
type CompensationRate struct {
	Currency      string
	Series        string
	SeriesVersion string
	Rate          string
}

// CompensationExchange 是一次核定用得到的全部折算依据：本位币、各外币当时的汇率、各币种最小单位的小数位数。
// 两种外币之间经本位币折：本仓的汇率册每种外币只登对本位币的一条序列。
type CompensationExchange struct {
	Reporting string
	Rates     []CompensationRate
	Scales    map[string]int
}

// unitValue 是一个最小单位的该币种值多少本位币（主单位）。
func (exchange CompensationExchange) unitValue(currency string) (*big.Rat, bool) {
	scale, known := exchange.Scales[currency]
	if !known || scale < 0 {
		return nil, false
	}
	value := big.NewRat(1, 1)
	if currency != exchange.Reporting {
		found := false
		for _, rate := range exchange.Rates {
			if rate.Currency != currency {
				continue
			}
			if _, ok := value.SetString(rate.Rate); !ok || value.Sign() <= 0 {
				return nil, false
			}
			found = true
		}
		if !found {
			return nil, false
		}
	}
	return value.Quo(value, new(big.Rat).SetInt(new(big.Int).Exp(big.NewInt(10), big.NewInt(int64(scale)), nil))), true
}

// convert 把金额折成另一种币，逢半远离零。两边同币原样交回，不需要汇率。
func (exchange CompensationExchange) convert(money CompensationMoney, to string) (CompensationMoney, bool) {
	if money.Currency == to {
		return money, true
	}
	from, ok := exchange.unitValue(money.Currency)
	if !ok {
		return CompensationMoney{}, false
	}
	target, ok := exchange.unitValue(to)
	if !ok {
		return CompensationMoney{}, false
	}
	value := from.Mul(from, new(big.Rat).SetInt64(money.AmountMinor))
	minor, ok := roundHalfAway(value.Quo(value, target))
	return CompensationMoney{Currency: to, AmountMinor: minor}, ok
}

func roundHalfAway(value *big.Rat) (int64, bool) {
	magnitude := new(big.Rat).Abs(value)
	quotient, remainder := new(big.Int).QuoRem(magnitude.Num(), magnitude.Denom(), new(big.Int))
	if remainder.Lsh(remainder, 1).Cmp(magnitude.Denom()) >= 0 {
		quotient.Add(quotient, big.NewInt(1))
	}
	if !quotient.IsInt64() {
		return 0, false
	}
	if value.Sign() < 0 {
		return -quotient.Int64(), true
	}
	return quotient.Int64(), true
}

// CompensationWeightSource 说封顶用的重量从哪来。
type CompensationWeightSource string

const (
	CompensationWeightMeasured CompensationWeightSource = "MEASURED"
	CompensationWeightDeclared CompensationWeightSource = "DECLARED"
)

// CompensationWeight 是按重量封顶用的公斤数（十进制文本）。零值是没有重量。
type CompensationWeight struct {
	Kilograms string
	Source    CompensationWeightSource
}

// FreightCharge 是这件包裹名下一笔费用，金额已减去既有调整。赔客户时是向客户收的费用，向供应商追时是供应商向我们收的成本。
type FreightCharge struct {
	// Charge 指名是哪一笔：客户费用的标识，或供应商成本的来源。
	Charge string
	// FeeItem 只给人看：退的是哪一种费用，由核定的人过目，计算不按它分。
	FeeItem     FeeItemReference
	Currency    string
	NetMinor    int64
	Confirmed   bool
	SharedCount int
}

// CompensationBlock 指名为什么有一部分金额系统算不出来。算不出来的那一部分由有权核定的人填，并说明依据；
// 系统不拿客户主张的金额顶上去。
type CompensationBlock string

const (
	// CompensationNoTerms：接受委托时固定的规则里没有管这种索赔的赔付条款。
	CompensationNoTerms CompensationBlock = "NO_TERMS"
	// CompensationLossMissing：货损金额还没有——按凭据赔的还没填，或申报货值读不出来。
	CompensationLossMissing CompensationBlock = "LOSS_MISSING"
	// CompensationRateMissing：要折算的币种当时没有登记的汇率。
	CompensationRateMissing CompensationBlock = "RATE_MISSING"
	// CompensationWeightMissing：规则按每公斤封顶，这件包裹却没有重量。
	CompensationWeightMissing CompensationBlock = "WEIGHT_MISSING"
	// CompensationFreightUnconfirmed：规则要退运费，这件包裹还有费用没确认。
	CompensationFreightUnconfirmed CompensationBlock = "FREIGHT_UNCONFIRMED"
	// CompensationFreightShared：规则要退运费，这件包裹有按整票计的费用，没有分到件。
	CompensationFreightShared CompensationBlock = "FREIGHT_SHARED"
)

// CompensationLossSource 说货损金额从哪来。
type CompensationLossSource string

const (
	// CompensationLossDeclared：整件按申报货值。
	CompensationLossDeclared CompensationLossSource = "DECLARED"
	// CompensationLossEntered：核定的人填的——照凭据，或部分受损往下改了。
	CompensationLossEntered CompensationLossSource = "ENTERED"
)

// CompensationInput 是算一次赔付要的全部事实。Terms 为空就是没有条款。
type CompensationInput struct {
	Terms           *CompensationTerms
	Loss            CompensationMoney
	LossSource      CompensationLossSource
	Weight          CompensationWeight
	Freight         []FreightCharge
	AccountCurrency string
	Exchange        CompensationExchange
}

// CompensationComputation 是一次计算的展开：用了哪一版规则、货损怎样一步步变成赔付额、退哪几笔运费，以及哪一步停在了
// 什么上。它随决定一起存下：事后要说得清那个数是怎么来的，而规则、汇率与费用此后都可能再变。
type CompensationComputation struct {
	Terms      *CompensationTerms
	Loss       CompensationMoney
	LossSource CompensationLossSource
	Weight     CompensationWeight
	Rates      []CompensationRate
	// 下面四格是规则币种（没写币种时是货损的币种）下的逐步结果。
	LossInTermsCurrency CompensationMoney
	AfterDeductible     int64
	AfterRatio          int64
	CapMinor            int64
	CapByWeight         bool
	Freight             []FreightCharge
	// GoodsMinor 与 FreightMinor 是结算账户币种下算出的两部分；对应的 Known 为假就是算不出来，原因在 Blocks 里。
	Currency     string
	GoodsMinor   int64
	GoodsKnown   bool
	FreightMinor int64
	FreightKnown bool
	Blocks       []CompensationBlock
}

// Complete 答两部分是不是都算出来了。
func (computation CompensationComputation) Complete() bool {
	return computation.GoodsKnown && computation.FreightKnown
}

// ComputeClaimCompensation 照条款算应赔多少：货损折成规则币种 → 减免赔额 → 乘赔付比例 → 不超过每件与每公斤两道上限里
// 低的那道 → 折成结算账户的币种；运费另按比例退已确认费用的净额。算不出来的部分记下停在哪，不猜。
func ComputeClaimCompensation(input CompensationInput) (CompensationComputation, error) {
	computation := CompensationComputation{
		Loss: input.Loss, LossSource: input.LossSource, Weight: input.Weight, Currency: input.AccountCurrency,
		Freight: append([]FreightCharge(nil), input.Freight...),
		Rates:   append([]CompensationRate(nil), input.Exchange.Rates...),
	}
	if input.Terms == nil {
		computation.Blocks = append(computation.Blocks, CompensationNoTerms)
		return computation, nil
	}
	if !input.Terms.valid() || input.AccountCurrency == "" {
		return CompensationComputation{}, ErrInvalidCompensationTerms
	}
	terms := *input.Terms
	computation.Terms = &terms
	computation.computeGoods(terms, input)
	computation.computeFreight(terms, input)
	return computation, nil
}

func (computation *CompensationComputation) computeGoods(terms CompensationTerms, input CompensationInput) {
	if terms.Basis == CompensateNoGoods {
		computation.GoodsKnown = true
		return
	}
	if !input.Loss.present() {
		computation.Blocks = append(computation.Blocks, CompensationLossMissing)
		return
	}
	currency := terms.Currency
	if currency == "" {
		currency = input.Loss.Currency
	}
	loss, ok := input.Exchange.convert(input.Loss, currency)
	if !ok {
		computation.Blocks = append(computation.Blocks, CompensationRateMissing)
		return
	}
	computation.LossInTermsCurrency = loss
	computation.AfterDeductible = max(loss.AmountMinor-terms.DeductibleMinor, 0)
	computation.AfterRatio, ok = shareOf(computation.AfterDeductible, terms.RatioBasisPoints)
	if !ok {
		computation.Blocks = append(computation.Blocks, CompensationRateMissing)
		return
	}
	payable := computation.AfterRatio
	computation.CapMinor = terms.ParcelCapMinor
	if terms.KilogramCapMinor > 0 {
		kilograms, parsed := new(big.Rat).SetString(input.Weight.Kilograms)
		if !parsed || kilograms.Sign() <= 0 {
			computation.Blocks = append(computation.Blocks, CompensationWeightMissing)
			return
		}
		byWeight, fits := roundHalfAway(kilograms.Mul(kilograms, new(big.Rat).SetInt64(terms.KilogramCapMinor)))
		if fits && (computation.CapMinor == 0 || byWeight < computation.CapMinor) {
			computation.CapMinor, computation.CapByWeight = byWeight, true
		}
	}
	if (computation.CapMinor > 0 || computation.CapByWeight) && payable > computation.CapMinor {
		payable = computation.CapMinor
	}
	settled, ok := input.Exchange.convert(CompensationMoney{Currency: currency, AmountMinor: payable}, input.AccountCurrency)
	if !ok {
		computation.Blocks = append(computation.Blocks, CompensationRateMissing)
		return
	}
	computation.GoodsMinor, computation.GoodsKnown = settled.AmountMinor, true
}

func (computation *CompensationComputation) computeFreight(terms CompensationTerms, input CompensationInput) {
	if terms.FreightRefundBasisPoints == 0 {
		computation.FreightKnown = true
		return
	}
	total := int64(0)
	for _, charge := range input.Freight {
		switch {
		case charge.SharedCount > 1:
			computation.Blocks = append(computation.Blocks, CompensationFreightShared)
			return
		case !charge.Confirmed:
			computation.Blocks = append(computation.Blocks, CompensationFreightUnconfirmed)
			return
		}
		net, ok := input.Exchange.convert(CompensationMoney{Currency: charge.Currency, AmountMinor: charge.NetMinor}, input.AccountCurrency)
		if !ok {
			computation.Blocks = append(computation.Blocks, CompensationRateMissing)
			return
		}
		total += net.AmountMinor
	}
	refund, ok := shareOf(total, terms.FreightRefundBasisPoints)
	if !ok {
		computation.Blocks = append(computation.Blocks, CompensationFreightUnconfirmed)
		return
	}
	computation.FreightMinor, computation.FreightKnown = refund, true
}

func shareOf(amount, basisPoints int64) (int64, bool) {
	value := new(big.Rat).SetFrac(
		new(big.Int).Mul(big.NewInt(amount), big.NewInt(basisPoints)), big.NewInt(compensationShareWhole))
	return roundHalfAway(value)
}
